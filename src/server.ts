import { buildApp } from "./app.js";
import { config } from "./config.js";
import { prisma } from "./db/prisma.js";
import { logger } from "./logger.js";
import { closeQueueConnections } from "./queues/import-queue.js";

const app = await buildApp();

await app.listen({ host: "0.0.0.0", port: config.PORT });

logger.info({ port: config.PORT }, "API server started");

async function shutdown(signal: string) {
  logger.info({ signal }, "Shutting down API server");
  await app.close();
  await closeQueueConnections();
  await prisma.$disconnect();
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));
