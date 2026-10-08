import { config } from "../config.js";
import { AppError } from "../utils/errors.js";

export function parseDurationSeconds(value: unknown): number | undefined {
  const seconds = typeof value === "number" ? value
    : typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value.trim())
    : NaN;
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}

export function assertVideoDuration(seconds: number | undefined): asserts seconds is number {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) {
    throw new AppError("We couldn’t verify this video’s length. Please try again or choose another video.", 422, "VIDEO_DURATION_UNKNOWN");
  }
  if (seconds > config.MAX_VIDEO_SECONDS) {
    throw new AppError(`This video is over ${config.MAX_VIDEO_SECONDS} seconds. Support for longer videos is coming soon!`, 422, "VIDEO_TOO_LONG");
  }
}
