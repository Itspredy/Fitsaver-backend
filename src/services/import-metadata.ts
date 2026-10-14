import { fetchSocialDownload } from "./rapidapi.js";
import { normalizeSocialDownload } from "./rapidapi-normalizer.js";
import { assertVideoDuration } from "./video-duration.js";
import { fetchApifySlideshow, normalizeApifySlideshow, slideshowPostId } from "./slideshow.js";
import { AppError } from "../utils/errors.js";

export async function getVerifiedImportMetadata(sourceUrl: string, stored?: unknown, kind?: string) {
  const wrapped = stored && typeof stored === "object" && "provider" in stored ? stored as { provider?: string; actor?: string; result?: unknown } : null;
  const metadata = wrapped?.provider === "apify" ? (wrapped.actor === "RcVgGhXSPD44RCkEb"
      ? normalizeApifySlideshow([wrapped.result]) : await fetchApifySlideshow(sourceUrl))
    : kind === "slideshow" ? await fetchApifySlideshow(sourceUrl)
    : stored ? normalizeSocialDownload(stored)
    : kind === "slideshow" || /\/photo\/\d+/.test(new URL(sourceUrl).pathname) ? await fetchApifySlideshow(sourceUrl)
    : await fetchSocialDownload(sourceUrl);
  if (metadata.mediaKind === "video") assertVideoDuration(metadata.durationSeconds);
  if (metadata.mediaKind === "slideshow") {
    const requestedId = new URL(sourceUrl).pathname.match(/\/photo\/(\d+)/)?.[1];
    if (requestedId && slideshowPostId(metadata.raw) !== requestedId) {
      throw new AppError("The source slideshow changed.", 409, "SLIDESHOW_CHANGED");
    }
  }
  return metadata;
}
