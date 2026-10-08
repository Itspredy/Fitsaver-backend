import { config } from "../config.js";
import { AppError } from "../utils/errors.js";
import { normalizeSocialDownload, type DownloadResult } from "./rapidapi-normalizer.js";
import { setTimeout as delay } from "node:timers/promises";

export type { DownloadResult } from "./rapidapi-normalizer.js";

const retryableDownloaderCodes = new Set(["DOWNLOADER_NOT_READY"]);
const maxRapidApiAttempts = 3;

async function requestSocialDownload(sourceUrl: string, signal: AbortSignal) {
  const response = await fetch(`${config.RAPIDAPI_BASE_URL}/v1/social/autolink`, {
    method: "POST",
    signal,
    headers: {
      "content-type": "application/json",
      "x-rapidapi-key": config.RAPIDAPI_KEY ?? "",
      "x-rapidapi-host": config.RAPIDAPI_HOST
    },
    body: JSON.stringify({ url: sourceUrl })
  });

  if (!response.ok) {
    throw new AppError("The video downloader is temporarily unavailable. Please try again.", 502, "RAPIDAPI_FAILED");
  }

  return normalizeSocialDownload(await response.json());
}

export async function fetchSocialDownload(sourceUrl: string, timeoutMs = 10_000): Promise<DownloadResult> {
  if (!config.RAPIDAPI_KEY) {
    throw new AppError("Downloader configuration is missing.", 500, "MISSING_RAPIDAPI_KEY");
  }

  const controller = new AbortController();
  const timeoutError = new AppError("Checking video length took too long. Please try again.", 504, "VIDEO_METADATA_TIMEOUT");
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(timeoutError); }, timeoutMs);
  });
  const lookup = async () => {
    let lastError: unknown;
    for (let attempt = 1; attempt <= maxRapidApiAttempts; attempt += 1) {
      try {
        return await requestSocialDownload(sourceUrl, controller.signal);
      } catch (error) {
        lastError = error;
        const shouldRetry =
          error instanceof AppError && retryableDownloaderCodes.has(error.code) && attempt < maxRapidApiAttempts;
        if (!shouldRetry) throw error;
        await delay(400 * attempt, undefined, { signal: controller.signal });
      }
    }
    throw lastError;
  };
  try {
    return await Promise.race([lookup(), deadline]);
  } finally {
    clearTimeout(timer!);
  }
}
