import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Prisma } from "@prisma/client";
import sharp from "sharp";
import { config } from "../config.js";
import { prisma } from "../db/prisma.js";
import { logger } from "../logger.js";
import { routineDraftSchema, type RoutineDraft } from "../schemas/routine.js";
import { AppError, toAppFailure } from "../utils/errors.js";
import { cleanupTempDir, createJobTempDir } from "../utils/temp.js";
import { tryBuildDraftFromText } from "./draft-builder.js";
import { analyzeFramesWithGemini, analyzeSlidesWithGemini, analyzeTextWithGemini, suggestExerciseMarkers } from "./gemini.js";
import { transcribeAudio } from "./groq.js";
import {
  downloadVideoToFile,
  extractAudioIfPresent,
  extractSelectedFrames,
  getVideoDurationSeconds
} from "./media.js";
import { fetchSocialDownload } from "./rapidapi.js";
import { getVerifiedImportMetadata } from "./import-metadata.js";
import { assertVideoDuration } from "./video-duration.js";
import { downloadSlideToFile, fetchApifySlideshow, slideshowPostId } from "./slideshow.js";
import type { DownloadResult } from "./rapidapi-normalizer.js";

async function processSlideshow(importJobId: string, sourceUrl: string, initial: Extract<DownloadResult, { mediaKind: "slideshow" }>, tempDir: string) {
  let media = initial;
  const slides: Array<{ path: string; index: number }> = [];
  let totalBytes = 0;
  for (let index = 1; index <= media.slideCount; index += 1) {
    const original = join(tempDir, `slide-${index}.original`);
    let result;
    try { result = await downloadSlideToFile(media.imageUrls[index - 1], original); }
    catch (error) {
      if (!(error instanceof AppError) || error.code !== "SLIDE_URL_EXPIRED") throw error;
      const refreshed = await fetchApifySlideshow(sourceUrl);
      if (refreshed.mediaKind !== "slideshow" || refreshed.slideCount !== media.slideCount || (
        slideshowPostId(media.raw) && slideshowPostId(refreshed.raw) !== slideshowPostId(media.raw)
      )) {
        throw new AppError("The source slideshow changed during import.", 409, "SLIDESHOW_CHANGED");
      }
      media = refreshed;
      await prisma.importJob.update({ where: { id: importJobId }, data: { rawDownloader: media.raw as Prisma.InputJsonValue } });
      result = await downloadSlideToFile(media.imageUrls[index - 1], original);
    }
    totalBytes += result.bytes;
    if (totalBytes > config.MAX_SLIDESHOW_BYTES) throw new AppError("This slideshow is too large to import.", 413, "SLIDESHOW_TOO_LARGE");
    const compressed = join(tempDir, `slide-${index}.jpg`);
    await sharp(original).rotate().resize({ width: 1024, withoutEnlargement: true }).jpeg({ quality: 82 }).toFile(compressed);
    slides.push({ path: compressed, index });
  }
  await prisma.importJob.update({ where: { id: importJobId }, data: { stage: "FRAME_ANALYSIS", slideCount: media.slideCount } });
  const draft = await analyzeSlidesWithGemini({ title: media.title, caption: media.caption, slides });
  await saveDraft(importJobId, draft, { source: "gemini_slides", slideCount: media.slideCount });
}

async function saveDraft(importJobId: string, draft: RoutineDraft, rawAiJson: unknown) {
  await prisma.routineDraft.upsert({
    where: { importJobId },
    update: {
      title: draft.title,
      estimatedDurationMinutes: draft.estimatedDurationMinutes,
      confidence: draft.confidence,
      rawAiJson: rawAiJson as Prisma.InputJsonValue,
      routineJson: draft as Prisma.InputJsonValue
    },
    create: {
      importJobId,
      title: draft.title,
      estimatedDurationMinutes: draft.estimatedDurationMinutes,
      confidence: draft.confidence,
      rawAiJson: rawAiJson as Prisma.InputJsonValue,
      routineJson: draft as Prisma.InputJsonValue
    }
  });

  await prisma.importJob.update({
    where: { id: importJobId },
    data: {
      status: "NEEDS_REVIEW",
      stage: "DRAFT_READY",
      confidence: draft.confidence,
      completedAt: new Date()
    }
  });
}

