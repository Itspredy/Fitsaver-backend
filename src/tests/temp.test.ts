import assert from "node:assert/strict";
import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { cleanupTempDir, createJobTempDir } from "../utils/temp.js";

test("removes every temporary artifact for a completed job", async () => {
  const dir = await createJobTempDir(`test-${crypto.randomUUID()}`);
  const file = join(dir, "source.mp4");
  await writeFile(file, "fixture");

  await cleanupTempDir(dir);
  await assert.rejects(access(dir));
});
