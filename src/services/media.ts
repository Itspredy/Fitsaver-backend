import { createWriteStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import sharp from "sharp";
import { config } from "../config.js";
import { AppError } from "../utils/errors.js";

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

export async function downloadVideoToFile(videoUrl: string, outputPath: string) {
  const response = await fetch(videoUrl, { signal: AbortSignal.timeout(60_000) });

  if (!response.ok || !response.body) {
    throw new AppError(`Video download failed with HTTP ${response.status}.`, 502, "VIDEO_DOWNLOAD_FAILED");
  }

  const contentLength = response.headers.get("content-length");
  if (contentLength && Number.parseInt(contentLength, 10) > config.MAX_VIDEO_BYTES) {
    throw new AppError("Video file is too large.", 413, "VIDEO_TOO_LARGE");
  }

  let downloadedBytes = 0;
  const sizeLimiter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      downloadedBytes += chunk.length;
      if (downloadedBytes > config.MAX_VIDEO_BYTES) {
        callback(new AppError("Video file is too large.", 413, "VIDEO_TOO_LARGE"));
        return;
      }
      callback(null, chunk);
    }
  });

  await pipeline(Readable.fromWeb(response.body), sizeLimiter, createWriteStream(outputPath));

  const file = await stat(outputPath);
  if (file.size > config.MAX_VIDEO_BYTES) {
    throw new AppError("Video file is too large.", 413, "VIDEO_TOO_LARGE");
  }
}

export async function getVideoDurationSeconds(videoPath: string) {
  const result = await runCommand("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "format=duration",
    "-of",
    "default=noprint_wrappers=1:nokey=1",
    videoPath
  ]);

  const duration = Number.parseFloat(result.stdout.trim());
  if (!Number.isFinite(duration)) {
    throw new AppError("Could not read video duration.", 422, "VIDEO_DURATION_UNKNOWN");
  }

  if (duration > config.MAX_VIDEO_SECONDS) {
    throw new AppError("Video is longer than the V1 limit.", 422, "VIDEO_TOO_LONG");
  }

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
  const scenePattern = join(frameDir, "scene-%03d.jpg");

  await runCommand("ffmpeg", [
    "-y",
    "-i",
    videoPath,
    "-vf",
    "select=gt(scene\\,0.30),scale=640:-1",
    "-fps_mode",
    "vfr",
    scenePattern
  ]).catch(async () => {
    await runCommand("ffmpeg", [
      "-y",
      "-i",
      videoPath,
      "-vf",
      "fps=1/3,scale=640:-1",
      join(frameDir, "frame-%03d.jpg")
    ]);
  });

  let files = (await readdir(frameDir))
    .filter((name) => name.endsWith(".jpg"))
    .sort()
    .slice(0, config.MAX_SELECTED_FRAMES)
    .map((name) => join(frameDir, name));

  if (files.length === 0) {
    await runCommand("ffmpeg", [
      "-y",
      "-i",
      videoPath,
      "-vf",
      "fps=1/3,scale=640:-1",
      join(frameDir, "frame-%03d.jpg")
    ]);

    files = (await readdir(frameDir))
      .filter((name) => name.endsWith(".jpg"))
      .sort()
      .slice(0, config.MAX_SELECTED_FRAMES)
      .map((name) => join(frameDir, name));
  }

  const compressed = await Promise.all(
    files.map(async (file, index) => {
      const output = join(frameDir, `selected-${String(index + 1).padStart(2, "0")}.jpg`);
      await sharp(file).resize({ width: 512, withoutEnlargement: true }).jpeg({ quality: 72 }).toFile(output);
      return output;
    })
  );

  return compressed;
}
