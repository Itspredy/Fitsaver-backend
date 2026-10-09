import { createWriteStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import sharp from "sharp";
import { config } from "../config.js";
import { AppError } from "../utils/errors.js";
import { assertVideoDuration, parseDurationSeconds } from "./video-duration.js";

export type SampledFrame = { path: string; seconds: number };

type CommandResult = {
  stdout: string;
  stderr: string;
};

async function runCommand(command: string, args: string[]) {
  return new Promise<CommandResult>((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true });
    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new AppError(`${command} failed with code ${code}: ${stderr}`, 500, "MEDIA_COMMAND_FAILED"));
      }
    });
  });
}

export async function downloadVideoToFile(videoUrl: string, outputPath: string, signal?: AbortSignal) {
  const transferSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000);
  let response: Response;
  try {
    response = await fetch(videoUrl, { signal: transferSignal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new AppError("Video download failed. Please try again.", 502, "VIDEO_DOWNLOAD_FAILED");
  }

  if (!response.ok || !response.body) {
    const code = [401, 403, 404, 410].includes(response.status) ? "VIDEO_URL_EXPIRED" : "VIDEO_DOWNLOAD_FAILED";
    throw new AppError(`Video download failed with HTTP ${response.status}.`, 502, code);
  }

  const contentLength = response.headers.get("content-length");
  if (contentLength && Number.parseInt(contentLength, 10) > config.MAX_MEDIA_TRANSFER_BYTES) {
    throw new AppError("Video file is too large.", 413, "VIDEO_TOO_LARGE");
  }

  let downloadedBytes = 0;
  const sizeLimiter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      downloadedBytes += chunk.length;
      if (downloadedBytes > config.MAX_MEDIA_TRANSFER_BYTES) {
        callback(new AppError("Video file is too large.", 413, "VIDEO_TOO_LARGE"));
        return;
      }
      callback(null, chunk);
    }
  });

  try {
    await pipeline(Readable.fromWeb(response.body), sizeLimiter, createWriteStream(outputPath), { signal: transferSignal });
  } catch (error) {
    if (error instanceof AppError || signal?.aborted) throw error;
    throw new AppError("Video download failed. Please try again.", 502, "VIDEO_DOWNLOAD_FAILED");
  }

  const file = await stat(outputPath);
  if (file.size > config.MAX_MEDIA_TRANSFER_BYTES) {
    throw new AppError("Video file is too large.", 413, "VIDEO_TOO_LARGE");
  }
  const providedType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  return { bytes: file.size, contentType: providedType?.startsWith("video/") ? providedType : "video/mp4" };
}

export async function getVideoDurationSeconds(videoPath: string, probe = runCommand): Promise<number | undefined> {
  let result: CommandResult;
  try {
    result = await probe("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "format=duration",
    "-of",
    "default=noprint_wrappers=1:nokey=1",
    videoPath
    ]);
  } catch {
    return undefined;
  }

  const duration = parseDurationSeconds(result.stdout.trim());
  assertVideoDuration(duration);

  return duration;
}

export async function extractAudioIfPresent(videoPath: string, outputPath: string) {
  try {
    await runCommand("ffmpeg", [
      "-y",
      "-i",
      videoPath,
      "-vn",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-f",
      "mp3",
      outputPath
    ]);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/does not contain any stream|matches no streams|stream specifier.*matches no streams/i.test(message)) {
      return false;
    }
    throw error;
  }
}

export async function extractSelectedFrames(videoPath: string, frameDir: string) {
  await runCommand("ffmpeg", frameExtractionArgs(videoPath, frameDir, config.FRAME_SAMPLE_SECONDS));

  const files = (await readdir(frameDir))
    .filter((name) => /^frame-\d+\.jpg$/.test(name))
    .sort()
    .map((name) => join(frameDir, name));

  const compressed: SampledFrame[] = await Promise.all(
    files.map(async (file, index) => {
      const output = join(frameDir, `selected-${String(index + 1).padStart(2, "0")}.jpg`);
      await sharp(file).resize({ width: 512, withoutEnlargement: true }).jpeg({ quality: 72 }).toFile(output);
      return { path: output, seconds: index * config.FRAME_SAMPLE_SECONDS };
    })
  );

  return compressed;
}

export function frameExtractionArgs(videoPath: string, frameDir: string, sampleSeconds: number) {
  return [
    "-y",
    "-i",
    videoPath,
    "-vf",
    `fps=1/${sampleSeconds},scale=640:-1`,
    join(frameDir, "frame-%03d.jpg")
  ];
}
