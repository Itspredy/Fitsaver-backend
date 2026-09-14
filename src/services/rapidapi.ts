import { config } from "../config.js";
import { AppError } from "../utils/errors.js";
import { normalizeSocialDownload, type DownloadResult } from "./rapidapi-normalizer.js";

export type { DownloadResult } from "./rapidapi-normalizer.js";

const retryableDownloaderCodes = new Set(["DOWNLOADER_NOT_READY"]);
const maxRapidApiAttempts = 3;

function wait(ms: number) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function requestSocialDownload(sourceUrl: string) {
  const response = await fetch(`${config.RAPIDAPI_BASE_URL}/v1/social/autolink`, {
    method: "POST",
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

export async function fetchSocialDownload(sourceUrl: string): Promise<DownloadResult> {
  if (!config.RAPIDAPI_KEY) {
    throw new AppError("Downloader configuration is missing.", 500, "MISSING_RAPIDAPI_KEY");
  }

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxRapidApiAttempts; attempt += 1) {
    try {
      return await requestSocialDownload(sourceUrl);
    } catch (error) {
      lastError = error;
      const shouldRetry =
        error instanceof AppError && retryableDownloaderCodes.has(error.code) && attempt < maxRapidApiAttempts;

      if (!shouldRetry) {
        throw error;
      }

      await wait(400 * attempt);
    }
  }

  throw lastError;
}
