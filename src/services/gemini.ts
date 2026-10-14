import { readFile } from "node:fs/promises";
import { z } from "zod";
import { config } from "../config.js";
import { logger } from "../logger.js";
import { routineDraftSchema, type RoutineDraft } from "../schemas/routine.js";
import { AppError } from "../utils/errors.js";
import type { SampledFrame } from "./media.js";

const GEMINI_MAX_ATTEMPTS = 2;
const GEMINI_RETRY_DELAYS_MS = [750, 2_000];
const GEMINI_ERROR_BODY_LIMIT = 2_000;

const exerciseJsonSchema = {
  type: "object",
  properties: {
    name: { type: "string" },
    sets: { type: "integer", minimum: 1 },
    reps: { type: "string" },
    restSeconds: { type: "integer", minimum: 0 },
    equipment: { type: "array", items: { type: "string" } },
    muscleGroup: { type: "string" },
    notes: { type: "string" },
    slideIndex: { type: "integer", minimum: 1 },
    sourceTimestamp: { type: "string" },
    confidence: { type: "number", minimum: 0, maximum: 1 }
  },
  required: ["name", "equipment"]
};

const routineDraftJsonSchema = {
  type: "object",
  properties: {
    title: { type: "string" },
    estimatedDurationMinutes: { type: "integer", minimum: 1 },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    exercises: {
      type: "array",
      minItems: 1,
      items: exerciseJsonSchema
    }
  },
  required: ["title", "exercises"]
};

function extractJson(text: string) {
  const fenced = text.match(/```json\s*([\s\S]*?)```/i);
  if (fenced) {
    return fenced[1];
  }

  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) {
    return text.slice(start, end + 1);
  }

  return text;
}

type GeminiInput = {
  parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }>;
  responseJsonSchema: unknown;
};

const temporaryGeminiCodes = new Set([
  "GEMINI_OVERLOADED", "GEMINI_SERVICE_UNAVAILABLE", "GEMINI_TIMEOUT", "GEMINI_CONNECTION_FAILED"
]);

async function callGeminiJson(input: GeminiInput) {
  const models = [...new Set([config.GEMINI_MODEL, config.GEMINI_FALLBACK_MODEL])];
  const failures: string[] = [];
  for (const [index, model] of models.entries()) {
    try {
      return await callGeminiModel(input, model);
    } catch (error) {
      if (!(error instanceof AppError) || !temporaryGeminiCodes.has(error.code)) throw error;
      failures.push(`${model}: ${error.publicSummary ?? error.message}`);
      if (index === models.length - 1) {
        throw new AppError("Gemini models unavailable", 503, "GEMINI_MODELS_UNAVAILABLE",
          `Workout analysis could not finish. ${failures.join(" ")}`);
      }
      logger.warn({ model, fallbackModel: models[index + 1], reason: error.code }, "Switching Gemini model after temporary failures");
    }
  }
  throw new AppError("No Gemini model configured", 500, "GEMINI_FAILED");
}

async function callGeminiModel(input: GeminiInput, model: string) {
  const requestBody = JSON.stringify({
    contents: [{ role: "user", parts: input.parts }],
    generationConfig: {
      responseMimeType: "application/json",
      responseJsonSchema: input.responseJsonSchema
    }
  });

  let response: Response | undefined;
  for (let attempt = 1; attempt <= GEMINI_MAX_ATTEMPTS; attempt += 1) {
    try {
      response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: "POST",
          signal: AbortSignal.timeout(90_000),
          headers: {
            "content-type": "application/json",
            "x-goog-api-key": config.GEMINI_API_KEY ?? ""
          },
          body: requestBody
        }
      );
    } catch (error) {
      logger.warn({
        model,
        attempt,
        errorMessage: error instanceof Error ? error.message : "Unknown network error"
      }, "Gemini request could not be completed");

      if (attempt < GEMINI_MAX_ATTEMPTS) {
        await delay(GEMINI_RETRY_DELAYS_MS[attempt - 1] ?? 2_000);
        continue;
      }
      const timedOut = error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name);
      throw new AppError("Gemini connection failed", 502, timedOut ? "GEMINI_TIMEOUT" : "GEMINI_CONNECTION_FAILED",
        timedOut
          ? "Gemini did not respond within the analysis time limit after retries. Please try again shortly."
          : "The backend could not complete its connection to Gemini after retries. Video analysis could not finish. Please try again shortly.");
    }

    if (response.ok) break;

    const upstreamBody = (await response.text().catch(() => "")).slice(0, GEMINI_ERROR_BODY_LIMIT);
    logger.error({
      model,
      attempt,
      upstreamStatus: response.status,
      upstreamStatusText: response.statusText,
      upstreamBody
    }, "Gemini API rejected workout analysis");

    const failure = geminiResponseError(response.status, upstreamBody);
    const retryable = temporaryGeminiCodes.has(failure.code);
    if (retryable && attempt < GEMINI_MAX_ATTEMPTS) {
      await delay(GEMINI_RETRY_DELAYS_MS[attempt - 1] ?? 2_000);
      continue;
    }

    throw failure;
  }

  if (!response?.ok) {
    throw new AppError("Workout analysis is temporarily unavailable. Please try again.", 502, "GEMINI_FAILED");
  }

  const json = (await response.json().catch(() => {
    throw new AppError("Workout analysis did not return a usable routine.", 502, "GEMINI_EMPTY");
  })) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = json.candidates?.[0]?.content?.parts?.find((part) => part.text)?.text;

  if (!text) {
    throw new AppError("Workout analysis did not return a usable routine.", 502, "GEMINI_EMPTY");
  }

  try {
    return JSON.parse(extractJson(text)) as unknown;
  } catch {
    throw new AppError("Workout analysis did not return a usable routine.", 502, "GEMINI_EMPTY");
  }
}

