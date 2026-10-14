import { z } from "zod";

export const exerciseSchema = z.object({
  name: z.string().min(1),
  sets: z.number().int().positive().optional(),
  reps: z.string().optional(),
  restSeconds: z.number().int().nonnegative().optional(),
  equipment: z.array(z.string()).default([]),
  muscleGroup: z.string().optional(),
  notes: z.string().optional(),
  sourceTimestamp: z.string().optional(),
  markerSeconds: z.number().finite().nonnegative().nullable().optional(),
  slideIndex: z.number().int().positive().nullable().optional(),
  confidence: z.number().min(0).max(1).optional()
});

export const routineDraftSchema = z.object({
  title: z.string().min(1),
  estimatedDurationMinutes: z.number().int().positive().optional(),
  confidence: z.number().min(0).max(1).optional(),
  exercises: z.array(exerciseSchema).min(1)
});

export const acceptRoutineSchema = routineDraftSchema.extend({
  sourceUrl: z.string().url().optional()
});

export type RoutineDraft = z.infer<typeof routineDraftSchema>;
export type AcceptRoutineInput = z.infer<typeof acceptRoutineSchema>;
