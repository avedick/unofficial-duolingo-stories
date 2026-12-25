import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import "fake-indexeddb/auto";

import {
  getStoryCacheDB,
  resetStoryCacheDB,
  type CachedStoryData,
  type PendingOperation,
} from "./db";
import { flushPendingQueue } from "./pendingQueue";

const SAMPLE_STORY: CachedStoryData = {
  id: 42,
  set_id: 1,
  course_id: 1,
  from_language: "en",
  from_language_id: 2,
  from_language_long: "English",
  from_language_rtl: false,
  from_language_name: "Test Story",
  image: "",
  learning_language: "es",
  learning_language_long: "Spanish",
  learning_language_rtl: false,
  public: true,
  course_short: "es-en",
  course_tags: [],
  elements: [
    { type: "line", text: "Hola", hint: "Hello" },
    { type: "line", text: "Adiós", hint: "Goodbye" },
  ],
  illustrations: { gilded: "", active: "", locked: "" },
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

test("offline flow: cache story → render → complete → queue → flush", async () => {
  const db = getStoryCacheDB();

  // 1. Save story to cache (simulates online caching)
  await db.saveStory(42, SAMPLE_STORY, "2026-01-01T00:00:00Z");

  // 2. Verify story is readable from cache (offline access)
  const cached = await db.getStory(42);
  assert.ok(cached, "Story should be readable from cache");
  assert.equal(cached!.storyId, 42);
  assert.equal(cached!.data.from_language_name, "Test Story");

  // 3. Mark course as downloaded
  await db.markCourseDownloaded("es-en", 1, 500);

  // 4. Verify course appears in downloads
  const course = await db.getCourse("es-en");
  assert.ok(course, "Course should appear as downloaded");
  assert.equal(course!.storyCount, 1);

  // 5. List cached stories for the course
  const courseStories = await db.listCachedStories("es-en");
  assert.equal(courseStories.length, 1);
  assert.equal(courseStories[0].storyId, 42);

  // 6. Simulate offline completion: enqueue + save progress
  await db.enqueue({
    type: "completion",
    payload: { storyId: 42, time: Date.now() },
  });
  await db.markOfflineDone("es-en", 42);

  // 7. Verify pending queue has 1 item
  assert.equal(await db.getPendingCount(), 1);

  // 8. Verify progress was saved locally
  const progress = await db.getProgress("es-en");
  assert.ok(progress["42"], "Story 42 should be marked done in local progress");

  // 9. Simulate network restore: flush the pending queue
  const flushed: number[] = [];
  const result = await flushPendingQueue(async (op: PendingOperation) => {
    if (op.type === "completion") {
      const payload = op.payload as { storyId?: number };
      if (payload.storyId) {
        flushed.push(payload.storyId);
        return { ok: true };
      }
    }
    return { ok: false, error: "unknown type" };
  });

  assert.equal(result.flushed, 1, "Should flush 1 completion");
  assert.equal(flushed[0], 42, "Should flush story 42");

  // 10. Verify queue is empty after flush
  assert.equal(
    await db.getPendingCount(),
    0,
    "Queue should be empty after flush",
  );
});

test("offline flow: multiple completions deduplicated on flush", async () => {
  const db = getStoryCacheDB();

  // Enqueue 3 completions for story 42 (simulates offline double-tap)
  await db.enqueue({
    type: "completion",
    payload: { storyId: 42, time: 1000 },
  });
  await db.enqueue({
    type: "completion",
    payload: { storyId: 42, time: 2000 },
  });
  await db.enqueue({
    type: "completion",
    payload: { storyId: 43, time: 3000 },
  });

  assert.equal(await db.getPendingCount(), 3);

  const flushed: number[] = [];
  const result = await flushPendingQueue(async (op: PendingOperation) => {
    const payload = op.payload as { storyId?: number };
    flushed.push(payload.storyId!);
    return { ok: true };
  });

  // Should flush 2 unique stories (42 deduplicated, 43 unique)
  assert.equal(result.flushed, 2, "Should deduplicate to 2 flushes");
  assert.equal(result.failed, 0);
  assert.equal(flushed.length, 2);
  assert.ok(flushed.includes(42));
  assert.ok(flushed.includes(43));

  assert.equal(await db.getPendingCount(), 0);
});

test("offline flow: failure with retry and exhaustion", async () => {
  const db = getStoryCacheDB();

  await db.enqueue({
    type: "completion",
    payload: { storyId: 42, time: Date.now() },
  });

  // Set retries to 4 so the next attempt will hit MAX_RETRIES (5)
  const all = await db.peekAll();
  await db.updateRetries(all[0].id!, 4);

  let attempts = 0;
  const result = await flushPendingQueue(async () => {
    attempts++;
    return { ok: false, error: "server error" };
  });

  assert.equal(result.flushed, 0);
  assert.equal(result.failed, 1);
  assert.equal(attempts, 1); // Should attempt only once before giving up

  // Operation should be marked as permanently failed
  const remaining = await db.peekAll();
  assert.equal(remaining.length, 1);
  assert.ok(
    (remaining[0].retries ?? 0) >= 99,
    "Should be marked as permanently failed",
  );
});

test("offline flow: empty course downloads list", async () => {
  const db = getStoryCacheDB();

  // No courses cached yet
  const allStories = await db.listCachedStories();
  assert.equal(allStories.length, 0);

  const course = await db.getCourse("es-en");
  assert.equal(course, undefined, "No course should exist");
});

test("offline flow: save and retrieve audio cache", async () => {
  const db = getStoryCacheDB();

  const audioData = new ArrayBuffer(100);
  await db.cacheAudio("https://example.com/audio.mp3", audioData, "audio/mpeg");

  const retrieved = await db.getCachedAudio("https://example.com/audio.mp3");
  assert.ok(retrieved, "Audio should be retrievable");
  assert.equal(retrieved!.byteLength, 100);
});

test("offline flow: cache size calculation", async () => {
  const db = getStoryCacheDB();

  await db.saveStory(42, SAMPLE_STORY);
  await db.cacheAudio("a.mp3", new ArrayBuffer(50), "audio/mpeg");
  await db.cacheIllustration("i.svg", new ArrayBuffer(100), "image/svg+xml");

  const size = await db.getCacheSize();
  assert.ok(size > 0, "Cache size should be positive");
  assert.ok(
    size >= 150,
    "Cache size should include story JSON (~0 bytes) + audio (50) + illustration (100)",
  );
});

test("offline flow: story saved on online load can be read offline", async () => {
  const db = getStoryCacheDB();

  // Simulate online: save story to cache
  await db.saveStory(42, SAMPLE_STORY, "2026-01-01T00:00:00Z");

  // Simulate offline: read from cache
  const cached = await db.getStory(42);
  assert.ok(cached, "Story should be readable from cache when offline");
  assert.equal(cached.storyId, 42);
  assert.equal(cached.data.from_language_name, "Test Story");
  assert.equal(cached.lastModified, "2026-01-01T00:00:00Z");
});

test("offline flow: online save updates existing cache entry", async () => {
  const db = getStoryCacheDB();

  // First save
  await db.saveStory(42, SAMPLE_STORY);
  const first = await db.getStory(42);
  assert.ok(first);
  const firstFetched = first.lastFetched;

  // Second save simulates re-visiting the story online
  await new Promise((r) => setTimeout(r, 10)); // ensure time passes
  await db.saveStory(42, SAMPLE_STORY);
  const second = await db.getStory(42);
  assert.ok(second);
  assert.ok(
    second.lastFetched > firstFetched,
    "lastFetched should update on re-save",
  );
});
