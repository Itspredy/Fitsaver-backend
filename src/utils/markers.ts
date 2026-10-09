import { routineDraftSchema } from "../schemas/routine.js";
import { AppError } from "./errors.js";

export function assertMarkerWithinVideo(markerSeconds: number | null | undefined, durationSeconds: number | null) {
  if (markerSeconds == null) return;
  if (!Number.isFinite(markerSeconds) || markerSeconds < 0
    || (durationSeconds !== null && markerSeconds > durationSeconds)) {
    throw new AppError("Exercise marker must be within the source video.", 422, "INVALID_MARKER_TIME");
  }
}

export function retainSuggestedMarkers<T extends { name: string; markerSeconds?: number | null }>(
  exercises: T[],
  previous: Array<{ name: string; markerSeconds?: number | null }>
): Array<T & { markerSeconds?: number | null }> {
  const used = new Set<number>();
  const result = exercises.map(exercise => {
    const match = previous.findIndex((candidate, index) =>
      !used.has(index) && candidate.name.trim().toLowerCase() === exercise.name.trim().toLowerCase()
    );
    if (match >= 0) used.add(match);
    if (exercise.markerSeconds !== undefined || match < 0) return exercise;
    return { ...exercise, markerSeconds: previous[match]?.markerSeconds ?? null };
  });
  if (exercises.length !== previous.length) return result;
  return result.map((exercise, index) => {
    if (exercise.markerSeconds !== undefined) return exercise;
    const fallback = !used.has(index) ? index : previous.findIndex((_, candidateIndex) => !used.has(candidateIndex));
    if (fallback < 0) return exercise;
    used.add(fallback);
    return { ...exercise, markerSeconds: previous[fallback]?.markerSeconds ?? null };
  });
}

export function draftExercises(raw: unknown) {
  const parsed = routineDraftSchema.safeParse(raw);
  return parsed.success ? parsed.data.exercises : [];
}
