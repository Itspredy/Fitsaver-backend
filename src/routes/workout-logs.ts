import type { FastifyInstance } from "fastify";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db/prisma.js";
import { AppError } from "../utils/errors.js";

const createWorkoutLogSchema = z.object({
  userId: z.string().uuid(),
  routineId: z.string().uuid(),
  durationSeconds: z.number().int().positive().optional(),
  completedData: z.unknown().optional()
});

export async function registerWorkoutLogRoutes(app: FastifyInstance) {
  app.post("/workout-logs", async (request, reply) => {
    const input = createWorkoutLogSchema.parse(request.body);
    const routine = await prisma.routine.findFirst({
      where: { id: input.routineId, userId: input.userId },
      select: { id: true }
    });

    if (!routine) {
      throw new AppError("Routine not found for this user.", 404, "ROUTINE_NOT_FOUND");
    }

    const log = await prisma.workoutLog.create({
      data: {
        userId: input.userId,
        routineId: input.routineId,
        durationSeconds: input.durationSeconds,
        completedData:
          input.completedData === undefined
            ? undefined
            : input.completedData === null
              ? Prisma.JsonNull
              : (input.completedData as Prisma.InputJsonValue)
      }
    });

    return reply.status(201).send(log);
  });
}
