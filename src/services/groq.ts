import { readFile } from "node:fs/promises";
import { config } from "../config.js";
import { AppError } from "../utils/errors.js";

export async function transcribeAudio(audioPath: string) {
  if (!config.GROQ_API_KEY) {
    return "";
  }

  const audio = await readFile(audioPath);
  const form = new FormData();
  form.append("model", config.GROQ_TRANSCRIPTION_MODEL);
  form.append("file", new Blob([audio], { type: "audio/mpeg" }), "audio.mp3");

  const response = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    signal: AbortSignal.timeout(60_000),
    headers: {
      authorization: `Bearer ${config.GROQ_API_KEY}`
    },
    body: form
  });

  if (!response.ok) {
    throw new AppError(`Groq transcription failed with HTTP ${response.status}.`, 502, "GROQ_FAILED");
  }

  const json = (await response.json()) as { text?: string };
  return json.text?.trim() ?? "";
}
