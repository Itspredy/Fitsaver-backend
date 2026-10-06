import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { frameExtractionArgs } from "../services/media.js";

test("frame extraction samples every three seconds without scene selection or a frame cutoff", () => {
  const args = frameExtractionArgs("source.mp4", "frames", 3);
  assert.deepEqual(args, ["-y", "-i", "source.mp4", "-vf", "fps=1/3,scale=640:-1", join("frames", "frame-%03d.jpg")]);
  assert.equal(args.some((arg) => arg.includes("scene") || arg.includes("-frames")), false);
});
