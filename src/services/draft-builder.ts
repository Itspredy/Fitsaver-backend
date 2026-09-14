import { routineDraftSchema, type RoutineDraft } from "../schemas/routine.js";

const exerciseLinePattern =
  /(?<name>[a-zA-Z][a-zA-Z\s\-]+?)\s*(?<sets>\d+)\s*(?:x|sets?\s*of)\s*(?<reps>\d+(?:-\d+)?)/gi;

export function tryBuildDraftFromText(text: string, fallbackTitle = "Imported Workout"): RoutineDraft | null {
  const normalized = text.trim();
  if (normalized.length < 12) {
    return null;
  }

  const exercises = Array.from(normalized.matchAll(exerciseLinePattern)).map((match) => ({
    name: match.groups?.name?.trim().replace(/\s+/g, " ") ?? "Exercise",
    sets: Number.parseInt(match.groups?.sets ?? "0", 10),
    reps: match.groups?.reps,
    equipment: [],
    confidence: 0.7
  }));

  if (exercises.length === 0) {
    return null;
  }

  return routineDraftSchema.parse({
    title: fallbackTitle,
    confidence: 0.7,
    exercises
  });
}
