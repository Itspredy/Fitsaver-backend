import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Prisma } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import { logger } from "../logger.js";
import { routineDraftSchema, type RoutineDraft } from "../schemas/routine.js";
import { AppError, toAppFailure } from "../utils/errors.js";
import { cleanupTempDir, createJobTempDir } from "../utils/temp.js";
import { tryBuildDraftFromText } from "./draft-builder.js";
import { analyzeFramesWithGemini, analyzeTextWithGemini, suggestExerciseMarkers } from "./gemini.js";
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
    let download = await getVerifiedImportMetadata(importJob.sourceUrl, importJob.rawDownloader);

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
        stage: "CAPTION_CHECK"
      }
    });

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
