import type { FastifyRequest } from "fastify";
import { prisma } from "../db/prisma.js";
import { AppError } from "./errors.js";

// Possession-based anonymous installation identity; never expose this header in DTOs or logs.
export async function resolveUser(request: FastifyRequest) {
  const deviceId = request.headers["x-device-id"];
  if (typeof deviceId !== "string" || deviceId.length < 16 || deviceId.length > 200) {
    throw new AppError("Reopen the app to restore your device identity.", 401, "DEVICE_REQUIRED");
  }
  return prisma.user.upsert({ where: { deviceId }, update: {}, create: { deviceId } });
}
