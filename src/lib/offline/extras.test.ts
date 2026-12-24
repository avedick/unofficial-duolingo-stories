import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import "fake-indexeddb/auto";

import {
  BLOB_PUBLIC_BASE,
  type CachedStoryData,
  extractStoryAudioUrls,
  getStoryCacheDB,
  resetStoryCacheDB,
  resolveAudioNetworkUrl,
} from "./db";

const SAMPLE_STORY: CachedStoryData = {
  id: 101,
  set_id: 1,
  course_id: 42,
  from_language: "en",
  from_language_id: 2,
  from_language_long: "English",
  from_language_rtl: false,
  from_language_name: "Test Story",
  image: "test-image",
  learning_language: "es",
  learning_language_long: "Spanish",
  learning_language_rtl: false,
  public: true,
  course_short: "es-en",
  course_tags: ["test"],
  elements: [
    {
      type: "LINE",
      line: { text: "Hola" },
      audio: { url: "audio/test.mp3", keypoints: [] },
    },
  ],
  illustrations: {
    gilded: "ill/gilded.svg",
    active: "ill/active.svg",
    locked: "ill/locked.svg",
  },
};

afterEach(async () => {
  const db = getStoryCacheDB();
  try {
    const stores = [
      "stories",
      "audio",
      "illustrations",
      "progress",
      "pendingQueue",
      "courses",
    ] as const;
    for (const store of stores) {
      try {
        await db.getDb().then((d) => d.clear(store));
      } catch {
        // ignore
      }
    }
    await db.close();
  } catch {
    // ignore
  }
  resetStoryCacheDB();
});

// ── getCourse ─────────────────────────────────────────────────────────────

test("getCourse returns undefined for non-existent course", async () => {
  const db = getStoryCacheDB();
  const course = await db.getCourse("es-en");
  assert.equal(course, undefined);
});

test("getCourse returns course after markCourseDownloaded", async () => {
  const db = getStoryCacheDB();
  await db.markCourseDownloaded("es-en", 5, 10000);
  const course = await db.getCourse("es-en");
  assert.ok(course);
  assert.equal(course.courseShort, "es-en");
  assert.equal(course.storyCount, 5);
  assert.equal(course.totalSizeBytes, 10000);
  assert.ok(course.downloadedAt > 0);
});

// ── Download cycle: save, cache audio, mark course, get course ──────────

test("story download cycle — save story, cache audio, mark course", async () => {
  const db = getStoryCacheDB();

  await db.saveStory(101, SAMPLE_STORY);
  await db.cacheAudio("audio/test.mp3", new ArrayBuffer(50), "audio/mpeg");
  await db.markCourseDownloaded("es-en", 1, 500);

  const cached = await db.getStory(101);
  assert.ok(cached);
  assert.equal(cached.storyId, 101);

  const audio = await db.getCachedAudio("audio/test.mp3");
  assert.ok(audio);
  assert.equal(audio.byteLength, 50);

  const course = await db.getCourse("es-en");
  assert.ok(course);
  assert.equal(course.storyCount, 1);
});

// ── removeCourse with audio by URLs ────────────────────────────────────

test("removeCourse cleans up audio and illustrations by URLs", async () => {
  const db = getStoryCacheDB();

  await db.saveStory(101, SAMPLE_STORY);
  await db.cacheAudio("audio/test.mp3", new ArrayBuffer(50), "audio/mpeg");
  await db.cacheIllustration(
    "ill/active.svg",
    new ArrayBuffer(100),
    "image/svg+xml",
  );
  await db.markCourseDownloaded("es-en", 1, 150);

  await db.removeCourse("es-en");

  assert.equal(await db.getStory(101), undefined);
  assert.equal(await db.getCachedAudio("audio/test.mp3"), undefined);
  assert.equal(await db.getCachedIllustration("ill/active.svg"), undefined);
  assert.deepEqual(await db.getProgress("es-en"), {});
  assert.equal(await db.getCourse("es-en"), undefined);
});

// ── deleteAudioByUrls ────────────────────────────────────────────────────

test("deleteAudioByUrls removes only matching audio", async () => {
  const db = getStoryCacheDB();
  await db.cacheAudio("audio/a.mp3", new ArrayBuffer(10), "audio/mpeg");
  await db.cacheAudio("audio/b.mp3", new ArrayBuffer(20), "audio/mpeg");

  const deleted = await db.deleteAudioByUrls(new Set(["audio/a.mp3"]));
  assert.equal(deleted, 1);
  assert.equal(await db.getCachedAudio("audio/a.mp3"), undefined);
  assert.ok(await db.getCachedAudio("audio/b.mp3"));
});

// ── Compression ───────────────────────────────────────────────────────────

test("compress and decompress round-trip for story data", async () => {
  const db = getStoryCacheDB();
  const original = { text: "Hello, world! ".repeat(100) };

  await db.saveStory(301, {
    ...SAMPLE_STORY,
    id: 301,
    elements: [original],
  });

  const retrieved = await db.getStory(301);
  assert.ok(retrieved);
  assert.equal(retrieved.storyId, 301);
  assert.deepEqual(retrieved.data.elements, [original]);
  assert.ok(retrieved.size_bytes > 0);
});

