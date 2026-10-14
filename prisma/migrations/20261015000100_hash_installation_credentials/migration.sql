BEGIN;

-- Preserve existing installation access while removing bearer credentials
-- from the User table. App-generated IDs are random UUID v4 values.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
ALTER TABLE "User" RENAME COLUMN "deviceId" TO "deviceHash";
ALTER INDEX "User_deviceId_key" RENAME TO "User_deviceHash_key";
UPDATE "User" SET "deviceHash" = encode(digest("deviceHash", 'sha256'), 'hex')
WHERE "deviceHash" IS NOT NULL;

COMMIT;
