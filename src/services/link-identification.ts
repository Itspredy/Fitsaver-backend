import { identifyLinkSupport, type LinkSupport } from "../utils/link-support.js";

export async function identifyLink(sourceUrl: string): Promise<LinkSupport> {
  return identifyLinkSupport(sourceUrl);
}