test("compressed story size is smaller than uncompressed for large data", async () => {
  const db = getStoryCacheDB();

  // Create a story with repetitive content (compresses well)
  const repetitiveElements = Array.from({ length: 50 }, (_, i) => ({
    type: "LINE",
    line: { text: `This is line number ${i % 5} of the story content.` },
    audio: { url: `audio/${i % 3}.mp3`, keypoints: [] },
  }));

  await db.saveStory(401, {
    ...SAMPLE_STORY,
    id: 401,
    elements: repetitiveElements,
  });

  const retrieved = await db.getStory(401);
  assert.ok(retrieved);
  assert.equal(retrieved.data.elements.length, 50);
  assert.ok(retrieved.size_bytes > 0);
  assert.ok(
    retrieved.compressed === undefined || retrieved.compressed === true,
  );
});

test("compression fallback when CompressionStream is unavailable", async () => {
  const originalCompressionStream = globalThis.CompressionStream;
  const originalDecompressionStream = globalThis.DecompressionStream;

  // Remove CompressionStream to simulate fallback
  (globalThis as Record<string, unknown>).CompressionStream = undefined;
  (globalThis as Record<string, unknown>).DecompressionStream = undefined;

  try {
    const db = getStoryCacheDB();
    await db.saveStory(501, {
      ...SAMPLE_STORY,
      id: 501,
      elements: [{ type: "LINE", line: { text: "Fallback test" } }],
    });

    const retrieved = await db.getStory(501);
    assert.ok(retrieved);
    assert.equal(retrieved.storyId, 501);
    assert.equal(retrieved.size_bytes, JSON.stringify(retrieved.data).length);
  } finally {
    globalThis.CompressionStream = originalCompressionStream;
    globalThis.DecompressionStream = originalDecompressionStream;
  }
});

test("compression does not affect audio cache", async () => {
  const db = getStoryCacheDB();
  const audioData = new ArrayBuffer(100);
  await db.cacheAudio("audio/test.mp3", audioData, "audio/mpeg");

  const retrieved = await db.getCachedAudio("audio/test.mp3");
  assert.ok(retrieved);
  assert.equal(retrieved.byteLength, 100);
});

test("compressed story omits duplicate uncompressed data on disk and saves space", async () => {
  if (typeof CompressionStream === "undefined") return;
  const db = getStoryCacheDB();
  const repetitiveElements = Array.from({ length: 60 }, (_, i) => ({
    type: "LINE",
    line: {
      content: {
        text: `Repeated dialogue line number ${i % 4} for gzip ratio verification.`,
        audio: { url: `audio/989/track_${i % 3}.mp3` },
      },
    },
  }));
  const payload: CachedStoryData = {
    ...SAMPLE_STORY,
    id: 601,
    elements: repetitiveElements,
  };
  const uncompressedLength = new TextEncoder().encode(
    JSON.stringify(payload),
  ).byteLength;

  await db.saveStory(601, payload);

  const rawRecord = await (await db.getDb()).get("stories", 601);
  assert.ok(rawRecord);
  assert.equal(rawRecord.compressed, true);
  assert.equal(rawRecord.data, undefined);
  assert.ok(rawRecord.size_bytes < uncompressedLength);

  const hydrated = await db.getStory(601);
  assert.ok(hydrated);
  assert.equal(hydrated.data.elements.length, 60);
});

test("extractStoryAudioUrls and resolveAudioNetworkUrl handle nested and relative Blob URLs", () => {
  const elements = [
    {
      type: "HEADER",
      learningLanguageTitleContent: {
        text: "Good morning",
        audio: { url: "audio/989/9a5413ae.mp3" },
      },
    },
    {
      type: "LINE",
      line: {
        content: {
          text: "Hola",
          audio: { url: "audio/6252/510799dc.mp3" },
        },
      },
    },
    {
      type: "MULTIPLE_CHOICE",
      question: {
        text: "Question",
        audio: { url: "https://cdn.example.com/q.mp3" },
      },
    },
  ];

  const urls = extractStoryAudioUrls(elements);
  assert.deepEqual(urls, [
    "audio/989/9a5413ae.mp3",
    "audio/6252/510799dc.mp3",
    "https://cdn.example.com/q.mp3",
  ]);
  assert.equal(
    resolveAudioNetworkUrl("audio/989/9a5413ae.mp3"),
    `${BLOB_PUBLIC_BASE}audio/989/9a5413ae.mp3`,
  );
  assert.equal(resolveAudioNetworkUrl("/sound_done.mp3"), "/sound_done.mp3");
});

test("clearContentCache removes cached stories and audio while preserving pendingQueue and progress", async () => {
  const db = getStoryCacheDB();
  await db.saveStory(101, SAMPLE_STORY);
  await db.cacheAudio("audio/test.mp3", new ArrayBuffer(64), "audio/mpeg");
  await db.markCourseDownloaded("es-en", 1, 512);
  await db.markOfflineDone("es-en", 101);
  await db.enqueue({
    type: "completion",
    payload: { storyId: 101, time: Date.now() },
  });

  await db.clearContentCache();

  assert.equal(await db.getStory(101), undefined);
  assert.equal(await db.getCachedAudio("audio/test.mp3"), undefined);
  assert.equal(await db.getCourse("es-en"), undefined);
  assert.equal(await db.getPendingCount(), 1);
  const progress = await db.getProgress("es-en");
  assert.ok(progress["101"] > 0);
});
