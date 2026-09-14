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
