import assert from "node:assert/strict";
import test, { mock } from "node:test";
import Fastify from "fastify";
import { prisma } from "../db/prisma.js";
import { AppError } from "../utils/errors.js";
import { registerImportRoutes } from "../routes/imports.js";
import { getVerifiedImportMetadata } from "../services/import-metadata.js";
import { processImport } from "../services/import-processor.js";
import { assertVideoDuration, parseDurationSeconds } from "../services/video-duration.js";

const video = (duration: unknown) => ({ duration, title: "Workout", medias: [{ url: "https://cdn.example.com/video.mp4", type: "video" }] });
const restores: Array<() => void> = [];
// Prisma delegates are proxies without method descriptors, so replace by assignment.
function stub<T extends object, K extends keyof T>(target: T, key: K, implementation: unknown) {
  const original = target[key];
  target[key] = implementation as T[K];
  restores.push(() => { target[key] = original; });
}
function restore() { while (restores.length) restores.pop()!(); mock.restoreAll(); }
const request = (sourceUrl = "https://www.instagram.com/reel/example/") => ({
  method: "POST" as const, url: "/imports", headers: { "x-device-id": "bd67bb7b-b7ec-428d-b93b-447c6fc585da" },
  payload: { sourceUrl, clientRequestId: "bd67bb7b-b7ec-428d-b93b-447c6fc585da" }
});

test("duration accepts seconds through 90 and allows unknown metadata", () => {
  for (const value of [0.5, 30, 90, "90", "24.5"]) assertVideoDuration(parseDurationSeconds(value));
  for (const value of [undefined, null, 0, -1, NaN, Infinity, "", "90s", "01:30", "9e1", {}, true]) {
    assert.equal(parseDurationSeconds(value), undefined);
    assert.doesNotThrow(() => assertVideoDuration(parseDurationSeconds(value)));
  }
  assert.throws(() => assertVideoDuration(90.001), { code: "VIDEO_TOO_LONG", statusCode: 422 });
});

test("import preflight rejects long videos and queues unknown durations without downloading", async () => {
  const app = Fastify();
  let metadataCalls = 0;
  let enqueueCalls = 0;
  let transactions = 0;
  let duration: number | undefined = 91;
  let existing: { id: string; status: string } | null = null;
  let quotaFull = false;
  const raw = video(90);
  const userMock = mock.fn(async () => ({ id: "user" }));
  stub(prisma.user, "upsert", userMock);
  stub(prisma.importJob, "findUnique", async () => existing);
  stub(prisma.usageLimit, "findMany", async () => quotaFull ? [{ dateKey: new Date().toISOString().slice(0, 10), importsCount: 10 }] : []);
  stub(prisma, "$transaction", async (callback: (tx: unknown) => Promise<unknown>) => {
    return callback({
      $queryRaw: async () => [],
      deletedInstallation: { findUnique: async () => null },
      user: { upsert: userMock },
      usageLimit: { upsert: async () => ({ id: "usage", importsCount: 0 }), update: async () => ({}) },
      importJob: { create: async ({ data }: { data: Record<string, unknown> }) => {
        transactions++;
        assert.equal(data.videoDurationSeconds, duration ?? null);
        assert.deepEqual(data.rawDownloader, raw);
        return { id: "accepted", status: "QUEUED" };
      } }
    });
  });
  mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected download or AI request"); });
  app.setErrorHandler((error, _request, reply) => {
    const failure = error as AppError;
    return reply.code(failure.statusCode ?? 500).send({ code: failure.code, message: failure.message });
  });
  await registerImportRoutes(app, {
    fetchMetadata: async () => { metadataCalls++; return { mediaKind: "video", durationSeconds: duration, videoUrl: "https://cdn.example.com/video.mp4", raw }; },
    enqueue: async () => { enqueueCalls++; }
  });
  try {
    for (const url of ["https://www.youtube.com/watch?v=example", "https://youtu.be/example", "https://m.youtube.com/shorts/example"]) {
      const response = await app.inject(request(url));
      assert.equal(response.statusCode, 422);
      assert.equal(response.json().code, "PLATFORM_COMING_SOON");
      assert.equal(response.json().message, "YouTube is coming soon.");
    }
    assert.equal(userMock.mock.callCount(), 0);
    assert.equal(metadataCalls, 0);
    let response = await app.inject(request());
    assert.equal(response.statusCode, 422);
    assert.equal(response.json().code, "VIDEO_TOO_LONG");
    assert.equal(transactions, 0);
    assert.equal(enqueueCalls, 0);
    duration = undefined;
    response = await app.inject(request());
    assert.equal(response.statusCode, 202);
    assert.equal(transactions, 1);
    assert.equal(enqueueCalls, 1);
    quotaFull = true;
    const beforeQuota = metadataCalls;
    response = await app.inject(request());
    assert.equal(response.statusCode, 429);
    assert.equal(metadataCalls, beforeQuota);
    quotaFull = false;
    duration = 90;
    response = await app.inject(request());
    assert.equal(response.statusCode, 202);
    assert.equal(transactions, 2);
    assert.equal(enqueueCalls, 2);
    existing = { id: "accepted", status: "QUEUED" };
    const beforeDuplicate = metadataCalls;
    response = await app.inject(request());
    assert.equal(response.statusCode, 202);
    assert.equal(metadataCalls, beforeDuplicate);
    assert.equal(enqueueCalls, 2);
  } finally { await app.close(); restore(); }
});

