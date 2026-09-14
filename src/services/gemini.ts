import { readFile } from "node:fs/promises";
import { z } from "zod";
import { config } from "../config.js";
import { routineDraftSchema, type RoutineDraft } from "../schemas/routine.js";
import { AppError } from "../utils/errors.js";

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

async function callGeminiJson(input: {
  parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }>;
  responseJsonSchema: unknown;
}) {
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${config.GEMINI_MODEL}:generateContent?key=${config.GEMINI_API_KEY}`,
    {
      method: "POST",
      signal: AbortSignal.timeout(90_000),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: input.parts
          }
        ],
        generationConfig: {
          responseMimeType: "application/json",
          responseJsonSchema: input.responseJsonSchema
        }
      })
    }
  );

  if (!response.ok) {
    throw new AppError("Workout analysis is temporarily unavailable. Please try again.", 502, "GEMINI_FAILED");
  }

  const json = (await response.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = json.candidates?.[0]?.content?.parts?.find((part) => part.text)?.text;

  if (!text) {
    throw new AppError("Workout analysis did not return a usable routine.", 502, "GEMINI_EMPTY");
  }

  return JSON.parse(extractJson(text)) as unknown;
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
    .parse(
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

  if (!parsed.hasWorkoutContent) {
    return null;
  }

  if (!parsed.draft) {
    throw new AppError("Workout analysis did not return a usable routine.", 502, "GEMINI_EMPTY");
  }

  return parsed.draft;
}

export async function analyzeFramesWithGemini(input: {
  caption?: string;
  transcript?: string;
  framePaths: string[];
}): Promise<RoutineDraft> {
  if (!config.GEMINI_API_KEY) {
    throw new AppError("GEMINI_API_KEY is not configured.", 500, "MISSING_GEMINI_API_KEY");
  }

  if (input.framePaths.length === 0) {
    throw new AppError("No frames were extracted from the video.", 422, "NO_VIDEO_FRAMES");
  }

  const imageParts = await Promise.all(
    input.framePaths.map(async (framePath) => ({
      inlineData: {
        mimeType: "image/jpeg",
        data: (await readFile(framePath)).toString("base64")
      }
    }))
  );

  const prompt = [
    "You are extracting a gym workout routine from selected frames of a short social workout video.",
    "Use the caption and transcript when available, but do not invent sets, reps, or rest if not visible or spoken.",
    "Identify exercises in order. Read overlay text from frames if present.",
    "Return only valid JSON matching this shape:",
    '{"title":"string","estimatedDurationMinutes":number,"confidence":0.0,"exercises":[{"name":"string","sets":3,"reps":"8-12","restSeconds":60,"equipment":["dumbbells"],"muscleGroup":"chest","notes":"string","sourceTimestamp":"00:04","confidence":0.8}]}',
    `Caption: ${input.caption ?? ""}`,
    `Transcript: ${input.transcript ?? ""}`
  ].join("\n\n");

  return routineDraftSchema.parse(
    await callGeminiJson({
      parts: [{ text: prompt }, ...imageParts],
      responseJsonSchema: routineDraftJsonSchema
    })
  );
}
