import { createReadStream } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../db/prisma.js";
import { acceptRoutineSchema } from "../schemas/routine.js";
import { logger } from "../logger.js";
import { downloadVideoToFile, getVideoDurationSeconds } from "../services/media.js";
import { fetchSocialDownload } from "../services/rapidapi.js";
import { AppError } from "../utils/errors.js";
import { resolveUser } from "../utils/identity.js";
import { assertMarkerWithinVideo, retainSuggestedMarkers } from "../utils/markers.js";
import { routineDto, routineInclude } from "../utils/routine-dto.js";
import { cleanupTempDir, createDownloadTempDir } from "../utils/temp.js";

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
      const routine = await tx.routine.findFirst({ where: { id, userId: user.id }, include: { exercises: { orderBy: { sortOrder: "asc" } } } });
      if (!routine) throw new AppError("Routine not found.", 404, "ROUTINE_NOT_FOUND");
      const exercises = retainSuggestedMarkers(input.exercises, routine.exercises);
      exercises.forEach(exercise => assertMarkerWithinVideo(exercise.markerSeconds, routine.videoDurationSeconds));
      return routineDto(await tx.routine.update({ where: { id }, data: {
        title: input.title, estimatedDurationMinutes: input.estimatedDurationMinutes ?? null,
        exercises: { deleteMany: {}, create: exercises.map((exercise, sortOrder) => ({ ...exercise, sortOrder })) }
      }, include: routineInclude }));
    });
  });
  app.patch("/routines/:id/exercises/:exerciseId/marker", async request => {
    const user = await resolveUser(request);
    const { id, exerciseId } = z.object({ id: z.string().uuid(), exerciseId: z.string().uuid() }).parse(request.params);
    const { markerSeconds } = z.object({ markerSeconds: z.number().finite().nonnegative().nullable() }).strict().parse(request.body);
    const routine = await prisma.routine.findFirst({ where: { id, userId: user.id }, select: { videoDurationSeconds: true } });
    if (!routine) throw new AppError("Routine not found.", 404, "ROUTINE_NOT_FOUND");
    assertMarkerWithinVideo(markerSeconds, routine.videoDurationSeconds);
    const updated = await prisma.exercise.updateMany({ where: { id: exerciseId, routineId: id }, data: { markerSeconds } });
    if (!updated.count) throw new AppError("Exercise not found.", 404, "EXERCISE_NOT_FOUND");
    return { exerciseId, markerSeconds };
  });
  app.get("/routines/:id/video", { config: { rateLimit: { max: 3, timeWindow: "1 minute" } } }, async (request, reply) => {
    const user = await resolveUser(request);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const routine = await prisma.routine.findFirst({ where: { id, userId: user.id }, select: { sourceUrl: true, videoDurationSeconds: true } });
    if (!routine) throw new AppError("Routine not found.", 404, "ROUTINE_NOT_FOUND");
    if (!routine.sourceUrl) {
      throw new AppError("Offline video is unavailable for this workout.", 409, "VIDEO_UNAVAILABLE");
    }
    const tempDir = await createDownloadTempDir();
    const controller = new AbortController();
    const onClose = () => {
      controller.abort();
      void cleanupTempDir(tempDir).catch(error => logger.warn({ error, tempDir }, "Could not clean up delivered video"));
    };
    reply.raw.once("close", onClose);
    try {
      const download = await fetchSocialDownload(routine.sourceUrl);
      const videoPath = join(tempDir, "source-video");
      const media = await downloadVideoToFile(download.videoUrl, videoPath, controller.signal);
      const deliveryDuration = await getVideoDurationSeconds(videoPath);
      if (deliveryDuration !== undefined && routine.videoDurationSeconds !== null
        && Math.abs(deliveryDuration - routine.videoDurationSeconds) > 2) {
        throw new AppError("The source video has changed since this workout was imported.", 409, "VIDEO_CHANGED");
      }
      if (reply.raw.destroyed) throw new AppError("Video download was interrupted.", 499, "VIDEO_DELIVERY_ABORTED");
      reply.header("content-type", media.contentType);
      reply.header("content-length", media.bytes);
      reply.header("cache-control", "private, no-store");
      return reply.send(createReadStream(videoPath));
    } catch (error) {
      reply.raw.off("close", onClose);
      await cleanupTempDir(tempDir);
      throw error;
    }
  });
  app.delete("/routines/:id", async (request, reply) => {
    const user = await resolveUser(request);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const result = await prisma.routine.deleteMany({ where: { id, userId: user.id } });
    if (!result.count) throw new AppError("Routine not found.", 404, "ROUTINE_NOT_FOUND");
    return reply.code(204).send();
  });
}
