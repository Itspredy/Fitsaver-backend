import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../db/prisma.js";
import { AppError } from "../utils/errors.js";

export async function registerRoutineRoutes(app: FastifyInstance) {
  app.get("/routines", async (request) => {
    const query = z.object({ userId: z.string().uuid() }).parse(request.query);

    return prisma.routine.findMany({
      where: { userId: query.userId },
      include: { exercises: { orderBy: { sortOrder: "asc" } } },
      orderBy: { createdAt: "desc" }
    });
  });

  app.get("/routines/:id", async (request) => {
    const params = z.object({ id: z.string().uuid() }).parse(request.params);
    const routine = await prisma.routine.findUnique({
      where: { id: params.id },
      include: { exercises: { orderBy: { sortOrder: "asc" } } }
    });

    if (!routine) {
      throw new AppError("Routine not found.", 404, "ROUTINE_NOT_FOUND");
    }

    return routine;
  });
}
