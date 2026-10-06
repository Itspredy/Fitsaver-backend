CREATE TYPE "LinkSupportStatus" AS ENUM ('SUPPORTED', 'COMING_SOON', 'UNSUPPORTED', 'PRIVATE_OR_RESTRICTED', 'UNKNOWN');

CREATE TABLE "LinkIdentification" (
    "id" TEXT NOT NULL,
    "normalizedUrl" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "sourceId" TEXT,
    "status" "LinkSupportStatus" NOT NULL,
    "result" JSONB NOT NULL,
    "verifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LinkIdentification_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "LinkIdentification_normalizedUrl_key" ON "LinkIdentification"("normalizedUrl");
CREATE INDEX "LinkIdentification_platform_status_idx" ON "LinkIdentification"("platform", "status");
