import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import sharp from "sharp";
import { prisma } from "../db/prisma.js";
import { acceptRoutineSchema } from "../schemas/routine.js";
import { logger } from "../logger.js";
import { downloadVideoToFile, getVideoDurationSeconds } from "../services/media.js";
import { fetchSocialDownload } from "../services/rapidapi.js";
import { downloadSlideToFile, fetchApifySlideshow, slideshowPostId } from "../services/slideshow.js";
import { getVerifiedImportMetadata } from "../services/import-metadata.js";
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
      if (routine.mediaKind === "slideshow") exercises.forEach(exercise => {
        if (exercise.markerSeconds != null || (exercise.slideIndex != null && (exercise.slideIndex < 1 || exercise.slideIndex > (routine.slideCount ?? 0)))) {
          throw new AppError("Exercise slide must be within this slideshow.", 422, "INVALID_SLIDE_INDEX");
        }
      });
      else if (exercises.some(exercise => exercise.slideIndex != null)) throw new AppError("Video exercises cannot link to slides.", 422, "INVALID_SLIDE_INDEX");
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
    const routine = await prisma.routine.findFirst({ where: { id, userId: user.id }, select: { videoDurationSeconds: true, mediaKind: true } });
    if (!routine) throw new AppError("Routine not found.", 404, "ROUTINE_NOT_FOUND");
    if (routine.mediaKind !== "video") throw new AppError("This workout uses slide links instead of video markers.", 409, "VIDEO_UNAVAILABLE");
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
    const kind = await prisma.routine.findUnique({ where: { id }, select: { mediaKind: true } });
    if (kind?.mediaKind !== "video") throw new AppError("This workout contains slides, not a video.", 409, "VIDEO_UNAVAILABLE");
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
      if (download.mediaKind !== "video") throw new AppError("The source is no longer a video.", 409, "VIDEO_CHANGED");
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
  app.get("/routines/:id/slides", async request => {
    const user = await resolveUser(request);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const routine = await prisma.routine.findFirst({ where: { id, userId: user.id }, select: { mediaKind: true, slideCount: true } });
    if (!routine) throw new AppError("Routine not found.", 404, "ROUTINE_NOT_FOUND");
    if (routine.mediaKind !== "slideshow" || !routine.slideCount) throw new AppError("Slides are unavailable for this workout.", 409, "SLIDESHOW_UNAVAILABLE");
    return { count: routine.slideCount, slides: Array.from({ length: routine.slideCount }, (_, index) => ({ index: index + 1, url: `/routines/${id}/slides/${index + 1}` })) };
  });
  app.get("/routines/:id/slides/:index", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (request, reply) => {
    const user = await resolveUser(request);
    const { id, index } = z.object({ id: z.string().uuid(), index: z.coerce.number().int().positive() }).parse(request.params);
    const routine = await prisma.routine.findFirst({ where: { id, userId: user.id }, select: {
      sourceUrl: true, mediaKind: true, slideCount: true, importJob: { select: { id: true, rawDownloader: true } }
    } });
    if (!routine) throw new AppError("Routine not found.", 404, "ROUTINE_NOT_FOUND");
    if (routine.mediaKind !== "slideshow" || !routine.sourceUrl || !routine.importJob || !routine.slideCount || index > routine.slideCount) {
      throw new AppError("Slide not found.", 404, "SLIDE_NOT_FOUND");
    }
    const tempDir = await createDownloadTempDir();
    const controller = new AbortController();
    reply.raw.once("close", () => { controller.abort(); void cleanupTempDir(tempDir); });
    try {
      let media = await getVerifiedImportMetadata(routine.sourceUrl, routine.importJob.rawDownloader, "slideshow");
      if (media.mediaKind !== "slideshow" || media.slideCount !== routine.slideCount) throw new AppError("The source slideshow changed.", 409, "SLIDESHOW_CHANGED");
      const path = join(tempDir, "slide-image");
      try { await downloadSlideToFile(media.imageUrls[index - 1], path, controller.signal); }
      catch (error) {
        if (!(error instanceof AppError) || error.code !== "SLIDE_URL_EXPIRED") throw error;
        media = await fetchApifySlideshow(routine.sourceUrl);
        if (media.mediaKind !== "slideshow" || media.slideCount !== routine.slideCount || (
          slideshowPostId(routine.importJob.rawDownloader) && slideshowPostId(media.raw) !== slideshowPostId(routine.importJob.rawDownloader)
        )) throw new AppError("The source slideshow changed.", 409, "SLIDESHOW_CHANGED");
        await prisma.importJob.update({ where: { id: routine.importJob.id }, data: { rawDownloader: media.raw as Prisma.InputJsonValue } });
        await downloadSlideToFile(media.imageUrls[index - 1], path, controller.signal);
      }
      const jpegPath = join(tempDir, "slide.jpg");
      await sharp(path).rotate().jpeg({ quality: 92 }).toFile(jpegPath);
      const jpeg = await stat(jpegPath);
      reply.header("content-type", "image/jpeg");
      reply.header("content-length", jpeg.size);
      reply.header("cache-control", "private, no-store");
      return reply.send(createReadStream(jpegPath));
    } catch (error) { await cleanupTempDir(tempDir); throw error; }
  });
  app.delete("/routines/:id", async (request, reply) => {
    const user = await resolveUser(request);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const result = await prisma.routine.deleteMany({ where: { id, userId: user.id } });
    if (!result.count) throw new AppError("Routine not found.", 404, "ROUTINE_NOT_FOUND");
    return reply.code(204).send();
  });
}
