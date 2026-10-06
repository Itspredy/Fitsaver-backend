import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../db/prisma.js";
import { acceptRoutineSchema } from "../schemas/routine.js";
import { AppError } from "../utils/errors.js";
import { resolveUser } from "../utils/identity.js";
import { routineDto, routineInclude } from "../utils/routine-dto.js";

export async function registerRoutineRoutes(app: FastifyInstance) {
  app.get("/routines", async request => {
    const user = await resolveUser(request);
    return (await prisma.routine.findMany({ where: { userId: user.id }, include: routineInclude, orderBy: { createdAt: "desc" } })).map(routineDto);
  });
  app.get("/routines/:id", async request => {
    const user = await resolveUser(request);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const routine = await prisma.routine.findFirst({ where: { id, userId: user.id }, include: routineInclude });
    if (!routine) throw new AppError("Routine not found.", 404, "ROUTINE_NOT_FOUND");
    return routineDto(routine);
  });
  app.patch("/routines/:id", async request => {
    const user = await resolveUser(request);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const input = acceptRoutineSchema.parse(request.body);
    return prisma.$transaction(async tx => {
      const routine = await tx.routine.findFirst({ where: { id, userId: user.id } });
      if (!routine) throw new AppError("Routine not found.", 404, "ROUTINE_NOT_FOUND");
      return routineDto(await tx.routine.update({ where: { id }, data: {
        title: input.title, estimatedDurationMinutes: input.estimatedDurationMinutes ?? null,
        exercises: { deleteMany: {}, create: input.exercises.map((exercise, sortOrder) => ({ ...exercise, sortOrder })) }
      }, include: routineInclude }));
    });
  });
  app.delete("/routines/:id", async (request, reply) => {
    const user = await resolveUser(request);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const result = await prisma.routine.deleteMany({ where: { id, userId: user.id } });
    if (!result.count) throw new AppError("Routine not found.", 404, "ROUTINE_NOT_FOUND");
    return reply.code(204).send();
  });
}
