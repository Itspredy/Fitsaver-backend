import { fetchSocialDownload } from "./rapidapi.js";
import { normalizeSocialDownload } from "./rapidapi-normalizer.js";
import { assertVideoDuration } from "./video-duration.js";

export async function getVerifiedImportMetadata(sourceUrl: string, stored?: unknown) {
  const metadata = stored ? normalizeSocialDownload(stored) : await fetchSocialDownload(sourceUrl);
  assertVideoDuration(metadata.durationSeconds);
  return metadata;
}
