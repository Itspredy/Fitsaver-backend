import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Prisma } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import { routineDraftSchema, type RoutineDraft } from "../schemas/routine.js";
import { toAppFailure } from "../utils/errors.js";
import { cleanupTempDir, createJobTempDir } from "../utils/temp.js";
import { tryBuildDraftFromText } from "./draft-builder.js";
import { analyzeFramesWithGemini, analyzeTextWithGemini } from "./gemini.js";
import { transcribeAudio } from "./groq.js";
import {
  downloadVideoToFile,
  extractAudioIfPresent,
  extractSelectedFrames,
  getVideoDurationSeconds
} from "./media.js";
import { fetchSocialDownload } from "./rapidapi.js";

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

  try {
    await prisma.importJob.update({
      where: { id: importJobId },
      data: { status: "PROCESSING", stage: "DOWNLOADING" }
    });

    const importJob = await prisma.importJob.findUniqueOrThrow({ where: { id: importJobId } });
    const download = await fetchSocialDownload(importJob.sourceUrl);

    await prisma.importJob.update({
      where: { id: importJobId },
      data: {
        sourcePlatform: download.sourcePlatform,
        sourceTitle: download.title,
        sourceCaption: download.caption,
        sourceAuthor: download.author,
        sourceThumbUrl: download.thumbnailUrl,
        rawDownloader: download.raw as Prisma.InputJsonValue,
        stage: "DOWNLOADED"
      }
    });

    await prisma.importJob.update({
      where: { id: importJobId },
      data: { stage: "CAPTION_CHECK" }
    });

    const captionDraft = tryBuildDraftFromText(download.caption ?? "", download.title ?? "Imported Workout");
    if (captionDraft) {
      await saveDraft(importJobId, captionDraft, { source: "caption" });
      return;
    }

    tempDir = await createJobTempDir(importJobId);
    const videoPath = join(tempDir, "source.mp4");
    const audioPath = join(tempDir, "audio.mp3");
    const frameDir = join(tempDir, "frames");
    await mkdir(frameDir, { recursive: true });

    await downloadVideoToFile(download.videoUrl, videoPath);
    await getVideoDurationSeconds(videoPath);

    await prisma.importJob.update({
      where: { id: importJobId },
      data: { stage: "AUDIO_EXTRACT" }
    });

    const hasAudio = await extractAudioIfPresent(videoPath, audioPath);

    await prisma.importJob.update({
      where: { id: importJobId },
      data: { stage: "TRANSCRIBING" }
    });

    const transcript = hasAudio ? await transcribeAudio(audioPath) : "";
    const transcriptDraft = tryBuildDraftFromText(
      [download.caption, transcript].filter(Boolean).join("\n"),
      download.title ?? "Imported Workout"
    );

    if (transcriptDraft) {
      await saveDraft(importJobId, transcriptDraft, { source: "transcript", transcript });
      return;
    }

    await prisma.importJob.update({
      where: { id: importJobId },
      data: { stage: "TEXT_ANALYSIS" }
    });

    const textDraft = await analyzeTextWithGemini({
      title: download.title,
      caption: download.caption,
      transcript
    });

    if (textDraft) {
      await saveDraft(importJobId, routineDraftSchema.parse(textDraft), {
        source: "gemini_text",
        transcript
      });
      return;
    }

    await prisma.importJob.update({
      where: { id: importJobId },
      data: { stage: "SCENE_DETECT" }
    });

    const frames = await extractSelectedFrames(videoPath, frameDir);

    await prisma.importJob.update({
      where: { id: importJobId },
      data: { stage: "FRAME_ANALYSIS" }
    });

    const visualDraft = await analyzeFramesWithGemini({
      caption: download.caption,
      transcript,
      framePaths: frames
    });

    await saveDraft(importJobId, routineDraftSchema.parse(visualDraft), {
      source: "gemini_frames",
      transcript
    });
  } catch (error) {
    const failure = toAppFailure(error);
    await prisma.importJob.update({
      where: { id: importJobId },
      data: {
        status: "FAILED",
        stage: "ERROR",
        errorCode: failure.code,
        errorMessage: failure.message
      }
    }).catch(() => undefined);
    throw error;
  } finally {
    if (tempDir) {
      await cleanupTempDir(tempDir);
    }
  }
}
