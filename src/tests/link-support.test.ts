import assert from "node:assert/strict";
import test from "node:test";
import { identifyLinkSupport } from "../utils/link-support.js";

test("identifies supported social links and removes tracking parameters", () => {
  const result = identifyLinkSupport("https://www.instagram.com/reel/abc123/?utm_source=test&igsh=tracking");
  assert.equal(result.platform, "instagram");
  assert.equal(result.status, "SUPPORTED");
  assert.equal(result.canImport, true);
  assert.equal(result.normalizedUrl, "https://www.instagram.com/reel/abc123/");
});

test("returns the coming-soon response for YouTube", () => {
  const result = identifyLinkSupport("https://youtu.be/abc123?si=tracking");
  assert.equal(result.platform, "youtube");
  assert.equal(result.status, "COMING_SOON");
  assert.equal(result.canImport, false);
  assert.equal(result.message, "YouTube is coming soon.");
});

test("rejects unsupported and non-HTTPS links", () => {
  assert.equal(identifyLinkSupport("https://example.com/video").status, "UNSUPPORTED");
  assert.equal(identifyLinkSupport("http://instagram.com/reel/abc").status, "UNSUPPORTED");
});
