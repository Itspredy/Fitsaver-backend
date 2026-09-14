import assert from "node:assert/strict";
import test from "node:test";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/workout_import";
process.env.REDIS_URL = "redis://localhost:6379";
process.env.RAPIDAPI_KEY = "test-rapidapi-key";
process.env.GEMINI_API_KEY = "test-gemini-key";

const { analyzeTextWithGemini } = await import("../services/gemini.js");

test("text-only Gemini returns null when caption and transcript have no workout content", async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as {
      contents: Array<{ parts: Array<{ text?: string; inlineData?: unknown }> }>;
    };
    const parts = body.contents[0]?.parts ?? [];

    assert.equal(parts.some((part) => part.inlineData), false);
    assert.match(parts[0]?.text ?? "", /return hasWorkoutContent false/i);

    return Response.json({
      candidates: [
        {
          content: {
            parts: [{ text: JSON.stringify({ hasWorkoutContent: false, draft: null }) }]
          }
        }
      ]
    });
  }) as typeof fetch;

  try {
    const result = await analyzeTextWithGemini({
      title: "Morning motivation",
      caption: "You got this",
      transcript: "keep going"
    });

    assert.equal(result, null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("text-only Gemini returns a draft when caption and transcript describe a workout", async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async () =>
    Response.json({
      candidates: [
        {
          content: {
            parts: [
              {
                text: JSON.stringify({
                  hasWorkoutContent: true,
                  draft: {
                    title: "Chest Day",
                    confidence: 0.82,
                    exercises: [
                      {
                        name: "Incline dumbbell press",
                        sets: 3,
                        reps: "8-12",
                        equipment: ["dumbbells"],
                        confidence: 0.9
                      }
                    ]
                  }
                })
              }
            ]
          }
        }
      ]
    })) as typeof fetch;

  try {
    const result = await analyzeTextWithGemini({
      title: "Chest Day",
      caption: "Incline dumbbell press",
      transcript: "three sets of eight to twelve"
    });

    assert.equal(result?.title, "Chest Day");
    assert.equal(result?.exercises[0]?.name, "Incline dumbbell press");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
