import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../db/prisma.js";
import { getImportQueue } from "../queues/import-queue.js";
import { installationHash, installationIdFromRequest, lockInstallation } from "../utils/identity.js";

const confirmationSchema = z.object({ confirmation: z.literal("DELETE_MY_DATA") }).strict();

export async function registerProfileRoutes(app: FastifyInstance) {
  app.delete("/profile/data", { config: { rateLimit: { max: 3, timeWindow: "1 minute" } } }, async (request, reply) => {
    confirmationSchema.parse(request.body);
    const deviceId = installationIdFromRequest(request);
    const deviceHash = installationHash(deviceId);
    const jobIds = await prisma.$transaction(async tx => {
      await lockInstallation(tx, deviceHash);
      if (await tx.deletedInstallation.findUnique({ where: { deviceHash } })) return [];
      const user = await tx.user.findUnique({ where: { deviceHash }, select: { id: true } });
      const jobs = user ? await tx.importJob.findMany({ where: { userId: user.id }, select: { id: true } }) : [];
      await tx.deletedInstallation.create({ data: { deviceHash } });
      if (user) await tx.user.delete({ where: { id: user.id } });
      return jobs.map(job => job.id);
    });

    // Queue payloads contain only import IDs. Deleted DB jobs cannot produce a routine,
    // even if an active worker cannot be removed from Redis immediately.
    if (jobIds.length) {
      void Promise.allSettled(jobIds.map(async id => {
        const job = await getImportQueue().getJob(id);
        if (job) await job.remove();
      })).then(results => {
        const failures = results.filter(result => result.status === "rejected").length;
        if (failures) request.log.warn({ count: failures }, "Some deleted import queue entries could not be removed yet");
      });
    }
    return reply.code(204).send();
  });
}

