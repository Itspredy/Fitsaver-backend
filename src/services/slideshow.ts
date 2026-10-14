import { createWriteStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import sharp from "sharp";
import { z } from "zod";
import { config } from "../config.js";
import { AppError } from "../utils/errors.js";
import type { DownloadResult } from "./rapidapi-normalizer.js";

// coder2077/tiktok-downloader (RcVgGhXSPD44RCkEb) returns one album row.
const imageSchema = z.object({
  type: z.literal("image"), download_url: z.string().url(),
  thumbnail_url: z.string().url().optional()
}).passthrough();
const albumSchema = z.object({
  inputUrl: z.string().url(), platform: z.literal("tiktok"), ok: z.literal(true),
  id: z.string().regex(/^\d+$/), type: z.literal("album"),
  items: z.array(imageSchema).min(1).max(35),
  caption: z.string().nullable().optional(),
  thumbnail_url: z.string().url().nullable().optional()
}).passthrough();

function assertImageUrl(value: string) {
  const url = new URL(value);
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || url.username || url.password ||
    !(host === "api.apify.com" || /(^|\.)tiktokcdn(?:-[a-z0-9]+)?\.com$/.test(host))) {
    throw new AppError("The slideshow provider returned an unsafe image link.", 502, "SLIDESHOW_PROVIDER_FAILED");
  }
}

export function normalizeApifySlideshow(raw: unknown): DownloadResult {
  if (!Array.isArray(raw) || raw.length !== 1) throw new AppError("The provider did not return one slideshow.", 422, "SLIDESHOW_INCOMPLETE");
  const parsed = albumSchema.safeParse(raw[0]);
  if (!parsed.success) {
    if ((raw[0] as { ok?: unknown } | null)?.ok === false) throw new AppError("This public slideshow is unavailable.", 422, "SLIDESHOW_UNAVAILABLE");
    throw new AppError("The provider returned an incomplete slideshow.", 422, "SLIDESHOW_INCOMPLETE");
  }
  const album = parsed.data;
  const urls = album.items.map(item => item.download_url);
  urls.forEach(assertImageUrl);
  if (new Set(urls).size !== urls.length) throw new AppError("The provider returned duplicate slides.", 422, "SLIDESHOW_INCOMPLETE");
  const inputId = new URL(album.inputUrl).pathname.match(/\/photo\/(\d+)/)?.[1];
  if (inputId && inputId !== album.id) throw new AppError("The provider returned a different post.", 409, "SLIDESHOW_CHANGED");
  return {
    mediaKind: "slideshow", sourcePlatform: "tiktok", title: album.caption?.trim() || "TikTok workout",
    caption: album.caption ?? undefined,
    thumbnailUrl: album.thumbnail_url ?? urls[0], imageUrls: urls,
    slideCount: urls.length, raw: { provider: "apify", actor: "RcVgGhXSPD44RCkEb", result: album }
  };
}

export function slideshowPostId(raw: unknown): string | undefined {
  if (!raw || typeof raw !== "object" || !("provider" in raw) || (raw as { provider?: unknown }).provider !== "apify") return undefined;
  const result = (raw as { result?: { id?: unknown } }).result;
  return typeof result?.id === "string" ? result.id : undefined;
}

export async function fetchApifySlideshow(sourceUrl: string): Promise<DownloadResult> {
  if (!config.APIFY_TOKEN || !config.APIFY_SLIDESHOW_ACTOR) throw new AppError("Slideshow provider configuration is missing.", 503, "MISSING_APIFY_TOKEN");
  const endpoint = `https://api.apify.com/v2/acts/${encodeURIComponent(config.APIFY_SLIDESHOW_ACTOR)}/run-sync-get-dataset-items?maxTotalChargeUsd=0.01`;
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST", signal: AbortSignal.timeout(300_000),
      headers: { authorization: `Bearer ${config.APIFY_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ urls: [sourceUrl] })
    });
  } catch {
    throw new AppError("The slideshow provider did not respond. Try again later.", 503, "SLIDESHOW_PROVIDER_TIMEOUT");
  }
  if (!response.ok) {
    const code = [401, 403].includes(response.status) ? "SLIDESHOW_PROVIDER_AUTH" : "SLIDESHOW_PROVIDER_FAILED";
    throw new AppError("The slideshow provider could not read this post.", 502, code);
  }
  const raw = await response.json().catch(() => null);
  const normalized = normalizeApifySlideshow(raw);
  const requestedId = new URL(sourceUrl).pathname.match(/\/photo\/(\d+)/)?.[1];
  const actualId = slideshowPostId(normalized.raw);
  if (requestedId && requestedId !== actualId) throw new AppError("The provider returned a different post.", 409, "SLIDESHOW_CHANGED");
  return normalized;
}

export async function downloadSlideToFile(url: string, outputPath: string, signal?: AbortSignal) {
  assertImageUrl(url);
  let response: Response | undefined;
  let currentUrl = url;
  try {
    for (let redirectCount = 0; redirectCount <= 3; redirectCount += 1) {
      response = await fetch(currentUrl, { redirect: "manual", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000) });
      if (![301, 302, 303, 307, 308].includes(response.status)) break;
      const location = response.headers.get("location");
      if (!location || redirectCount === 3) throw new Error("Too many image redirects");
      currentUrl = new URL(location, currentUrl).toString();
      assertImageUrl(currentUrl);
    }
  }
  catch { throw new AppError("A slide could not be downloaded.", 502, "SLIDE_DOWNLOAD_FAILED"); }
  if (!response?.ok || !response.body) {
    throw new AppError("A slide link expired.", 502, [401, 403, 404, 410].includes(response?.status ?? 0) ? "SLIDE_URL_EXPIRED" : "SLIDE_DOWNLOAD_FAILED");
  }
  const known = Number(response.headers.get("content-length") ?? 0);
  if (known > config.MAX_SLIDE_BYTES) throw new AppError("A slide is too large.", 413, "SLIDESHOW_TOO_LARGE");
  let bytes = 0;
  const limiter = new Transform({ transform(chunk: Buffer, _encoding, done) {
    bytes += chunk.length;
    done(bytes > config.MAX_SLIDE_BYTES ? new AppError("A slide is too large.", 413, "SLIDESHOW_TOO_LARGE") : null, chunk);
  } });
  try { await pipeline(Readable.fromWeb(response.body), limiter, createWriteStream(outputPath)); }
  catch (error) { if (error instanceof AppError) throw error; throw new AppError("A slide could not be downloaded.", 502, "SLIDE_DOWNLOAD_FAILED"); }
  const file = await stat(outputPath);
  const metadata = await sharp(outputPath).metadata().catch(() => null);
  if (!metadata || !["jpeg", "png", "webp"].includes(metadata.format ?? "") || !metadata.width || !metadata.height) {
    throw new AppError("A slide is not a usable image.", 422, "SLIDE_INVALID_IMAGE");
  }
  return { bytes: file.size, contentType: metadata.format === "jpeg" ? "image/jpeg" : `image/${metadata.format}` };
}
