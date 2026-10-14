import type { FastifyRequest } from "fastify";
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "../db/prisma.js";
import { AppError } from "./errors.js";

export function installationIdFromRequest(request: FastifyRequest) {
  const deviceId = request.headers["x-device-id"];
  if (typeof deviceId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(deviceId)) {
    throw new AppError("Reopen the app to restore your device identity.", 401, "DEVICE_REQUIRED");
  }
  return deviceId;
}

export function installationHash(deviceId: string) {
  return createHash("sha256").update(deviceId).digest("hex");
}

export async function lockInstallation(tx: Prisma.TransactionClient, deviceHash: string) {
  const lockKey = BigInt.asIntN(64, BigInt(`0x${deviceHash.slice(0, 16)}`));
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(${lockKey})::text`;
}

// Possession-based anonymous installation identity; never expose this header in DTOs or logs.
export async function resolveUser(request: FastifyRequest) {
  const deviceId = installationIdFromRequest(request);
  const deviceHash = installationHash(deviceId);
  return prisma.$transaction(async tx => {
    await lockInstallation(tx, deviceHash);
    if (await tx.deletedInstallation.findUnique({ where: { deviceHash } })) {
      throw new AppError("This installation's data was deleted. Reopen the app to start fresh.", 410, "INSTALLATION_DELETED");
    }
    return tx.user.upsert({ where: { deviceHash }, update: {}, create: { deviceHash } });
  });
}

