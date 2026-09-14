import assert from "node:assert/strict";
import test from "node:test";

test("GET /health returns service status without connecting to Redis or Postgres", async () => {
  process.env.NODE_ENV = "test";
  process.env.DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/workout_import";
  process.env.REDIS_URL = "redis://localhost:6379";

  const { buildApp } = await import("../app.js");
  const app = await buildApp();
  const response = await app.inject({ method: "GET", url: "/health" });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), {
    ok: true,
    service: "workout-import-backend"
  });

  await app.close();
});
