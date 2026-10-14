CREATE TABLE "DeletedInstallation" (
    "deviceHash" TEXT NOT NULL,
    "deletedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DeletedInstallation_pkey" PRIMARY KEY ("deviceHash")
);

-- This URL-only cache has no read path. Stop retaining its existing entries.
DELETE FROM "LinkIdentification";

