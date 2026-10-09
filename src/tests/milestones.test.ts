import assert from "node:assert/strict";
import test from "node:test";
import { normalizeMarkerSuggestions } from "../services/gemini.js";
import { assertMarkerWithinVideo, draftExercises, retainSuggestedMarkers } from "../utils/markers.js";

const frames = [0, 3, 6, 9].map((seconds, index) => ({ path: `frame-${index}.jpg`, seconds }));

test("milestone suggestions use supported frame times and leave uncertain positions unset", () => {
  const markers = normalizeMarkerSuggestions({ markers: [
    { exerciseIndex: 0, frameIndex: 2, confidence: 0.9 },
    { exerciseIndex: 0, frameIndex: 1, confidence: 0.8 },
    { exerciseIndex: 1, frameIndex: 3, confidence: 0.4 },
    { exerciseIndex: 2, frameIndex: 99, confidence: 0.9 },
    { exerciseIndex: 3, frameIndex: null, confidence: 0.9 }
  ] }, frames, 4, 10);
  assert.deepEqual(markers, [3, null, null, null]);
});

test("milestone suggestions never exceed the probed video duration", () => {
  const markers = normalizeMarkerSuggestions({ markers: [
    { exerciseIndex: 0, frameIndex: 3, confidence: 0.9 }
  ] }, frames, 1, 8);
  assert.deepEqual(markers, [8]);
});

test("draft markers survive unchanged exercise names and explicit clearing wins", () => {
  const previous = [{ name: "Leg Raises", markerSeconds: 6 }, { name: "Dead Bugs", markerSeconds: 12 }];
  const reordered = retainSuggestedMarkers([
    { name: "Dead Bugs" }, { name: "Leg Raises", markerSeconds: null }, { name: "New Exercise" }
  ], previous);
  assert.deepEqual(reordered.map(exercise => exercise.markerSeconds), [12, null, undefined]);
});

test("renaming an exercise preserves its marker when the exercise count is unchanged", () => {
  const renamed = retainSuggestedMarkers([{ name: "Hanging Leg Raises" }], [{ name: "Leg Raises", markerSeconds: 6 }]);
  assert.equal(renamed[0]?.markerSeconds, 6);
});

test("marker edits must remain inside a known video", () => {
  assert.doesNotThrow(() => assertMarkerWithinVideo(0, 90));
  assert.doesNotThrow(() => assertMarkerWithinVideo(null, null));
  assert.throws(() => assertMarkerWithinVideo(91, 90), { code: "INVALID_MARKER_TIME" });
  assert.doesNotThrow(() => assertMarkerWithinVideo(1, null));
  assert.throws(() => assertMarkerWithinVideo(-1, null), { code: "INVALID_MARKER_TIME" });
  assert.throws(() => assertMarkerWithinVideo(NaN, null), { code: "INVALID_MARKER_TIME" });
});

test("unknown duration retains supported frame timestamps", () => {
  assert.deepEqual(normalizeMarkerSuggestions({ markers: [
    { exerciseIndex: 0, frameIndex: 3, confidence: 0.9 }
  ] }, frames, 1, undefined), [9]);
});

test("stored draft JSON is parsed before marker matching", () => {
  assert.equal(draftExercises({ title: "Workout", exercises: [{ name: "Leg Raises", equipment: [], markerSeconds: 3 }] }).length, 1);
  assert.deepEqual(draftExercises({ exercises: [{ name: 5 }] }), []);
});
