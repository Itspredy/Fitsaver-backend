import assert from "node:assert/strict";
import test from "node:test";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/workout_import";
process.env.REDIS_URL = "redis://localhost:6379";
process.env.RAPIDAPI_KEY = "test-rapidapi-key";

const { fetchSocialDownload } = await import("../services/rapidapi.js");

test("retries RapidAPI when the provider returns Not found data", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;

  globalThis.fetch = (async () => {
    calls += 1;

    if (calls === 1) {
      return Response.json({ message: "Not found data" });
    }

    return Response.json({
      source: "instagram",
      title: "Workout",
      medias: [{ url: "https://cdn.example.com/video.mp4", type: "video", extension: "mp4", quality: "720p" }]
    });
  }) as typeof fetch;

  try {
    const result = await fetchSocialDownload("https://www.instagram.com/reel/example");

    assert.equal(calls, 2);
    assert.equal(result.videoUrl, "https://cdn.example.com/video.mp4");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("metadata deadline aborts a hanging provider and does not retry", async () => {
  const originalFetch = globalThis.fetch;
  let signal: AbortSignal | undefined;
  let calls = 0;
  globalThis.fetch = (async (_url, options) => {
    calls++;
    signal = options?.signal as AbortSignal;
    return new Promise<Response>(() => {});
  }) as typeof fetch;
  try {
    await assert.rejects(fetchSocialDownload("https://www.instagram.com/reel/example", 20), { code: "VIDEO_METADATA_TIMEOUT", statusCode: 504 });
    assert.equal(signal?.aborted, true);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test("metadata deadline includes retry backoff", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return Response.json({ message: "Not found data" }); }) as typeof fetch;
  try {
    await assert.rejects(fetchSocialDownload("https://www.instagram.com/reel/example", 20), { code: "VIDEO_METADATA_TIMEOUT" });
    assert.equal(calls, 1);
  } finally { globalThis.fetch = originalFetch; }
});
