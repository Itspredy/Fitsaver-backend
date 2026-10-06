import type { Prisma } from "@prisma/client";
export const routineInclude = {
  exercises: { orderBy: { sortOrder: "asc" as const } },
  importJob: { select: { sourcePlatform: true, sourceThumbUrl: true, sourceAuthor: true } }
} satisfies Prisma.RoutineInclude;
type LoadedRoutine = Prisma.RoutineGetPayload<{ include: typeof routineInclude }>;
export function routineDto(routine: LoadedRoutine) {
  const { importJob, userId: _userId, ...data } = routine;
  return { ...data, source: {
    platform: importJob?.sourcePlatform ?? null,
    thumbnailUrl: importJob?.sourceThumbUrl ?? null,
    author: importJob?.sourceAuthor ?? null
  } };
}
