import assert from "node:assert/strict";
import test from "node:test";
import { envSchema } from "../config.js";

test("import defaults match the 90-second, three-second, daily, and monthly policy", () => {
  const parsed = envSchema.parse({
    DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/workout_import",
    REDIS_URL: "redis://localhost:6379"
  });
  assert.equal(parsed.MAX_VIDEO_SECONDS, 90);
  assert.equal(parsed.MAX_MEDIA_TRANSFER_BYTES, 536_870_912);
  assert.equal(parsed.FRAME_SAMPLE_SECONDS, 3);
  assert.equal(parsed.DAILY_IMPORT_LIMIT, 10);
  assert.equal(parsed.MONTHLY_IMPORT_LIMIT, 100);
});
