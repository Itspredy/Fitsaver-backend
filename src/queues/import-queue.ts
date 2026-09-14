import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { config } from "../config.js";

export type ImportJobPayload = {
  importJobId: string;
};

let redisConnection: Redis | undefined;
let importQueue: Queue<ImportJobPayload> | undefined;

export function getRedisConnection() {
  redisConnection ??= new Redis(config.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true
  });
  return redisConnection;
}

export function getImportQueue() {
  importQueue ??= new Queue<ImportJobPayload>("import-video", {
    connection: getRedisConnection(),
    defaultJobOptions: {
      attempts: 3,
      backoff: {
        type: "exponential",
        delay: 5_000
      },
      removeOnComplete: {
        age: 60 * 60 * 24,
        count: 1000
      },
      removeOnFail: {
        age: 60 * 60 * 24 * 7,
        count: 5000
      }
    }
  });
  return importQueue;
}

export async function closeQueueConnections() {
  if (importQueue) {
    await importQueue.close();
    importQueue = undefined;
  }
  if (redisConnection) {
    await redisConnection.quit();
    redisConnection = undefined;
  }
}
