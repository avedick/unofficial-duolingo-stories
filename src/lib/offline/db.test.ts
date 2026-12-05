import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import "fake-indexeddb/auto";

import { getStoryCacheDB, resetStoryCacheDB, type CachedStoryData } from "./db";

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
    {
      type: "HEADER",
      audio: { url: "audio/header.mp3", keypoints: [] },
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
    // Clear all stores to isolate tests from each other
    const stores: (
      | "audio"
      | "courses"
      | "illustrations"
      | "pendingQueue"
      | "progress"
      | "stories"
    )[] = [
      "stories",
      "audio",
      "illustrations",
      "progress",
      "pendingQueue",
      "courses",
    ];
    for (const store of stores) {
      try {
        await db.getDb().then((d) => d.clear(store));
      } catch {
        // store may not exist yet — ignore
      }
    }
    await db.close();
  } catch {
    // ignore close errors
  }
  resetStoryCacheDB();
});

// ── Stories ────────────────────────────────────────────────────────────────

test("saveStory and getStory round-trip", async () => {
  const db = getStoryCacheDB();

  await db.saveStory(101, SAMPLE_STORY);
  const retrieved = await db.getStory(101);

  assert.ok(retrieved, "story should be retrievable");
  assert.equal(retrieved.storyId, 101);
  assert.equal(retrieved.data.id, 101);
  assert.equal(retrieved.data.from_language, "en");
  assert.equal(retrieved.data.learning_language, "es");
  assert.equal(retrieved.data.course_short, "es-en");
  assert.deepEqual(retrieved.data.illustrations.active, "ill/active.svg");
  assert.ok(retrieved.lastFetched > 0, "lastFetched should be set");
  assert.equal(retrieved.lastModified, undefined, "optional lastModified");
});

test("getStory returns undefined for missing story", async () => {
  const db = getStoryCacheDB();
  const retrieved = await db.getStory(99999);
  assert.equal(retrieved, undefined);
});

test("saveStory overwrites existing story", async () => {
  const db = getStoryCacheDB();

  const v1: CachedStoryData = { ...SAMPLE_STORY, from_language_name: "v1" };
  const v2: CachedStoryData = { ...SAMPLE_STORY, from_language_name: "v2" };

  await db.saveStory(101, v1);
  await db.saveStory(101, v2);

  const retrieved = await db.getStory(101);
  assert.ok(retrieved);
  assert.equal(retrieved.data.from_language_name, "v2");
});

test("saveStory with lastModified", async () => {
  const db = getStoryCacheDB();
  await db.saveStory(101, SAMPLE_STORY, "2026-01-15T10:00:00Z");
  const retrieved = await db.getStory(101);
  assert.ok(retrieved);
  assert.equal(retrieved.lastModified, "2026-01-15T10:00:00Z");
});

test("deleteStory removes story", async () => {
  const db = getStoryCacheDB();
  await db.saveStory(101, SAMPLE_STORY);
  await db.deleteStory(101);
  assert.equal(await db.getStory(101), undefined);
});

test("listCachedStories returns all stories", async () => {
  const db = getStoryCacheDB();
  const s2: CachedStoryData = {
    ...SAMPLE_STORY,
    id: 102,
    course_short: "fr-en",
  };

  await db.saveStory(101, SAMPLE_STORY);
  await db.saveStory(102, s2);

  const all = await db.listCachedStories();
  assert.equal(all.length, 2);
});

test("listCachedStories filters by course", async () => {
  const db = getStoryCacheDB();
  const s2: CachedStoryData = {
    ...SAMPLE_STORY,
    id: 102,
    course_short: "fr-en",
  };

  await db.saveStory(101, SAMPLE_STORY);
  await db.saveStory(102, s2);

  const filtered = await db.listCachedStories("fr-en");
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].storyId, 102);
});

test("getCacheSize sums all stores", async () => {
  const db = getStoryCacheDB();
  await db.saveStory(101, SAMPLE_STORY);

  const blob = new ArrayBuffer(100);
  await db.cacheAudio("audio/test.mp3", blob, "audio/mpeg");
  await db.cacheIllustration("ill/test.svg", blob, "image/svg+xml");

  const size = await db.getCacheSize();
  assert.ok(size > 0, "cache size should be > 0");
});

test("pruneOldEntries removes expired entries", async () => {
  const db = getStoryCacheDB();
  await db.saveStory(101, SAMPLE_STORY);

  // Prune with negative maxAge — everything is expired
  const deleted = await db.pruneOldEntries(-1);
  assert.equal(deleted, 1);

  const retrieved = await db.getStory(101);
  assert.equal(retrieved, undefined);
});

// ── Audio ──────────────────────────────────────────────────────────────────

test("cacheAudio and getCachedAudio round-trip", async () => {
  const db = getStoryCacheDB();
  const blob = new ArrayBuffer(50);

  await db.cacheAudio("audio/test.mp3", blob, "audio/mpeg");
  const retrieved = await db.getCachedAudio("audio/test.mp3");

  assert.ok(retrieved);
  assert.equal(retrieved.byteLength, 50);
});

