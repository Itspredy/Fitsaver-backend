export type LinkPlatform = "instagram" | "tiktok" | "facebook" | "youtube" | "unknown";
export type LinkSupportStatus = "SUPPORTED" | "COMING_SOON" | "UNSUPPORTED" | "PRIVATE_OR_RESTRICTED" | "UNKNOWN";

export type LinkSupport = {
  normalizedUrl: string;
  platform: LinkPlatform;
  sourceId?: string;
  status: LinkSupportStatus;
  canImport: boolean;
  message: string;
};

function sourceIdFromPath(url: URL) {
  const segments = url.pathname.split("/").filter(Boolean);
  return segments.at(-1) || undefined;
}

export function identifyLinkSupport(value: string): LinkSupport {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { normalizedUrl: value, platform: "unknown", status: "UNKNOWN", canImport: false, message: "Enter a valid HTTPS link." };
  }

  if (url.protocol !== "https:" || url.username || url.password) {
    return { normalizedUrl: value, platform: "unknown", status: "UNSUPPORTED", canImport: false, message: "Use a public HTTPS link." };
  }

  url.hostname = url.hostname.toLowerCase();
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (key.toLowerCase().startsWith("utm_") || ["fbclid", "igsh", "si"].includes(key.toLowerCase())) url.searchParams.delete(key);
  }
  const normalizedUrl = url.toString();
  const host = url.hostname;
  const sourceId = sourceIdFromPath(url);
  const matches = (domain: string) => host === domain || host.endsWith(`.${domain}`);

  if (matches("instagram.com")) return { normalizedUrl, platform: "instagram", sourceId, status: "SUPPORTED", canImport: true, message: "Instagram link ready to import." };
  if (matches("tiktok.com")) return { normalizedUrl, platform: "tiktok", sourceId, status: "SUPPORTED", canImport: true, message: "TikTok link ready to import." };
  if (matches("facebook.com") || matches("fb.watch")) return { normalizedUrl, platform: "facebook", sourceId, status: "SUPPORTED", canImport: true, message: "Facebook link ready to import." };
  if (matches("youtube.com") || matches("youtu.be")) return { normalizedUrl, platform: "youtube", sourceId, status: "COMING_SOON", canImport: false, message: "YouTube is coming soon." };
  return { normalizedUrl, platform: "unknown", sourceId, status: "UNSUPPORTED", canImport: false, message: "This platform is not available now, but coming soon." };
}
