import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { config } from "../config.js";
import { prisma } from "../db/prisma.js";
import { getImportQueue } from "../queues/import-queue.js";
import { acceptRoutineSchema } from "../schemas/routine.js";
import { AppError } from "../utils/errors.js";

const createImportSchema = z.object({
  sourceUrl: z.string().url().refine((value) => {
    const protocol = new URL(value).protocol;
    return protocol === "http:" || protocol === "https:";
  }, "Only HTTP and HTTPS source URLs are supported."),
  deviceId: z.string().min(16).max(200)
});

export async function registerImportRoutes(app: FastifyInstance) {
  app.post("/imports", async (request, reply) => {
    const input = createImportSchema.parse(request.body);
    const user = await prisma.user.upsert({
      where: { deviceId: input.deviceId },
      update: {},
      create: { deviceId: input.deviceId }
    });

    const dateKey = new Date().toISOString().slice(0, 10);
    const importJob = await prisma.$transaction(async (tx) => {
      const usage = await tx.usageLimit.upsert({
        where: { userId_dateKey: { userId: user.id, dateKey } },
        update: {},
        create: { userId: user.id, dateKey }
      });

      if (usage.importsCount >= config.DAILY_IMPORT_LIMIT) {
        throw new AppError("Daily import limit reached.", 429, "DAILY_LIMIT_REACHED");
      }

      const job = await tx.importJob.create({
        data: {
          userId: user.id,
          sourceUrl: input.sourceUrl,
          status: "QUEUED",
          stage: "CREATED"
        }
      });

      await tx.usageLimit.update({
        where: { userId_dateKey: { userId: user.id, dateKey } },
        data: { importsCount: { increment: 1 } }
      });

      return job;
    }, {
      isolationLevel: "Serializable"
    });

    try {
      await getImportQueue().add(
        "process-import",
        { importJobId: importJob.id },
        { jobId: importJob.id }
      );
    } catch (error) {
      await prisma.$transaction([
        prisma.importJob.update({
          where: { id: importJob.id },
          data: {
            status: "FAILED",
            stage: "ERROR",
            errorCode: "QUEUE_UNAVAILABLE",
            errorMessage: "We could not start this import. Please try again."
          }
        }),
        prisma.usageLimit.update({
          where: { userId_dateKey: { userId: user.id, dateKey } },
          data: { importsCount: { decrement: 1 } }
        })
      ]);
      throw error;
    }

    return reply.status(202).send({
      importId: importJob.id,
      userId: user.id,
      status: importJob.status
    });
  });

  app.get("/imports/:id", async (request) => {
    const params = z.object({ id: z.string().uuid() }).parse(request.params);
    const importJob = await prisma.importJob.findUnique({
      where: { id: params.id },
      include: { draft: true, routine: { include: { exercises: true } } }
    });

    if (!importJob) {
      throw new AppError("Import job not found.", 404, "IMPORT_NOT_FOUND");
    }

    return importJob;
  });

  app.post("/imports/:id/accept", async (request) => {
    const params = z.object({ id: z.string().uuid() }).parse(request.params);
    const input = acceptRoutineSchema.parse(request.body);
    const importJob = await prisma.importJob.findUnique({
      where: { id: params.id },
      include: { draft: true, routine: { include: { exercises: true } } }
    });

    if (!importJob || !importJob.draft) {
      throw new AppError("Routine draft not found.", 404, "DRAFT_NOT_FOUND");
    }

    if (importJob.routine) {
      return importJob.routine;
    }

    const routine = await prisma.$transaction(async (tx) => {
      const created = await tx.routine.create({
        data: {
          userId: importJob.userId,
          importJobId: importJob.id,
          sourceUrl: input.sourceUrl ?? importJob.sourceUrl,
          title: input.title,
          estimatedDurationMinutes: input.estimatedDurationMinutes,
          exercises: {
            create: input.exercises.map((exercise, index) => ({
              name: exercise.name,
              sets: exercise.sets,
              reps: exercise.reps,
              restSeconds: exercise.restSeconds,
              equipment: exercise.equipment,
              muscleGroup: exercise.muscleGroup,
              notes: exercise.notes,
              sourceTimestamp: exercise.sourceTimestamp,
              confidence: exercise.confidence,
              sortOrder: index
            }))
          }
        },
        include: { exercises: true }
      });

      await tx.importJob.update({
        where: { id: importJob.id },
        data: {
          status: "COMPLETED",
          stage: "DONE",
          completedAt: new Date()
        }
      });

      return created;
    });

    return routine;
  });
}
