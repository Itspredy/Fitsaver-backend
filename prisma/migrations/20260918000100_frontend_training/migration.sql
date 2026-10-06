ALTER TABLE "ImportJob" ADD COLUMN "clientRequestId" TEXT;
CREATE UNIQUE INDEX "ImportJob_userId_clientRequestId_key" ON "ImportJob"("userId", "clientRequestId");
ALTER TABLE "WorkoutLog" ADD COLUMN "routineTitle" TEXT, ADD COLUMN "clientCompletionId" TEXT;
UPDATE "WorkoutLog" AS log SET "routineTitle" = routine."title" FROM "Routine" AS routine WHERE log."routineId" = routine."id";
ALTER TABLE "WorkoutLog" DROP CONSTRAINT "WorkoutLog_routineId_fkey";
ALTER TABLE "WorkoutLog" ALTER COLUMN "routineId" DROP NOT NULL;
ALTER TABLE "WorkoutLog" ADD CONSTRAINT "WorkoutLog_routineId_fkey" FOREIGN KEY ("routineId") REFERENCES "Routine"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE UNIQUE INDEX "WorkoutLog_userId_clientCompletionId_key" ON "WorkoutLog"("userId", "clientCompletionId");
