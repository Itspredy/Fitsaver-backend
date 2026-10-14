import { z } from "zod";
import { AppError } from "../utils/errors.js";
import { parseDurationSeconds } from "./video-duration.js";

const rapidMediaSchema = z.object({
  url: z.string().url(),
  type: z.string().optional(),
  quality: z.string().optional(),
  extension: z.string().optional(),
  index: z.number().int().positive().optional()
}).passthrough();

const rapidResponseSchema = z
  .object({
    url: z.string().optional(),
    source: z.string().optional(),
    author: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
    title: z.string().optional(),
    thumbnail: z.string().url().optional(),
    duration: z.unknown().optional(),
    photoCount: z.number().int().positive().optional(),
    medias: z.array(rapidMediaSchema).optional()
  })
  .passthrough();

type DownloadBase = {
  sourcePlatform?: string;
  title?: string;
  caption?: string;
  author?: string;
  thumbnailUrl?: string;
  durationSeconds?: number;
  raw: unknown;
};
export type DownloadResult = DownloadBase & (
  { mediaKind: "video"; videoUrl: string; imageUrls?: never; slideCount?: never } |
  { mediaKind: "slideshow"; imageUrls: string[]; slideCount: number; videoUrl?: never }
);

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

  const parsedDuration = parseDurationSeconds(parsed.duration);

  const common = {
    sourcePlatform: parsed.source,
    title: parsed.title,
    caption: parsed.title,
    author: getAuthorName(parsed.author),
    thumbnailUrl: parsed.thumbnail,
    durationSeconds: parsedDuration,
    raw
  };
  if (!video) {
    const images = parsed.medias?.filter(media => {
      const type = media.type?.toLowerCase() ?? "";
      const extension = media.extension?.toLowerCase() ?? "";
      return type.includes("image") || ["jpg", "jpeg", "png", "webp"].includes(extension);
    }) ?? [];
    if (parsed.photoCount && parsed.photoCount <= 35 && images.length === parsed.photoCount && images.every(media => media.index !== undefined)) {
      const sorted = [...images].sort((a, b) => a.index! - b.index!);
      if (sorted.every((media, index) => media.index === index + 1)) {
        return { ...common, mediaKind: "slideshow", imageUrls: sorted.map(media => media.url), slideCount: sorted.length };
      }
    }
    throw new AppError("The photo post needs the slideshow provider.", 422, "PHOTO_PROVIDER_REQUIRED");
  }

  return {
    ...common,
    mediaKind: "video",
    videoUrl: video.url,
  };
}
