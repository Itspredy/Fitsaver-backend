import assert from "node:assert/strict";
import test from "node:test";
import { tryBuildDraftFromText } from "../services/draft-builder.js";

test("builds a routine from caption-style set and rep lines", () => {
  const draft = tryBuildDraftFromText(
    "Incline dumbbell press 3 x 8-12\nCable fly 4 sets of 12",
    "Chest Day"
  );

  assert.ok(draft);
  assert.equal(draft.title, "Chest Day");
  assert.equal(draft.exercises.length, 2);
  assert.equal(draft.exercises[0]?.sets, 3);
  assert.equal(draft.exercises[0]?.reps, "8-12");
});

test("returns null when text has no structured exercise prescription", () => {
  assert.equal(tryBuildDraftFromText("Quick workout inspiration for today"), null);
});
