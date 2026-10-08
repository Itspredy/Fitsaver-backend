export class AppError extends Error {
  constructor(
    message: string,
    public readonly statusCode = 500,
    public readonly code = "INTERNAL_ERROR",
    public readonly publicSummary?: string
  ) {
    super(message);
  }
}

export function toErrorMessage(error: unknown) {
  if (error instanceof Error) {
    return error.message;
  }

  return "Unknown error";
}

const friendlyFailureMessages: Record<string, string> = {
  DAILY_LIMIT_REACHED: "Daily import limit reached.",
  MONTHLY_LIMIT_REACHED: "Monthly import limit reached.",
  DOWNLOADER_NOT_READY: "We could not read this link yet. Please try again in a moment.",
  VIDEO_URL_MISSING: "We could not find a playable video for this link.",
  RAPIDAPI_FAILED: "The video downloader is temporarily unavailable. Please try again.",
  VIDEO_DOWNLOAD_FAILED: "We could not download the video. Please check the link and try again.",
  VIDEO_URL_EXPIRED: "We could not download the video. Please check the link and try again.",
  VIDEO_TOO_LARGE: "This video exceeds the safe processing size.",
  VIDEO_DURATION_UNKNOWN: "We couldn’t verify this video’s length. Please try again or choose another video.",
  VIDEO_METADATA_TIMEOUT: "Checking video length took too long. Please try again.",
  VIDEO_UNAVAILABLE: "Offline video is unavailable for this workout.",
  VIDEO_CHANGED: "The source video has changed since this workout was imported.",
  INVALID_MARKER_TIME: "Exercise marker must be within the source video.",
  NO_VIDEO_FRAMES: "We could not find workout frames in this video.",
  GROQ_FAILED: "Audio transcription is temporarily unavailable. Please try again.",
  GEMINI_FAILED: "Workout analysis is temporarily unavailable. Please try again.",
  GEMINI_EMPTY: "Workout analysis did not return a usable routine.",
  GEMINI_REQUEST_REJECTED: "Workout analysis request was rejected.",
  GEMINI_AUTH_FAILED: "Workout analysis credentials were rejected.",
  GEMINI_QUOTA_EXCEEDED: "Workout analysis quota or billing limit was reached.",
  MEDIA_COMMAND_FAILED: "We could not process this video.",
  MISSING_RAPIDAPI_KEY: "Downloader configuration is missing.",
  MISSING_GEMINI_API_KEY: "Workout analysis configuration is missing."
};

export function toAppFailure(error: unknown) {
  if (error instanceof AppError) {
    return {
      code: error.code,
      message: error.publicSummary ?? friendlyFailureMessages[error.code] ?? error.message
    };
  }

  return {
    code: "INTERNAL_ERROR",
    message: "Something went wrong while importing this workout."
  };
}
