import { z } from "zod";
import { AppError } from "../utils/errors.js";

const rapidMediaSchema = z.object({
  url: z.string().url(),
  type: z.string().optional(),
  quality: z.string().optional(),
  extension: z.string().optional()
});

const rapidResponseSchema = z
  .object({
    url: z.string().optional(),
    source: z.string().optional(),
    author: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
    title: z.string().optional(),
    thumbnail: z.string().url().optional(),
    duration: z.union([z.number(), z.string()]).optional(),
    medias: z.array(rapidMediaSchema).optional()
  })
  .passthrough();

export type DownloadResult = {
  sourcePlatform?: string;
  title?: string;
  caption?: string;
  author?: string;
  thumbnailUrl?: string;
  durationSeconds?: number;
  videoUrl: string;
  raw: unknown;
};

function containsNotFoundData(value: unknown): boolean {
  if (typeof value === "string") {
    return value.toLowerCase().includes("not found data");
  }

  if (Array.isArray(value)) {
    return value.some(containsNotFoundData);
  }

  if (value && typeof value === "object") {
    return Object.values(value).some(containsNotFoundData);
  }

  return false;
}

function getAuthorName(author: string | Record<string, unknown> | undefined) {
  if (typeof author === "string") {
    return author;
  }

  if (author) {
    for (const key of ["name", "username", "nickname"]) {
      const value = author[key];
      if (typeof value === "string" && value.trim()) {
        return value.trim();
      }
    }
  }

  return undefined;
}

function getVideoQualityRank(quality: string | undefined) {
  const normalized = quality?.toLowerCase() ?? "";

  if (/\b720\b|720p|hd/.test(normalized)) {
    return 0;
  }

  if (/\b480\b|480p/.test(normalized)) {
    return 1;
  }

  if (/\b360\b|360p/.test(normalized)) {
    return 2;
  }

  return 3;
}

export function normalizeSocialDownload(raw: unknown): DownloadResult {
  if (containsNotFoundData(raw)) {
    throw new AppError("We could not read this link yet. Please try again in a moment.", 502, "DOWNLOADER_NOT_READY");
  }

  const parsed = rapidResponseSchema.parse(raw);
  const video = parsed.medias
    ?.filter((media) => {
      const type = media.type?.toLowerCase() ?? "";
      const extension = media.extension?.toLowerCase() ?? "";
      return type.includes("video") || extension === "mp4" || media.url.toLowerCase().includes(".mp4");
    })
    .sort((a, b) => getVideoQualityRank(a.quality) - getVideoQualityRank(b.quality))[0];

  if (!video) {
    throw new AppError("We could not find a playable video for this link.", 422, "VIDEO_URL_MISSING");
  }

  const parsedDuration =
    typeof parsed.duration === "number"
      ? parsed.duration
      : typeof parsed.duration === "string"
        ? Number.parseFloat(parsed.duration)
        : undefined;

  return {
    sourcePlatform: parsed.source,
    title: parsed.title,
    caption: parsed.title,
    author: getAuthorName(parsed.author),
    thumbnailUrl: parsed.thumbnail,
    durationSeconds: Number.isFinite(parsedDuration) ? parsedDuration : undefined,
    videoUrl: video.url,
    raw
  };
}