function geminiResponseError(status: number, body: string) {
  // Classify provider evidence; never return its raw payload or identifiers to clients.
  if (/billing|payment|paid tier|credit balance/i.test(body)) {
    return new AppError("Gemini billing restriction", 503, "GEMINI_BILLING_REQUIRED",
      "Gemini reports a billing or payment restriction. The service owner needs to check Google AI billing before retrying.");
  }
  if (status === 408) {
    return new AppError("Gemini request timed out", 503, "GEMINI_TIMEOUT",
      "Gemini returned HTTP 408 after analysis request retries. Please try again shortly.");
  }
  if (status === 503 && /high demand|overload|capacity/i.test(body)) {
    return new AppError("Gemini is experiencing high demand", 503, "GEMINI_OVERLOADED",
      "Video analysis could not finish because Gemini is experiencing high demand (HTTP 503). All analysis request retries were exhausted. Please try again shortly.");
  }
  if (status >= 500) {
    return new AppError("Gemini service failure", 503, "GEMINI_SERVICE_UNAVAILABLE",
      `Video analysis could not finish because Gemini returned a service error (HTTP ${status}) after retries. Please try again shortly.`);
  }
  if (status === 404) {
    return new AppError("Gemini model unavailable", 502, "GEMINI_MODEL_UNAVAILABLE",
      "Gemini could not analyze this video because the configured model was not found or is unavailable to this API key. The service owner needs to check the model configuration.");
  }
  if (status === 400) {
    return new AppError("Workout analysis request was rejected.", 502, "GEMINI_REQUEST_REJECTED",
      "Gemini rejected the analysis request as invalid. The service owner needs to check the request format and analysis configuration; retrying this video alone may not help.");
  }
  if (status === 401 || status === 403) {
    return new AppError("Workout analysis credentials were rejected.", 502, "GEMINI_AUTH_FAILED",
      "Gemini rejected access to workout analysis. The service owner needs to check the API key, its permissions, and project access before retrying.");
  }
  if (status === 429) {
    return new AppError("Workout analysis quota was reached.", 503, "GEMINI_QUOTA_EXCEEDED",
      "Gemini's request or usage quota was exceeded. Analysis stopped without further requests. Try later; the service owner may need to check the project's quota. This response alone does not confirm a billing problem.");
  }
  return new AppError("Workout analysis is temporarily unavailable. Please try again.", 502, "GEMINI_FAILED");
}

function delay(milliseconds: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
}

