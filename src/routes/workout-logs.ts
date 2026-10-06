import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../db/prisma.js";
import { AppError } from "../utils/errors.js";
import { resolveUser } from "../utils/identity.js";
import { currentStreak, dateKey } from "../utils/streak.js";

const completionSchema = z.object({
  clientCompletionId: z.string().uuid(), routineId: z.string().uuid(),
  completedAt: z.string().datetime(), durationSeconds: z.number().int().nonnegative().max(86400),
  completedData: z.object({
    routineTitle: z.string().trim().min(1).max(200),
    exercises: z.array(z.object({ name: z.string().min(1), sets: z.array(z.object({
      reps: z.string().max(100), weightKg: z.number().nonnegative().max(2000).nullable(), done: z.literal(true)
    })).min(1).max(100) })).min(1).max(100)
  })
});

export async function registerWorkoutLogRoutes(app: FastifyInstance) {
  app.post("/workout-logs", async (request, reply) => {
    const user = await resolveUser(request);
    const input = completionSchema.parse(request.body);
    if (new Date(input.completedAt).getTime() > Date.now() + 300000) throw new AppError("Completion time is in the future.", 400, "INVALID_COMPLETION_TIME");
    const key = { userId_clientCompletionId: { userId: user.id, clientCompletionId: input.clientCompletionId } };
    const existing = await prisma.workoutLog.findUnique({ where: key });
    if (existing) return existing;
    const routine = await prisma.routine.findFirst({ where: { id: input.routineId, userId: user.id } });
    if (!routine) throw new AppError("Routine not found.", 404, "ROUTINE_NOT_FOUND");
    const log = await prisma.workoutLog.upsert({ where: key, update: {}, create: {
      ...input, completedAt: new Date(input.completedAt), userId: user.id, routineTitle: input.completedData.routineTitle
    } });
    return reply.code(201).send(log);
  });
  app.get("/workout-logs", async request => {
    const user = await resolveUser(request);
    const query = z.object({ cursor: z.string().uuid().optional(), limit: z.coerce.number().int().min(1).max(50).default(20) }).parse(request.query);
    if (query.cursor && !await prisma.workoutLog.findFirst({ where: { id: query.cursor, userId: user.id } })) {
      throw new AppError("History position not found. Refresh the list.", 400, "INVALID_CURSOR");
    }
    const logs = await prisma.workoutLog.findMany({
      where: { userId: user.id }, orderBy: [{ completedAt: "desc" }, { id: "desc" }], take: query.limit + 1,
      ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {})
    });
    const items = logs.slice(0, query.limit);
    return { items, nextCursor: logs.length > query.limit ? items.at(-1)!.id : null };
  });
  app.get("/profile/summary", async request => {
    const user = await resolveUser(request);
    const { timeZone } = z.object({ timeZone: z.string().max(100).default("UTC") }).parse(request.query);
    dateKey(new Date(), timeZone);
    const [routineCount, logs] = await Promise.all([
      prisma.routine.count({ where: { userId: user.id } }),
      prisma.workoutLog.findMany({ where: { userId: user.id }, select: { completedAt: true, durationSeconds: true } })
    ]);
    return { routineCount, workoutCount: logs.length, currentStreak: currentStreak(logs.map(l => l.completedAt), timeZone),
      totalMinutes: Math.round(logs.reduce((total, log) => total + (log.durationSeconds ?? 0), 0) / 60) };
  });
}
