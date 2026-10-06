import type { Prisma } from "@prisma/client";
import { AppError } from "../utils/errors.js";

type UsageClient = Pick<Prisma.TransactionClient, "usageLimit">;

export function importUsageKeys(now: Date) {
  const daily = now.toISOString().slice(0, 10);
  return { daily, monthly: daily.slice(0, 7) };
}

export async function reserveImportUsage(
  tx: UsageClient,
  userId: string,
  keys: ReturnType<typeof importUsageKeys>,
  limits: { daily: number; monthly: number }
) {
  const dailyUsage = await tx.usageLimit.upsert({
    where: { userId_dateKey: { userId, dateKey: keys.daily } },
    update: {},
    create: { userId, dateKey: keys.daily }
  });
  if (dailyUsage.importsCount >= limits.daily) {
    throw new AppError("Daily import limit reached. Try again tomorrow.", 429, "DAILY_LIMIT_REACHED");
  }

  const monthlyUsage = await tx.usageLimit.upsert({
    where: { userId_dateKey: { userId, dateKey: keys.monthly } },
    update: {},
    create: { userId, dateKey: keys.monthly }
  });
  if (monthlyUsage.importsCount >= limits.monthly) {
    throw new AppError("Monthly import limit reached. Try again next month.", 429, "MONTHLY_LIMIT_REACHED");
  }

  await tx.usageLimit.update({ where: { id: dailyUsage.id }, data: { importsCount: { increment: 1 } } });
  await tx.usageLimit.update({ where: { id: monthlyUsage.id }, data: { importsCount: { increment: 1 } } });
}

export async function releaseImportUsage(tx: UsageClient, userId: string, keys: ReturnType<typeof importUsageKeys>) {
  await tx.usageLimit.update({
    where: { userId_dateKey: { userId, dateKey: keys.daily } },
    data: { importsCount: { decrement: 1 } }
  });
  await tx.usageLimit.update({
    where: { userId_dateKey: { userId, dateKey: keys.monthly } },
    data: { importsCount: { decrement: 1 } }
  });
}