export async function analyzeTextWithGemini(input: {
  title?: string;
  caption?: string;
  transcript?: string;
}): Promise<RoutineDraft | null> {
  if (!config.GEMINI_API_KEY) {
    throw new AppError("Workout analysis configuration is missing.", 500, "MISSING_GEMINI_API_KEY");
  }

  const textContext = [input.title, input.caption, input.transcript].filter(Boolean).join("\n\n").trim();
  if (!textContext) {
    return null;
  }

  const prompt = [
    "You are checking whether social workout video text contains a real gym workout routine.",
    "Use only the title, caption, and transcript below. Do not invent exercises, sets, reps, or rest.",
    "If there is enough workout content to build a routine, return hasWorkoutContent true and a draft.",
    "If the text is motivational, vague, unrelated, or does not identify exercises, return hasWorkoutContent false and draft null.",
    "Return only valid JSON matching this shape:",
    '{"hasWorkoutContent":true,"draft":{"title":"string","estimatedDurationMinutes":number,"confidence":0.0,"exercises":[{"name":"string","sets":3,"reps":"8-12","restSeconds":60,"equipment":["dumbbells"],"muscleGroup":"chest","notes":"string","sourceTimestamp":"00:04","confidence":0.8}]}}',
    `Title: ${input.title ?? ""}`,
    `Caption: ${input.caption ?? ""}`,
    `Transcript: ${input.transcript ?? ""}`
  ].join("\n\n");

  const parsed = z
    .object({
      hasWorkoutContent: z.boolean(),
      draft: routineDraftSchema.nullable().optional()
    })
    .safeParse(
      await callGeminiJson({
        parts: [{ text: prompt }],
        responseJsonSchema: {
          type: "object",
          properties: {
            hasWorkoutContent: { type: "boolean" },
            draft: {
              anyOf: [routineDraftJsonSchema, { type: "null" }]
            }
          },
          required: ["hasWorkoutContent", "draft"]
        }
      })
    );

  if (!parsed.success || !parsed.data.hasWorkoutContent) {
    return null;
  }

  if (!parsed.data.draft) {
    throw new AppError("Workout analysis did not return a usable routine.", 502, "GEMINI_EMPTY");
  }

  return parsed.data.draft;
}

export async function analyzeFramesWithGemini(input: {
  caption?: string;
  transcript?: string;
  frames: SampledFrame[];
}): Promise<RoutineDraft> {
  if (!config.GEMINI_API_KEY) {
    throw new AppError("GEMINI_API_KEY is not configured.", 500, "MISSING_GEMINI_API_KEY");
  }

  if (input.frames.length === 0) {
    throw new AppError("No frames were extracted from the video.", 422, "NO_VIDEO_FRAMES");
  }

  const imageParts = await frameParts(input.frames);

  const prompt = [
    "You are extracting a gym workout routine from time-labelled frames of a short social workout video.",
    "Use the caption and transcript when available, but do not invent sets, reps, or rest if not visible or spoken.",
    "Identify exercises in order. Read overlay text from frames if present.",
    "Return only valid JSON matching this shape:",
    '{"title":"string","estimatedDurationMinutes":number,"confidence":0.0,"exercises":[{"name":"string","sets":3,"reps":"8-12","restSeconds":60,"equipment":["dumbbells"],"muscleGroup":"chest","notes":"string","sourceTimestamp":"00:04","confidence":0.8}]}',
    `Caption: ${input.caption ?? ""}`,
    `Transcript: ${input.transcript ?? ""}`
  ].join("\n\n");

  const parsed = routineDraftSchema.safeParse(
    await callGeminiJson({
      parts: [{ text: prompt }, ...imageParts],
      responseJsonSchema: routineDraftJsonSchema
    })
  );
  if (!parsed.success) {
    throw new AppError("Workout analysis did not return a usable routine.", 502, "GEMINI_EMPTY");
  }
  return parsed.data;
}

