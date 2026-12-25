import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import "fake-indexeddb/auto";

import { getStoryCacheDB, resetStoryCacheDB } from "./db";
import {
  AudioCache,
  resetAudioCache,
  resolveOfflineAudioUrl,
} from "./audioCache";

afterEach(async () => {
  resetAudioCache();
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

function mockAudioFetch() {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url: string | URL | Request) => {
    return new Response(new Blob([new ArrayBuffer(10)]), {
      status: 200,
      headers: { "content-type": "audio/mpeg" },
    });
  };
  return originalFetch;
}

// ── Audio URL extraction ──────────────────────────────────────────────────

test("prefetchStoryAudio extracts audio URLs from elements", async () => {
  const cache = new AudioCache();
  const db = getStoryCacheDB();

  const elements = [
    { type: "LINE", line: { text: "Hola" }, audio: { url: "audio/1.mp3" } },
    { type: "LINE", line: { text: "Mundo" }, audio: { url: "audio/2.mp3" } },
  ];

  const fetchCalls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url: string | URL | Request) => {
    const urlStr = typeof url === "string" ? url : url.toString();
    fetchCalls.push(urlStr);
    return new Response(new Blob([new ArrayBuffer(10)]), {
      status: 200,
      headers: { "content-type": "audio/mpeg" },
    });
  };

  try {
    await cache.prefetchStoryAudio(elements);

    assert.equal(fetchCalls.length, 2);
    assert.ok(fetchCalls.includes("audio/1.mp3"));
    assert.ok(fetchCalls.includes("audio/2.mp3"));

    const blob1 = await db.getCachedAudio("audio/1.mp3");
    assert.ok(blob1, "audio 1 should be cached");
    const blob2 = await db.getCachedAudio("audio/2.mp3");
    assert.ok(blob2, "audio 2 should be cached");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("prefetchStoryAudio skips already cached audio", async () => {
  const cache = new AudioCache();
  const db = getStoryCacheDB();

  await db.cacheAudio("audio/1.mp3", new ArrayBuffer(10), "audio/mpeg");

  const elements = [
    { type: "LINE", audio: { url: "audio/1.mp3" } },
    { type: "LINE", audio: { url: "audio/2.mp3" } },
  ];

  const fetchCalls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url: string | URL | Request) => {
    const urlStr = typeof url === "string" ? url : url.toString();
    fetchCalls.push(urlStr);
    return new Response(new Blob([new ArrayBuffer(10)]), {
      status: 200,
      headers: { "content-type": "audio/mpeg" },
    });
  };

  try {
    await cache.prefetchStoryAudio(elements);
    // Should only fetch audio/2.mp3 since audio/1.mp3 is already cached
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0], "audio/2.mp3");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("prefetchStoryAudio handles elements without audio", async () => {
  const cache = new AudioCache();

  const elements = [
    { type: "LINE", line: { text: "No audio here" } },
    { type: "HEADER", title: "Header" },
  ];

  // Should not throw or fetch
  const originalFetch = globalThis.fetch;
  let fetchCalled = false;
  globalThis.fetch = async () => {
    fetchCalled = true;
    return new Response(new Blob([new ArrayBuffer(10)]), {
      status: 200,
    });
  };

  try {
    await cache.prefetchStoryAudio(elements);
    assert.equal(
      fetchCalled,
      false,
      "no fetch should be made for elements without audio",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ── Corrupted / failed downloads ────────────────────────────────────────

test("prefetchStoryAudio does not cache failed HTTP responses", async () => {
  const cache = new AudioCache();
  const db = getStoryCacheDB();

  const elements = [{ type: "LINE", audio: { url: "audio/fail.mp3" } }];

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    return new Response(null, { status: 500 });
  };

  try {
    await cache.prefetchStoryAudio(elements);
    const blob = await db.getCachedAudio("audio/fail.mp3");
    assert.equal(blob, undefined, "failed fetch should not cache");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("prefetchStoryAudio does not cache on network error", async () => {
  const cache = new AudioCache();
  const db = getStoryCacheDB();

  const elements = [{ type: "LINE", audio: { url: "audio/err.mp3" } }];

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("Network error");
  };

  try {
    await cache.prefetchStoryAudio(elements);
    const blob = await db.getCachedAudio("audio/err.mp3");
    assert.equal(blob, undefined, "errored fetch should not cache");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ── Blob URL management ─────────────────────────────────────────────────

test("getCachedAudioUrl returns blob URL for cached audio", async () => {
  const cache = new AudioCache();
  const db = getStoryCacheDB();

  await db.cacheAudio("audio/test.mp3", new ArrayBuffer(20), "audio/mpeg");

  const url = await cache.getCachedAudioUrl("audio/test.mp3");
  assert.ok(url, "should return a blob URL");
  assert.ok(url.startsWith("blob:"), "should start with blob:");
});

test("getCachedAudioUrl returns null for uncached audio", async () => {
  const cache = new AudioCache();
  const url = await cache.getCachedAudioUrl("audio/nonexistent.mp3");
  assert.equal(url, null);
});

test("getCachedAudioUrl returns cached blob URL on repeated calls", async () => {
  const cache = new AudioCache();
  const db = getStoryCacheDB();

  await db.cacheAudio("audio/test.mp3", new ArrayBuffer(20), "audio/mpeg");

  const url1 = await cache.getCachedAudioUrl("audio/test.mp3");
  const url2 = await cache.getCachedAudioUrl("audio/test.mp3");
  assert.equal(url1, url2, "should return same blob URL");
});

test("cleanup revokes blob URLs", async () => {
  const cache = new AudioCache();
  const db = getStoryCacheDB();

  await db.cacheAudio("audio/test.mp3", new ArrayBuffer(20), "audio/mpeg");
  const url = await cache.getCachedAudioUrl("audio/test.mp3");
  assert.ok(url);

  cache.cleanup();

  // After cleanup, should create a new blob URL
  const urlAfter = await cache.getCachedAudioUrl("audio/test.mp3");
  assert.ok(urlAfter);
  assert.notEqual(urlAfter, url, "should create new blob URL after cleanup");
});

// ── getStoryAudioUrls ─────────────────────────────────────────────────────

test("getStoryAudioUrls maps elements to cached URLs", async () => {
  const cache = new AudioCache();
  const db = getStoryCacheDB();

  await db.cacheAudio("audio/1.mp3", new ArrayBuffer(10), "audio/mpeg");

  const elements = [
    { type: "LINE", audio: { url: "audio/1.mp3" } },
    { type: "LINE", audio: { url: "audio/2.mp3" } },
  ];

  const urls = await cache.getStoryAudioUrls(elements);
  assert.ok(urls.get("audio/1.mp3"), "cached audio has URL");
  assert.equal(urls.get("audio/2.mp3"), null, "uncached audio is null");
});

// ── clearAll ──────────────────────────────────────────────────────────────

test("clearAll removes audio and cleans up blob URLs", async () => {
  const cache = new AudioCache();
  const db = getStoryCacheDB();

  await db.cacheAudio("audio/1.mp3", new ArrayBuffer(10), "audio/mpeg");
  await cache.getCachedAudioUrl("audio/1.mp3");

  await cache.clearAll();

  assert.equal(
    await db.getCachedAudio("audio/1.mp3"),
    undefined,
    "audio should be removed from IndexedDB",
  );
});

// ── resolveOfflineAudioUrl ──────────────────────────────────────────────────

test("resolveOfflineAudioUrl returns blob URL for cached audio", async () => {
  const db = getStoryCacheDB();
  await db.cacheAudio("audio/test.mp3", new ArrayBuffer(20), "audio/mpeg");

  const url = await resolveOfflineAudioUrl("audio/test.mp3");
  assert.ok(url, "should return a blob URL");
  assert.ok(url.startsWith("blob:"), "should start with blob:");
});

test("resolveOfflineAudioUrl returns null for uncached audio", async () => {
  const url = await resolveOfflineAudioUrl("audio/nonexistent.mp3");
  assert.equal(url, null);
});

test("resolveOfflineAudioUrl returns cached blob URL on repeated calls", async () => {
  const db = getStoryCacheDB();
  await db.cacheAudio("audio/test.mp3", new ArrayBuffer(20), "audio/mpeg");

  const url1 = await resolveOfflineAudioUrl("audio/test.mp3");
  const url2 = await resolveOfflineAudioUrl("audio/test.mp3");
  assert.equal(url1, url2, "should return same blob URL");
});