test("getCachedAudio returns undefined for missing", async () => {
  const db = getStoryCacheDB();
  assert.equal(await db.getCachedAudio("audio/nonexistent.mp3"), undefined);
});

test("deleteAudio removes single audio", async () => {
  const db = getStoryCacheDB();
  const blob = new ArrayBuffer(10);
  await db.cacheAudio("audio/test.mp3", blob, "audio/mpeg");
  await db.deleteAudio("audio/test.mp3");
  assert.equal(await db.getCachedAudio("audio/test.mp3"), undefined);
});

test("clearAllAudio removes all audio", async () => {
  const db = getStoryCacheDB();
  await db.cacheAudio("audio/1.mp3", new ArrayBuffer(10), "audio/mpeg");
  await db.cacheAudio("audio/2.mp3", new ArrayBuffer(20), "audio/mpeg");
  await db.clearAllAudio();
  assert.equal(await db.getCachedAudio("audio/1.mp3"), undefined);
  assert.equal(await db.getCachedAudio("audio/2.mp3"), undefined);
});

// ── Illustrations ──────────────────────────────────────────────────────────

test("cacheIllustration and getCachedIllustration round-trip", async () => {
  const db = getStoryCacheDB();
  const blob = new ArrayBuffer(200);
  await db.cacheIllustration("ill/test.svg", blob, "image/svg+xml");
  const retrieved = await db.getCachedIllustration("ill/test.svg");
  assert.ok(retrieved);
  assert.equal(retrieved.byteLength, 200);
});

test("clearAllIllustrations removes all", async () => {
  const db = getStoryCacheDB();
  await db.cacheIllustration("ill/1.svg", new ArrayBuffer(10), "image/svg+xml");
  await db.clearAllIllustrations();
  assert.equal(await db.getCachedIllustration("ill/1.svg"), undefined);
});

// ── Progress ───────────────────────────────────────────────────────────────

test("getProgress returns empty map for new course", async () => {
  const db = getStoryCacheDB();
  const progress = await db.getProgress("es-en");
  assert.deepEqual(progress, {});
});

test("markOfflineDone and getProgress round-trip", async () => {
  const db = getStoryCacheDB();
  await db.markOfflineDone("es-en", 101);
  await db.markOfflineDone("es-en", 102);

  const progress = await db.getProgress("es-en");
  assert.ok(progress["101"] > 0, "story 101 timestamp set");
  assert.ok(progress["102"] > 0, "story 102 timestamp set");
});

test("saveProgress overwrites existing", async () => {
  const db = getStoryCacheDB();
  await db.saveProgress("es-en", { "101": 1000 });
  await db.saveProgress("es-en", { "102": 2000 });
  const progress = await db.getProgress("es-en");
  assert.deepEqual(progress, { "102": 2000 });
});

// ── Pending Queue ──────────────────────────────────────────────────────────

test("enqueue and peekAll return operations in order", async () => {
  const db = getStoryCacheDB();
  const id1 = await db.enqueue({ type: "completion", payload: { storyId: 1 } });
  const id2 = await db.enqueue({ type: "feedback", payload: { text: "good" } });

  const all = await db.peekAll();
  assert.equal(all.length, 2);
  assert.equal(all[0].type, "completion");
  assert.equal(all[1].type, "feedback");
  assert.ok(id2 > id1, "auto-increment ids should increase");
});

test("dequeue removes and returns oldest operation", async () => {
  const db = getStoryCacheDB();
  await db.enqueue({ type: "completion", payload: { storyId: 1 } });
  await db.enqueue({ type: "completion", payload: { storyId: 2 } });

  const op1 = await db.dequeue();
  assert.ok(op1);
  assert.equal(op1.type, "completion");
  assert.equal((op1.payload as { storyId: number }).storyId, 1);

  const remaining = await db.peekAll();
  assert.equal(remaining.length, 1);
  assert.equal((remaining[0].payload as { storyId: number }).storyId, 2);
});

test("flushAll clears queue", async () => {
  const db = getStoryCacheDB();
  await db.enqueue({ type: "completion", payload: { storyId: 1 } });
  await db.enqueue({ type: "completion", payload: { storyId: 2 } });

  await db.flushAll();
  assert.equal(await db.getPendingCount(), 0);
});

test("getPendingCount returns correct count", async () => {
  const db = getStoryCacheDB();
  assert.equal(await db.getPendingCount(), 0);
  await db.enqueue({ type: "completion", payload: { storyId: 1 } });
  assert.equal(await db.getPendingCount(), 1);
  await db.enqueue({ type: "completion", payload: { storyId: 2 } });
  assert.equal(await db.getPendingCount(), 2);
});

// ── Courses ────────────────────────────────────────────────────────────────

