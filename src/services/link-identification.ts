import { prisma } from "../db/prisma.js";
import { identifyLinkSupport, type LinkSupport } from "../utils/link-support.js";

export async function identifyLink(sourceUrl: string): Promise<LinkSupport> {
  const result = identifyLinkSupport(sourceUrl);
  if (!result.normalizedUrl.startsWith("https://")) return result;
  const persistedResult = { ...result, sourceId: result.sourceId ?? null };

  await prisma.linkIdentification.upsert({
    where: { normalizedUrl: result.normalizedUrl },
    update: { platform: result.platform, sourceId: result.sourceId, status: result.status, result: persistedResult, verifiedAt: new Date() },
    create: { normalizedUrl: result.normalizedUrl, platform: result.platform, sourceId: result.sourceId, status: result.status, result: persistedResult }
  });
  return result;
}
