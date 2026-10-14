import type { FastifyInstance } from "fastify";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { config } from "../config.js";
import { prisma } from "../db/prisma.js";
import { getImportQueue } from "../queues/import-queue.js";
import { identifyLink } from "../services/link-identification.js";
import { assertImportUsageAvailable, importUsageKeys, releaseImportUsage, reserveImportUsage } from "../services/import-usage.js";
import { fetchSocialDownload } from "../services/rapidapi.js";
import { assertVideoDuration } from "../services/video-duration.js";
import { acceptRoutineSchema } from "../schemas/routine.js";
import { AppError } from "../utils/errors.js";
import { resolveUser } from "../utils/identity.js";
import { assertMarkerWithinVideo, draftExercises, retainSuggestedMarkers } from "../utils/markers.js";
import { routineDto, routineInclude } from "../utils/routine-dto.js";
import { identifyLinkSupport } from "../utils/link-support.js";

const createImportSchema = z.object({
  sourceUrl: z.string().min(1).max(2_000),
  clientRequestId: z.string().uuid()
});

type ImportDependencies = {
  fetchMetadata?: typeof fetchSocialDownload;
  enqueue?: (importJobId: string) => Promise<unknown>;
};

export async function registerImportRoutes(app: FastifyInstance, dependencies: ImportDependencies = {}) {
  const fetchMetadata = dependencies.fetchMetadata ?? fetchSocialDownload;
  const enqueue = dependencies.enqueue ?? ((id: string) => getImportQueue().add("process-import", { importJobId: id }, { jobId: id }));
  app.post("/imports", async (request, reply) => {
    const input = createImportSchema.parse(request.body);
    const support = identifyLinkSupport(input.sourceUrl);
    if (!support.canImport) throw new AppError(support.message, 422, support.status === "COMING_SOON" ? "PLATFORM_COMING_SOON" : "PLATFORM_UNSUPPORTED");
    const user = await resolveUser(request);
    const existing = await prisma.importJob.findUnique({ where: { userId_clientRequestId: { userId: user.id, clientRequestId: input.clientRequestId } } });
    if (existing) return reply.code(202).send({ importId: existing.id, status: existing.status });
    const link = await identifyLink(input.sourceUrl);
    await assertImportUsageAvailable(prisma, user.id, importUsageKeys(new Date()), { daily: config.DAILY_IMPORT_LIMIT, monthly: config.MONTHLY_IMPORT_LIMIT });
    const photoUrl = support.platform === "tiktok" && /\/photo\/\d+/.test(new URL(link.normalizedUrl).pathname);
    let candidatePhoto = photoUrl;
    let metadata: Awaited<ReturnType<typeof fetchSocialDownload>> | undefined;
    if (!photoUrl) {
      try { metadata = await fetchMetadata(link.normalizedUrl); }
      catch (error) {
        const shortTikTok = ["vm.tiktok.com", "vt.tiktok.com"].includes(new URL(link.normalizedUrl).hostname);
        if (!(support.platform === "tiktok" && error instanceof AppError && (error.code === "PHOTO_PROVIDER_REQUIRED" || shortTikTok && error.code === "DOWNLOADER_NOT_READY"))) throw error;
        candidatePhoto = true;
      }
    }
    // RapidAPI may identify a photo post, but the selected Apify actor supplies its slides.
    if (metadata?.mediaKind === "slideshow") {
      candidatePhoto = true;
      metadata = undefined;
    }
    if (metadata?.mediaKind === "video") assertVideoDuration(metadata.durationSeconds);
    if (candidatePhoto && !config.APIFY_TOKEN) {
      throw new AppError("Slideshow provider configuration is missing.", 503, "MISSING_APIFY_TOKEN");
    }
    const usageKeys = importUsageKeys(new Date());
    let job;
    try {
      job = await prisma.$transaction(async tx => {
        await reserveImportUsage(tx, user.id, usageKeys, {
          daily: config.DAILY_IMPORT_LIMIT,
          monthly: config.MONTHLY_IMPORT_LIMIT
        });
        const created = await tx.importJob.create({ data: {
          ...input, sourceUrl: link.normalizedUrl, userId: user.id, status: "QUEUED", stage: "CREATED",
          mediaKind: metadata?.mediaKind ?? (candidatePhoto ? "slideshow" : "video"),
          slideCount: null,
          videoDurationSeconds: metadata?.mediaKind === "video" ? metadata.durationSeconds ?? null : null,
          rawDownloader: metadata?.raw as Prisma.InputJsonValue | undefined,
          sourcePlatform: metadata?.sourcePlatform ?? support.platform, sourceTitle: metadata?.title, sourceCaption: metadata?.caption,
          sourceAuthor: metadata?.author, sourceThumbUrl: metadata?.thumbnailUrl
        } });
        return created;
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code)) {
        const duplicate = await prisma.importJob.findUnique({ where: { userId_clientRequestId: { userId: user.id, clientRequestId: input.clientRequestId } } });
        if (duplicate) return reply.code(202).send({ importId: duplicate.id, status: duplicate.status });
        throw new AppError("Another import is starting. Try again in a moment.", 409, "IMPORT_BUSY");
      }
      throw error;
    }
    try {
      await enqueue(job.id);
    } catch {
      await prisma.$transaction(async tx => {
        await tx.importJob.update({ where: { id: job.id }, data: { status: "FAILED", stage: "ERROR", errorCode: "QUEUE_UNAVAILABLE", errorMessage: "We could not start this import. Please try again." } });
        await releaseImportUsage(tx, user.id, usageKeys);
      });
      // Return the durable job so the client can recover even after a timeout.
    }
    return reply.code(202).send({ importId: job.id, status: job.status });
  });
  app.get("/imports/:id", async request => {
    const user = await resolveUser(request);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const job = await prisma.importJob.findFirst({
      where: { id, userId: user.id },
      include: { draft: true, routine: { include: routineInclude } }
    });
    if (!job) throw new AppError("Import not found.", 404, "IMPORT_NOT_FOUND");
    // Provider payloads/transcripts/internal identity never belong in mobile responses.
    return {
      id: job.id, sourceUrl: job.sourceUrl, sourcePlatform: job.sourcePlatform, sourceTitle: job.sourceTitle,
      sourceThumbUrl: job.sourceThumbUrl, sourceAuthor: job.sourceAuthor, status: job.status, stage: job.stage,
      videoDurationSeconds: job.videoDurationSeconds,
      mediaKind: job.mediaKind, slideCount: job.slideCount,
      confidence: job.confidence, errorCode: job.errorCode, errorMessage: job.errorMessage,
      draft: job.draft ? { routineJson: job.draft.routineJson } : null,
      routine: job.routine ? routineDto(job.routine) : null
    };
  });
  app.post("/imports/:id/accept", async request => {
    const user = await resolveUser(request);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const input = acceptRoutineSchema.parse(request.body);
    try {
      return await prisma.$transaction(async tx => {
        const job = await tx.importJob.findFirst({ where: { id, userId: user.id }, include: { draft: true, routine: { include: routineInclude } } });
        if (!job?.draft) throw new AppError("Draft not found.", 404, "DRAFT_NOT_FOUND");
        if (job.routine) return routineDto(job.routine);
        if (job.status !== "NEEDS_REVIEW") throw new AppError("This import is no longer ready to save.", 409, "DRAFT_UNAVAILABLE");
        const exercises = retainSuggestedMarkers(input.exercises, draftExercises(job.draft.routineJson));
        exercises.forEach(exercise => assertMarkerWithinVideo(exercise.markerSeconds, job.videoDurationSeconds));
        if (job.mediaKind === "slideshow") exercises.forEach(exercise => {
          if (exercise.markerSeconds != null || (exercise.slideIndex != null && (exercise.slideIndex < 1 || exercise.slideIndex > (job.slideCount ?? 0)))) {
            throw new AppError("Exercise slide must be within this slideshow.", 422, "INVALID_SLIDE_INDEX");
          }
        });
        else if (exercises.some(exercise => exercise.slideIndex != null)) throw new AppError("Video exercises cannot link to slides.", 422, "INVALID_SLIDE_INDEX");
        const routine = await tx.routine.create({ data: {
          userId: user.id, importJobId: id, sourceUrl: job.sourceUrl, title: input.title,
          estimatedDurationMinutes: input.estimatedDurationMinutes,
          videoDurationSeconds: job.videoDurationSeconds,
          mediaKind: job.mediaKind, slideCount: job.slideCount,
          exercises: { create: exercises.map((exercise, sortOrder) => ({ ...exercise, sortOrder })) }
        }, include: routineInclude });
        await tx.importJob.update({ where: { id }, data: { status: "COMPLETED", stage: "DONE", completedAt: new Date() } });
        return routineDto(routine);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const existing = await prisma.routine.findFirst({ where: { importJobId: id, userId: user.id }, include: routineInclude });
        if (existing) return routineDto(existing);
      }
      throw error;
    }
  });
}