test("markCourseDownloaded and removeCourse full cleanup", async () => {
  const db = getStoryCacheDB();

  // Set up: create story, audio, illustrations for a course
  await db.saveStory(101, SAMPLE_STORY);
  await db.cacheAudio("audio/test.mp3", new ArrayBuffer(50), "audio/mpeg");
  await db.cacheIllustration(
    "ill/active.svg",
    new ArrayBuffer(100),
    "image/svg+xml",
  );
  await db.markCourseDownloaded("es-en", 1, 500);
  await db.markOfflineDone("es-en", 101);

  // Verify everything exists
  assert.ok(await db.getStory(101));
  assert.ok(await db.getCachedAudio("audio/test.mp3"));
  assert.ok(await db.getCachedIllustration("ill/active.svg"));
  assert.notEqual(Object.keys(await db.getProgress("es-en")).length, 0);

  // Remove course
  await db.removeCourse("es-en");

  // Verify everything is gone
  assert.equal(await db.getStory(101), undefined);
  assert.equal(await db.getCachedAudio("audio/test.mp3"), undefined);
  assert.equal(await db.getCachedIllustration("ill/active.svg"), undefined);
  assert.deepEqual(await db.getProgress("es-en"), {});
});

// ── Error handling ─────────────────────────────────────────────────────────

test("QuotaExceededError is caught and returned as typed error", async () => {
  // fake-indexeddb does not throw QuotaExceededError naturally,
  // so we test that the guard function returns the right shape.
  const db = getStoryCacheDB();

  // Manually create a QuotaExceeded-like error and verify path
  const quotaError = new DOMException("quota", "QuotaExceededError");
  const isQuota = (
    db as unknown as { isQuotaExceededError(e: unknown): boolean }
  ).isQuotaExceededError(quotaError);
  assert.ok(isQuota, "QuotaExceededError should be detected");

  const nsError = new DOMException("quota", "NS_ERROR_DOM_QUOTA_REACHED");
  const isNs = (
    db as unknown as { isQuotaExceededError(e: unknown): boolean }
  ).isQuotaExceededError(nsError);
  assert.ok(isNs, "NS_ERROR_DOM_QUOTA_REACHED should be detected");

  const regularError = new Error("regular");
  const isRegular = (
    db as unknown as { isQuotaExceededError(e: unknown): boolean }
  ).isQuotaExceededError(regularError);
  assert.ok(!isRegular, "regular errors should not be detected as quota");
});

// ── lastModified handling ──────────────────────────────────────────────────

test("saveStory accepts undefined lastModified", async () => {
  const db = getStoryCacheDB();

  // Explicitly undefined — should not throw
  await db.saveStory(101, SAMPLE_STORY, undefined);

  const result = await db.getStory(101);
  assert.ok(result);
  assert.equal(result.lastModified, undefined);
});

// ── isOnline SSR guard ────────────────────────────────────────────────────

test("isOnline returns true when navigator is undefined (SSR)", () => {
  const db = getStoryCacheDB();
  const result = db.isOnline();
  // In Node.js test environment, navigator is not global,
  // so the SSR guard should return true.
  assert.equal(result, true);
});

// ── Serialization fidelity ─────────────────────────────────────────────────

test("story data preserves all Convex fields after round-trip", async () => {
  const db = getStoryCacheDB();

  // Simulate the full Convex return shape
  const fullStory: CachedStoryData = {
    id: 201,
    set_id: 2,
    course_id: 55,
    from_language: "en",
    from_language_id: 1,
    from_language_long: "English",
    from_language_rtl: false,
    from_language_name: "Full Story",
    image: "img-201",
    learning_language: "de",
    learning_language_long: "German",
    learning_language_rtl: false,
    public: true,
    course_short: "de-en",
    course_tags: ["A1", "test"],
    elements: [
      { type: "LINE", line: { text: "Guten Tag" } },
      {
        type: "MULTIPLE_CHOICE",
        answers: ["Ja", "Nein"],
        correctAnswerIndex: 0,
      },
    ],
    illustrations: {
      gilded: "gilded.svg",
      active: "active.svg",
      locked: "locked.svg",
    },
  };

  await db.saveStory(201, fullStory);
  const retrieved = await db.getStory(201);

  assert.ok(retrieved);
  assert.equal(retrieved.data.id, 201);
  assert.equal(retrieved.data.set_id, 2);
  assert.equal(retrieved.data.course_id, 55);
  assert.equal(retrieved.data.from_language, "en");
  assert.equal(retrieved.data.from_language_id, 1);
  assert.equal(retrieved.data.from_language_long, "English");
  assert.equal(retrieved.data.from_language_rtl, false);
  assert.equal(retrieved.data.from_language_name, "Full Story");
  assert.equal(retrieved.data.image, "img-201");
  assert.equal(retrieved.data.learning_language, "de");
  assert.equal(retrieved.data.learning_language_long, "German");
  assert.equal(retrieved.data.learning_language_rtl, false);
  assert.equal(retrieved.data.public, true);
  assert.equal(retrieved.data.course_short, "de-en");
  assert.deepEqual(retrieved.data.course_tags, ["A1", "test"]);
  assert.equal(retrieved.data.elements.length, 2);
  assert.deepEqual(retrieved.data.illustrations, {
    gilded: "gilded.svg",
    active: "active.svg",
    locked: "locked.svg",
  });
});
