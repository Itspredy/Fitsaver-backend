import assert from "node:assert/strict";
import test from "node:test";
import { normalizeSocialDownload } from "../services/rapidapi-normalizer.js";

test("normalizes a mocked Social Download All In One response", () => {
  const result = normalizeSocialDownload({
    url: "https://www.instagram.com/reel/example",
    source: "instagram",
    author: { username: "coach" },
    title: "Push workout: press 3 x 10",
    thumbnail: "https://cdn.example.com/thumb.jpg",
    duration: "24.5",
    medias: [
      { url: "https://cdn.example.com/audio.mp3", type: "audio", extension: "mp3" },
      { url: "https://cdn.example.com/video.mp4", type: "video", extension: "mp4" }
    ]
  });

  assert.equal(result.sourcePlatform, "instagram");
  assert.equal(result.author, "coach");
  assert.equal(result.durationSeconds, 24.5);
  assert.equal(result.videoUrl, "https://cdn.example.com/video.mp4");
});

test("prefers 720p media before falling back to lower qualities", () => {
  const result = normalizeSocialDownload({
    title: "Leg day",
    medias: [
      { url: "https://cdn.example.com/video-360.mp4", type: "video", extension: "mp4", quality: "360p" },
      { url: "https://cdn.example.com/video-480.mp4", type: "video", extension: "mp4", quality: "480p" },
      { url: "https://cdn.example.com/video-720.mp4", type: "video", extension: "mp4", quality: "720p" }
    ]
  });

  assert.equal(result.videoUrl, "https://cdn.example.com/video-720.mp4");
});

test("uses 480p when 720p is absent", () => {
  const result = normalizeSocialDownload({
    title: "Pull day",
    medias: [
      { url: "https://cdn.example.com/video-360.mp4", type: "video", extension: "mp4", quality: "360p" },
      { url: "https://cdn.example.com/video-480.mp4", type: "video", extension: "mp4", quality: "480p" }
    ]
  });

  assert.equal(result.videoUrl, "https://cdn.example.com/video-480.mp4");
});
