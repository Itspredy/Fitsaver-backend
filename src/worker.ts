import { Worker, UnrecoverableError } from "bullmq";
import { Prisma } from "@prisma/client";
import * as Sentry from "@sentry/node";
import { config } from "./config.js";
import { prisma } from "./db/prisma.js";
import { logger } from "./logger.js";
import { closeQueueConnections, getRedisConnection, type ImportJobPayload } from "./queues/import-queue.js";
import { processImport } from "./services/import-processor.js";
import { AppError, toErrorMessage } from "./utils/errors.js";

if (config.SENTRY_DSN) {
  Sentry.init({ dsn: config.SENTRY_DSN, environment: config.NODE_ENV });
}

const worker = new Worker<ImportJobPayload>(
  "import-video",
  async (job) => {
    logger.info({ jobId: job.id, importJobId: job.data.importJobId }, "Processing import job");
    try {
      await processImport(job.data.importJobId);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025"
        && !await prisma.importJob.findUnique({ where: { id: job.data.importJobId }, select: { id: true } })) {
        return; // The owner deleted this import while the worker was processing it.
      }
      if (error instanceof AppError && ["VIDEO_TOO_LONG", "VIDEO_DURATION_UNKNOWN"].includes(error.code)) {
        throw new UnrecoverableError(error.message);
      }
      throw error;
    }
  },
  {
    connection: getRedisConnection(),
    concurrency: 2
  }
);

worker.on("completed", (job) => {
  logger.info({ jobId: job.id, importJobId: job.data.importJobId }, "Import job completed");
});

worker.on("failed", (job, error) => {
  logger.error({ jobId: job?.id, err: error, errorMessage: toErrorMessage(error) }, "Import job failed");
  if (config.SENTRY_DSN) {
    Sentry.captureException(error);
  }
});

logger.info("Worker started");

async function shutdown(signal: string) {
  logger.info({ signal }, "Shutting down worker");
  await worker.close();
  await closeQueueConnections();
  await prisma.$disconnect();
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

