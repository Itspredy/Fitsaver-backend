import assert from "node:assert/strict";
import test from "node:test";
import { importUsageKeys, releaseImportUsage, reserveImportUsage } from "../services/import-usage.js";

type UsageClient = Parameters<typeof reserveImportUsage>[0];

function createUsageClient() {
  const counts = new Map<string, number>();
  const usageLimit = {
    async upsert(args: { where: { userId_dateKey: { userId: string; dateKey: string } } }) {
      const { userId, dateKey } = args.where.userId_dateKey;
      const id = `${userId}:${dateKey}`;
      if (!counts.has(id)) counts.set(id, 0);
      return { id, importsCount: counts.get(id)! };
    },
    async update(args: {
      where: { id?: string; userId_dateKey?: { userId: string; dateKey: string } };
      data: { importsCount: { increment?: number; decrement?: number } };
    }) {
      const id = args.where.id ?? `${args.where.userId_dateKey!.userId}:${args.where.userId_dateKey!.dateKey}`;
      counts.set(id, counts.get(id)! + (args.data.importsCount.increment ?? 0) - (args.data.importsCount.decrement ?? 0));
    }
  };
  return { tx: { usageLimit } as unknown as UsageClient, counts };
}

const limits = { daily: 10, monthly: 100 };

test("import usage keys reset at UTC day and month boundaries", () => {
  assert.deepEqual(importUsageKeys(new Date("2026-10-31T23:59:59Z")), { daily: "2026-10-31", monthly: "2026-10" });
  assert.deepEqual(importUsageKeys(new Date("2026-11-01T00:00:00Z")), { daily: "2026-11-01", monthly: "2026-11" });
});

test("the eleventh import in a UTC day is rejected", async () => {
  const { tx, counts } = createUsageClient();
  const keys = importUsageKeys(new Date("2026-10-06T12:00:00Z"));
  for (let index = 0; index < 10; index++) await reserveImportUsage(tx, "user", keys, limits);
  await assert.rejects(reserveImportUsage(tx, "user", keys, limits), { code: "DAILY_LIMIT_REACHED", statusCode: 429 });
  assert.equal(counts.get("user:2026-10-06"), 10);
  assert.equal(counts.get("user:2026-10"), 10);
});

test("the 101st monthly import is rejected and a new month is allowed", async () => {
  const { tx, counts } = createUsageClient();
  for (let day = 1; day <= 10; day++) {
    const keys = importUsageKeys(new Date(`2026-10-${String(day).padStart(2, "0")}T12:00:00Z`));
    for (let index = 0; index < 10; index++) await reserveImportUsage(tx, "user", keys, limits);
  }
  const nextDay = importUsageKeys(new Date("2026-10-11T12:00:00Z"));
  await assert.rejects(reserveImportUsage(tx, "user", nextDay, limits), { code: "MONTHLY_LIMIT_REACHED", statusCode: 429 });
  assert.equal(counts.get("user:2026-10"), 100);
  await reserveImportUsage(tx, "user", importUsageKeys(new Date("2026-11-01T00:00:00Z")), limits);
  assert.equal(counts.get("user:2026-11"), 1);
});

test("a failed enqueue releases both reserved counts", async () => {
  const { tx, counts } = createUsageClient();
  const keys = importUsageKeys(new Date("2026-10-06T12:00:00Z"));
  await reserveImportUsage(tx, "user", keys, limits);
  await releaseImportUsage(tx, "user", keys);
  assert.equal(counts.get("user:2026-10-06"), 0);
  assert.equal(counts.get("user:2026-10"), 0);
});
