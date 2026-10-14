import assert from "node:assert/strict";
import test from "node:test";
import { normalizeApifySlideshow } from "../services/slideshow.js";
import { normalizeSocialDownload } from "../services/rapidapi-normalizer.js";

const album = (indices = [1, 2, 3], postId = "123") => ({
  inputUrl: `https://www.tiktok.com/@coach/photo/${postId}`,
  platform: "tiktok", ok: true, id: postId, type: "album",
  caption: "Three move workout",
  items: indices.map(index => ({ type: "image", download_url: `https://p16-common-sign.tiktokcdn-eu.com/slide-${index}.jpg` }))
});

test("selected Apify actor preserves every photo in returned order", () => {
  const media = normalizeApifySlideshow([album([3, 1, 2])]);
  assert.equal(media.mediaKind, "slideshow");
  if (media.mediaKind !== "slideshow") return;
  assert.equal(media.slideCount, 3);
  assert.deepEqual(media.imageUrls.map(url => url.split("-").at(-1)), ["3.jpg", "1.jpg", "2.jpg"]);
});

test("selected Apify actor rejects empty, duplicate, unsafe, and mismatched albums", () => {
  assert.throws(() => normalizeApifySlideshow([album([])]), { code: "SLIDESHOW_INCOMPLETE" });
  assert.throws(() => normalizeApifySlideshow([album([1, 1, 3])]), { code: "SLIDESHOW_INCOMPLETE" });
  assert.throws(() => normalizeApifySlideshow([album(), album()]), { code: "SLIDESHOW_INCOMPLETE" });
  assert.throws(() => normalizeApifySlideshow([{ ...album(), id: "456" }]), { code: "SLIDESHOW_CHANGED" });
  assert.throws(() => normalizeApifySlideshow([{ ...album(), items: [{ type: "image", download_url: "http://127.0.0.1/image.jpg" }] }]), { code: "SLIDESHOW_PROVIDER_FAILED" });
  assert.throws(() => normalizeApifySlideshow([{ inputUrl: album().inputUrl, ok: false, error: "private" }]), { code: "SLIDESHOW_UNAVAILABLE" });
});

test("RapidAPI photo media is accepted only with explicit complete order", () => {
  const medias = [3, 1, 2].map(index => ({ url: `https://p16.tiktokcdn.com/${index}.jpg`, type: "image", index }));
  const complete = normalizeSocialDownload({ source: "tiktok", photoCount: 3, medias });
  assert.equal(complete.mediaKind, "slideshow");
  if (complete.mediaKind === "slideshow") assert.deepEqual(complete.imageUrls.map(url => url.split("/").at(-1)), ["1.jpg", "2.jpg", "3.jpg"]);
  assert.throws(() => normalizeSocialDownload({ source: "tiktok", medias }), { code: "PHOTO_PROVIDER_REQUIRED" });
});

test("ordinary video response remains video media", () => {
  const media = normalizeSocialDownload({ source: "tiktok", duration: 90, medias: [{ url: "https://cdn.example.com/video.mp4", type: "video" }] });
  assert.equal(media.mediaKind, "video");
  assert.equal(media.durationSeconds, 90);
});
