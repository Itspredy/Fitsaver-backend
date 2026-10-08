import assert from "node:assert/strict";
import test from "node:test";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/workout_import";
process.env.REDIS_URL = "redis://localhost:6379";
process.env.RAPIDAPI_KEY = "test-rapidapi-key";
process.env.GEMINI_API_KEY = "test-gemini-key";
process.env.GEMINI_MODEL = "gemini-3.7-flash";
process.env.GEMINI_FALLBACK_MODEL = "gemini-3.5-flash-lite";

const { analyzeTextWithGemini } = await import("../services/gemini.js");

test("Gemini uses primary, switches after two temporary failures, and stops for permanent errors", async () => {
  const originalFetch = globalThis.fetch;
  const success = () => Response.json({ candidates: [{ content: { parts: [{ text: '{"hasWorkoutContent":false,"draft":null}' }] } }] });
  const input = { caption: "Workout video" };
  const calls: string[] = [];
  const bodies: string[] = [];
  let responses: Array<() => Response> = [];
  globalThis.fetch = (async (url, init) => {
    calls.push(String(url));
    bodies.push(String(init?.body));
    return responses.shift()!();
  }) as typeof fetch;
  const unavailable = () => Response.json({ error: { message: "high demand" } }, { status: 503 });
  try {
    responses = [success];
    assert.equal(await analyzeTextWithGemini(input), null);
    assert.match(calls[0]!, /gemini-3\.7-flash:/);
    assert.equal(calls.length, 1);
    calls.length = 0; bodies.length = 0;
    responses = [unavailable, unavailable, success];
    assert.equal(await analyzeTextWithGemini(input), null);
    assert.equal(calls.length, 3);
    assert.match(calls[2]!, /gemini-3\.5-flash-lite:/);
    assert.equal(new Set(bodies).size, 1);
    calls.length = 0;
    responses = [unavailable, unavailable, unavailable, unavailable];
    await assert.rejects(analyzeTextWithGemini(input), (error: any) => {
      assert.equal(error.code, "GEMINI_MODELS_UNAVAILABLE");
      assert.match(error.publicSummary, /gemini-3\.7-flash/);
      assert.match(error.publicSummary, /gemini-3\.5-flash-lite/);
      return true;
    });
    assert.equal(calls.length, 4);
    for (const status of [400, 401, 403, 429]) {
      calls.length = 0;
      responses = [() => Response.json({ error: { message: "rejected" } }, { status })];
      await assert.rejects(analyzeTextWithGemini(input));
      assert.equal(calls.length, 1);
    }
    calls.length = 0;
    responses = [() => Response.json({ error: { message: "billing required" } }, { status: 503 })];
    await assert.rejects(analyzeTextWithGemini(input), { code: "GEMINI_BILLING_REQUIRED" });
    assert.equal(calls.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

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
