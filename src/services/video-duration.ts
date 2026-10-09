import { config } from "../config.js";
import { AppError } from "../utils/errors.js";

export function parseDurationSeconds(value: unknown): number | undefined {
  const seconds = typeof value === "number" ? value
    : typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value.trim())
    : NaN;
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}

export function assertVideoDuration(seconds: number | undefined): void {
  const duration = parseDurationSeconds(seconds);
  if (duration !== undefined && duration > config.MAX_VIDEO_SECONDS) {
    throw new AppError(`This video is over ${config.MAX_VIDEO_SECONDS} seconds. Support for longer videos is coming soon!`, 422, "VIDEO_TOO_LONG");
  }
}