export async function analyzeSlidesWithGemini(input: {
  title?: string;
  caption?: string;
  slides: Array<{ path: string; index: number }>;
}): Promise<RoutineDraft> {
  if (!config.GEMINI_API_KEY) throw new AppError("Workout analysis configuration is missing.", 500, "MISSING_GEMINI_API_KEY");
  const collected: RoutineDraft["exercises"] = [];
  let title = input.title?.trim() || "TikTok workout";
  for (let offset = 0; offset < input.slides.length; offset += 8) {
    const batch = input.slides.slice(offset, offset + 8);
    const parts: GeminiInput["parts"] = [{ text: [
      "Extract gym workout exercises from these TikTok slideshow images in their original order.",
      "Read visible text on every image. Use the caption as context. Do not invent exercises, sets, reps, rest, or equipment.",
      "Each exercise must include its one-based slideIndex from the label preceding the image.",
      "If this batch has no workout exercise, return hasWorkoutContent false and draft null.",
      `Caption: ${input.caption ?? ""}`
    ].join("\n") }];
    for (const slide of batch) {
      parts.push({ text: `Slide ${slide.index}:` });
      parts.push({ inlineData: { mimeType: "image/jpeg", data: (await readFile(slide.path)).toString("base64") } });
    }
    const parsed = z.object({ hasWorkoutContent: z.boolean(), draft: routineDraftSchema.nullable() }).safeParse(
      await callGeminiJson({ parts, responseJsonSchema: {
        type: "object", properties: {
          hasWorkoutContent: { type: "boolean" },
          draft: { anyOf: [routineDraftJsonSchema, { type: "null" }] }
        }, required: ["hasWorkoutContent", "draft"]
      } })
    );
    if (!parsed.success) throw new AppError("Workout analysis did not return a usable routine.", 502, "GEMINI_EMPTY");
    if (!parsed.data.hasWorkoutContent || !parsed.data.draft) continue;
    const validIndices = new Set(batch.map(slide => slide.index));
    for (const exercise of parsed.data.draft.exercises) {
      if (!exercise.slideIndex || !validIndices.has(exercise.slideIndex)) {
        throw new AppError("Workout analysis returned an invalid slide reference.", 502, "GEMINI_EMPTY");
      }
      collected.push({ ...exercise, markerSeconds: null });
    }
    if (title === "TikTok workout" && parsed.data.draft.title) title = parsed.data.draft.title;
  }
  if (!collected.length) throw new AppError("No workout exercises were found in these slides.", 422, "NO_WORKOUT_FOUND");
  return routineDraftSchema.parse({ title, exercises: collected });
}

async function frameParts(frames: SampledFrame[]) {
  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
  for (const [index, frame] of frames.entries()) {
    parts.push({ text: `Frame ${index} at ${frame.seconds} seconds:` });
    parts.push({ inlineData: { mimeType: "image/jpeg", data: (await readFile(frame.path)).toString("base64") } });
  }
  return parts;
}

const markerResponseSchema = z.object({
  markers: z.array(z.object({
    exerciseIndex: z.number().int().nonnegative(),
    frameIndex: z.number().int().nonnegative().nullable(),
    confidence: z.number().min(0).max(1)
  }))
});

export function normalizeMarkerSuggestions(
  response: unknown,
  frames: SampledFrame[],
  exerciseCount: number,
  durationSeconds: number | undefined
) {
  const { markers } = markerResponseSchema.parse(response);
  const result: Array<number | null> = Array.from({ length: exerciseCount }, () => null);
  for (const marker of markers) {
    if (marker.exerciseIndex >= exerciseCount || marker.frameIndex === null || marker.confidence < 0.7) continue;
    const frame = frames[marker.frameIndex];
    if (!frame) continue;
    const seconds = durationSeconds === undefined ? frame.seconds : Math.min(frame.seconds, durationSeconds);
    const previous = result[marker.exerciseIndex];
    result[marker.exerciseIndex] = previous === null ? seconds : Math.min(previous, seconds);
  }
  return result;
}

export async function suggestExerciseMarkers(input: {
  frames: SampledFrame[];
  exercises: Array<{ name: string }>;
  durationSeconds: number | undefined;
}) {
  if (!config.GEMINI_API_KEY) throw new AppError("GEMINI_API_KEY is not configured.", 500, "MISSING_GEMINI_API_KEY");
  if (input.frames.length === 0) return input.exercises.map(() => null);
  const parts = await frameParts(input.frames);
  const prompt = [
    "Find the first clearly identifiable appearance of each listed workout exercise in these time-labelled video frames.",
    "Return the zero-based frameIndex for each exercise. Use null if the exercise is not clearly visible or named in the frames. Do not guess or space markers evenly.",
    "Only use the supplied frames as evidence. One result per exerciseIndex, in the same order as the list.",
    `Exercises: ${JSON.stringify(input.exercises.map((exercise, exerciseIndex) => ({ exerciseIndex, name: exercise.name })))}`
  ].join("\n");
  const response = await callGeminiJson({
    parts: [{ text: prompt }, ...parts],
    responseJsonSchema: {
      type: "object",
      properties: {
        markers: {
          type: "array",
          items: {
            type: "object",
            properties: {
              exerciseIndex: { type: "integer", minimum: 0 },
              frameIndex: { anyOf: [{ type: "integer", minimum: 0 }, { type: "null" }] },
              confidence: { type: "number", minimum: 0, maximum: 1 }
            },
            required: ["exerciseIndex", "frameIndex", "confidence"]
          }
        }
      },
      required: ["markers"]
    }
  });
  return normalizeMarkerSuggestions(response, input.frames, input.exercises.length, input.durationSeconds);
}
