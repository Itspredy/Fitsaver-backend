CREATE TABLE "DeletedInstallation" (
    "deviceHash" TEXT NOT NULL,
    "deletedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DeletedInstallation_pkey" PRIMARY KEY ("deviceHash")
);

-- Existing random installation credentials remain valid, but their raw values
-- are no longer retained in the User table after this migration.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
ALTER TABLE "User" RENAME COLUMN "deviceId" TO "deviceHash";
ALTER INDEX "User_deviceId_key" RENAME TO "User_deviceHash_key";
UPDATE "User" SET "deviceHash" = encode(digest("deviceHash", 'sha256'), 'hex')
WHERE "deviceHash" IS NOT NULL;

-- This URL-only cache has no read path. Stop retaining its existing entries.
DELETE FROM "LinkIdentification";

