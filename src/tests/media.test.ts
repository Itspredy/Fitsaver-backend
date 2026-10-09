import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { frameExtractionArgs, getVideoDurationSeconds } from "../services/media.js";

test("frame extraction samples every three seconds without scene selection or a frame cutoff", () => {
  const args = frameExtractionArgs("source.mp4", "frames", 3);
  assert.deepEqual(args, ["-y", "-i", "source.mp4", "-vf", "fps=1/3,scale=640:-1", join("frames", "frame-%03d.jpg")]);
  assert.equal(args.some((arg) => arg.includes("scene") || arg.includes("-frames")), false);
});

test("duration probing allows unknown results and failures but rejects confirmed long files", async () => {
  for (const stdout of ["", "N/A", "NaN", "Infinity", "0", "-1"]) {
    assert.equal(await getVideoDurationSeconds("source.mp4", async () => ({ stdout, stderr: "" })), undefined);
  }
  assert.equal(await getVideoDurationSeconds("source.mp4", async () => { throw new Error("probe failed"); }), undefined);
  assert.equal(await getVideoDurationSeconds("source.mp4", async () => ({ stdout: "90", stderr: "" })), 90);
  await assert.rejects(getVideoDurationSeconds("source.mp4", async () => ({ stdout: "90.001", stderr: "" })), { code: "VIDEO_TOO_LONG" });
});