export async function processImport(importJobId: string) {
  let tempDir: string | undefined;
  let failedStep = "video import";

  try {
    await prisma.importJob.update({
      where: { id: importJobId },
      data: { status: "PROCESSING", stage: "DOWNLOADING" }
    });

    const importJob = await prisma.importJob.findUniqueOrThrow({ where: { id: importJobId } });
    failedStep = "video length check";
    let download = await getVerifiedImportMetadata(importJob.sourceUrl, importJob.rawDownloader, importJob.mediaKind);

    await prisma.importJob.update({
      where: { id: importJobId },
      data: {
        sourcePlatform: download.sourcePlatform,
        sourceTitle: download.title,
        sourceCaption: download.caption,
        sourceAuthor: download.author,
        sourceThumbUrl: download.thumbnailUrl,
        rawDownloader: download.raw as Prisma.InputJsonValue,
        videoDurationSeconds: download.durationSeconds ?? null,
        mediaKind: download.mediaKind,
        slideCount: download.mediaKind === "slideshow" ? download.slideCount : null,
        stage: "CAPTION_CHECK"
      }
    });

    if (download.mediaKind === "slideshow") {
      tempDir = await createJobTempDir(importJobId);
      failedStep = "slideshow download and analysis";
      await processSlideshow(importJobId, importJob.sourceUrl, download, tempDir);
      return;
    }

    await prisma.importJob.update({
      where: { id: importJobId },
      data: { stage: "CAPTION_CHECK" }
    });

    let draft = tryBuildDraftFromText(download.caption ?? "", download.title ?? "Imported Workout");
    let source = "caption";
    let transcript = "";

    tempDir = await createJobTempDir(importJobId);
    const videoPath = join(tempDir, "source.mp4");
    const audioPath = join(tempDir, "audio.mp3");
    const frameDir = join(tempDir, "frames");
    await mkdir(frameDir, { recursive: true });

    failedStep = "video download";
    await prisma.importJob.update({ where: { id: importJobId }, data: { stage: "DOWNLOADING" } });
    try {
      await downloadVideoToFile(download.videoUrl, videoPath);
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== "VIDEO_URL_EXPIRED") throw error;
      const refreshed = await fetchSocialDownload(importJob.sourceUrl);
      download = { ...refreshed, durationSeconds: refreshed.durationSeconds ?? download.durationSeconds };
      if (download.mediaKind !== "video") throw new AppError("The source media changed.", 409, "VIDEO_CHANGED");
      assertVideoDuration(download.durationSeconds);
      await prisma.importJob.update({ where: { id: importJobId }, data: {
        rawDownloader: download.raw as Prisma.InputJsonValue, videoDurationSeconds: download.durationSeconds ?? null
      } });
      await downloadVideoToFile(download.videoUrl, videoPath);
    }
    const durationSeconds = await getVideoDurationSeconds(videoPath) ?? download.durationSeconds;
    await prisma.importJob.update({
      where: { id: importJobId },
      data: { videoDurationSeconds: durationSeconds ?? null, stage: "DOWNLOADED" }
    });

    if (!draft) {
      failedStep = "audio extraction and transcription";
      await prisma.importJob.update({ where: { id: importJobId }, data: { stage: "AUDIO_EXTRACT" } });
      const hasAudio = await extractAudioIfPresent(videoPath, audioPath);
      await prisma.importJob.update({ where: { id: importJobId }, data: { stage: "TRANSCRIBING" } });
      transcript = hasAudio ? await transcribeAudio(audioPath) : "";
      draft = tryBuildDraftFromText(
        [download.caption, transcript].filter(Boolean).join("\n"),
        download.title ?? "Imported Workout"
      );
      source = "transcript";
    }

    if (!draft) {
      failedStep = "Gemini text analysis";
      await prisma.importJob.update({ where: { id: importJobId }, data: { stage: "TEXT_ANALYSIS" } });
      try {
        draft = await analyzeTextWithGemini({ title: download.title, caption: download.caption, transcript });
        if (draft) source = "gemini_text";
      } catch (error) {
        if (!(error instanceof AppError) || ![
          "GEMINI_FAILED",
          "GEMINI_MODELS_UNAVAILABLE",
          "GEMINI_OVERLOADED",
          "GEMINI_SERVICE_UNAVAILABLE",
          "GEMINI_TIMEOUT",
          "GEMINI_CONNECTION_FAILED",
          "GEMINI_EMPTY"
        ].includes(error.code)) throw error;
        logger.warn({ importJobId, err: error }, "Text analysis unavailable; continuing with video frames");
      }
    }

    let frames;
    if (!draft) {
      failedStep = "Gemini video frame analysis";
      await prisma.importJob.update({ where: { id: importJobId }, data: { stage: "FRAME_ANALYSIS" } });
      frames = await extractSelectedFrames(videoPath, frameDir);
      draft = await analyzeFramesWithGemini({ caption: download.caption, transcript, frames });
      source = "gemini_frames";
    }

    try {
      await prisma.importJob.update({ where: { id: importJobId }, data: { stage: "FRAME_ANALYSIS" } });
      frames ??= await extractSelectedFrames(videoPath, frameDir);
      const markers = await suggestExerciseMarkers({ frames, exercises: draft.exercises, durationSeconds });
      draft = { ...draft, exercises: draft.exercises.map((exercise, index) => ({
        ...exercise, markerSeconds: markers[index] ?? null
      })) };
    } catch (error) {
      logger.warn({ importJobId, err: error }, "Exercise milestone suggestions unavailable");
    }

    await saveDraft(importJobId, routineDraftSchema.parse(draft), { source, transcript });
  } catch (error) {
    const failure = toAppFailure(error);
    await prisma.importJob.update({
      where: { id: importJobId },
      data: {
        status: "FAILED",
        stage: "ERROR",
        errorCode: failure.code,
        errorMessage: `${failedStep} failed. ${failure.message}`
      }
    }).catch(() => undefined);
    throw error;
  } finally {
    if (tempDir) {
      await cleanupTempDir(tempDir);
    }
  }
}