test("worker reuses unknown metadata and rejects old long jobs before media work", async () => {
  let calls = 0;
  mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    if (String(url).startsWith("https://cdn.example.com/")) return new Response(null, { status: 500 });
    calls++;
    assert.match(String(url), /social\/autolink/);
    return Response.json(video(91));
  });
  let stored: unknown = video(90);
  stub(prisma.importJob, "update", async () => ({}));
  stub(prisma.importJob, "findUniqueOrThrow", async () => ({ sourceUrl: "https://www.tiktok.com/@coach/video/123", rawDownloader: stored }));
  try {
    const metadata = await getVerifiedImportMetadata("https://example.com", stored);
    assert.equal(metadata.durationSeconds, 90);
    assert.equal(calls, 0);
    stored = video(91);
    await assert.rejects(processImport("stored-long"), { code: "VIDEO_TOO_LONG" });
    stored = video(undefined);
    assert.equal((await getVerifiedImportMetadata("https://example.com", stored)).durationSeconds, undefined);
    await assert.rejects(processImport("stored-unknown"), { code: "VIDEO_DOWNLOAD_FAILED" });
    assert.equal(calls, 0);
    stored = null;
    await assert.rejects(processImport("legacy"), { code: "VIDEO_TOO_LONG" });
    assert.equal(calls, 1);
  } finally { restore(); }
});

test("expired media refresh with unknown duration continues to another download", async () => {
  let downloads = 0;
  mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    if (String(url).startsWith("https://cdn.example.com/")) {
      downloads++;
      return new Response(null, { status: downloads === 1 ? 403 : 500 });
    }
    return Response.json(video(undefined));
  });
  const durations: unknown[] = [];
  stub(prisma.importJob, "update", async ({ data }: { data: Record<string, unknown> }) => {
    if ("videoDurationSeconds" in data) durations.push(data.videoDurationSeconds);
    return {};
  });
  stub(prisma.importJob, "findUniqueOrThrow", async () => ({
    sourceUrl: "https://www.instagram.com/reel/example/", rawDownloader: video(90)
  }));
  try {
    await assert.rejects(processImport("expired-unknown-duration"), { code: "VIDEO_DOWNLOAD_FAILED" });
    assert.equal(downloads, 2);
    assert.deepEqual(durations, [90, 90]);
  } finally { restore(); }
});

test("expired media refresh rechecks duration before another download or AI request", async () => {
  const urls: string[] = [];
  mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    urls.push(String(url));
    if (String(url).startsWith("https://cdn.example.com/")) return new Response(null, { status: 403 });
    assert.match(String(url), /social\/autolink/);
    return Response.json(video(120));
  });
  stub(prisma.importJob, "update", async () => ({}));
  stub(prisma.importJob, "findUniqueOrThrow", async () => ({ sourceUrl: "https://www.instagram.com/reel/example/", rawDownloader: video(90) }));
  try {
    await assert.rejects(processImport("expired-media-preflight-test"), { code: "VIDEO_TOO_LONG" });
    assert.equal(urls.length, 2);
    assert.equal(urls[0], "https://cdn.example.com/video.mp4");
  } finally { restore(); }
});
