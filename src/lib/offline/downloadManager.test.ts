import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import "fake-indexeddb/auto";

import {
  BLOB_PUBLIC_BASE,
  type CachedStoryData,
  getStoryCacheDB,
  resetStoryCacheDB,
} from "./db";
import {
  COURSE_PAGES_CACHE_NAME,
  downloadCourseForOffline,
  downloadStoryForOffline,
  extractStoryIllustrationUrls,
  fetchWithTimeout,
  formatDownloadError,
  ILLUSTRATIONS_CACHE_NAME,
  NAVIGATION_PAGES_CACHE_NAME,
  NEXT_STATIC_CACHE_NAME,
  removeCachedCoursePage,
  removeCachedStoryPage,
  STORY_PAGES_CACHE_NAME,
} from "./downloadManager";

function makeStory(id: number, audioKeys: string[]): CachedStoryData {
  return {
    id,
    set_id: 1,
    course_id: 10,
    from_language: "en",
    from_language_id: 2,
    from_language_long: "English",
    from_language_rtl: false,
    from_language_name: `Story ${id}`,
    image: "img",
    learning_language: "es",
    learning_language_long: "Spanish",
    learning_language_rtl: false,
    public: true,
    course_short: "es-en",
    course_tags: [],
    elements: audioKeys.map((key, idx) => ({
      type: "LINE",
      line: {
        characterId: 1,
        characterName: "Bea",
        content: {
          text: `Line ${idx + 1}`,
          audio: { url: key },
        },
      },
      trackingProperties: { line_index: idx },
    })),
    illustrations: {
      gilded: "gilded.svg",
      active: "active.svg",
      locked: "locked.svg",
    },
  };
}

function createFakeCacheStorage() {
  const buckets = new Map<string, Map<string, Response>>();

  const openBucket = (name: string) => {
    let bucket = buckets.get(name);
    if (!bucket) {
      bucket = new Map<string, Response>();
      buckets.set(name, bucket);
    }
    return bucket;
  };

  const normalizeKey = (req: RequestInfo | URL): string => {
    if (typeof req === "string") return req;
    if (req instanceof URL) return req.pathname + req.search;
    return req.url;
  };

  const cacheStorage = {
    buckets,
    async open(name: string) {
      const bucket = openBucket(name);
      return {
        async match(req: RequestInfo | URL) {
          const hit = bucket.get(normalizeKey(req));
          return hit ? hit.clone() : undefined;
        },
        async put(req: RequestInfo | URL, res: Response) {
          bucket.set(normalizeKey(req), res.clone());
        },
        async delete(req: RequestInfo | URL) {
          return bucket.delete(normalizeKey(req));
        },
      };
    },
    async delete(name: string) {
      return buckets.delete(name);
    },
  };

  return cacheStorage;
}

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

test("downloadStoryForOffline surfaces HTTP error on MP3 and does not mark story cached", async () => {
  const db = getStoryCacheDB();
  const story = makeStory(801, ["audio/801/1.mp3", "audio/801/2.mp3"]);
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.endsWith("audio/801/1.mp3")) {
      return new Response(new Uint8Array(64), {
        status: 200,
        headers: { "content-type": "audio/mpeg" },
      });
    }
    if (url.endsWith("audio/801/2.mp3")) {
      return new Response("Bad Gateway", { status: 502 });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  try {
    await assert.rejects(
      () =>
        downloadStoryForOffline({
          db,
          storyId: 801,
          courseShort: "es-en",
          storyData: story,
        }),
      /status 502/i,
    );

    // Story must NOT be written to `stories` when an audio track failed
    assert.equal(await db.getStory(801), undefined);
    assert.equal(await db.isStoryFullyCached(801), false);
    // First MP3 that succeeded is preserved for resume
    assert.ok(await db.getCachedAudio("audio/801/1.mp3"));
    assert.equal(await db.getCachedAudio("audio/801/2.mp3"), undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("downloadStoryForOffline surfaces network TypeError on MP3 and resumes skipping cached MP3s on retry", async () => {
  const db = getStoryCacheDB();
  const story = makeStory(802, [
    "audio/802/1.mp3",
    "audio/802/2.mp3",
    "audio/802/3.mp3",
  ]);
  const originalFetch = globalThis.fetch;
  const fetchedUrls: string[] = [];
  let failSecondTrack = true;

  globalThis.fetch = async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input.toString();
    fetchedUrls.push(url);
    if (url === "/api/story/802") {
      return new Response(JSON.stringify(story), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url === `${BLOB_PUBLIC_BASE}audio/802/2.mp3` && failSecondTrack) {
      throw new TypeError("Failed to fetch");
    }
    return new Response(new Uint8Array(120), {
      status: 200,
      headers: { "content-type": "audio/mpeg" },
    });
  };

  try {
    // First attempt: fails on track 2
    await assert.rejects(
      () =>
        downloadStoryForOffline({
          db,
          storyId: 802,
          courseShort: "es-en",
        }),
      (err: unknown) =>
        err instanceof TypeError &&
        formatDownloadError(err) === "Download failed — check your connection.",
    );

    assert.equal(await db.getStory(802), undefined);
    assert.ok(await db.getCachedAudio("audio/802/1.mp3"));
    assert.equal(await db.getCachedAudio("audio/802/2.mp3"), undefined);

    // Retry attempt: track 1 must NOT be fetched again
    fetchedUrls.length = 0;
    failSecondTrack = false;

    const progressUpdates: number[] = [];
    await downloadStoryForOffline({
      db,
      storyId: 802,
      courseShort: "es-en",
      onProgress: (pct) => progressUpdates.push(pct),
    });

    assert.equal(
      fetchedUrls.includes(`${BLOB_PUBLIC_BASE}audio/802/1.mp3`),
      false,
      "already cached track 1 should be skipped on retry",
    );
    assert.equal(
      fetchedUrls.includes(`${BLOB_PUBLIC_BASE}audio/802/2.mp3`),
      true,
    );
    assert.equal(
      fetchedUrls.includes(`${BLOB_PUBLIC_BASE}audio/802/3.mp3`),
      true,
    );
    assert.equal(await db.isStoryFullyCached(802), true);
    assert.equal(progressUpdates.at(-1), 100);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("downloadStoryForOffline warms /story/:id HTML in story-pages-v7 and route-group chunks in next-static-v7", async () => {
  const db = getStoryCacheDB();
  const story = makeStory(803, ["audio/803/1.mp3"]);
  const originalFetch = globalThis.fetch;
  const prevCaches = (globalThis as Record<string, unknown>).caches;
  const fakeCaches = createFakeCacheStorage();
  (globalThis as Record<string, unknown>).caches = fakeCaches;

  const chunkUrl =
    "/_next/static/chunks/src_app_(stories)_story_%5Bstory_id%5D_page_1234.js";

  globalThis.fetch = async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === `${BLOB_PUBLIC_BASE}audio/803/1.mp3`) {
      return new Response(new Uint8Array(80), {
        status: 200,
        headers: { "content-type": "audio/mpeg" },
      });
    }
    if (url === "/story/803") {
      return new Response(
        `<!DOCTYPE html><html><head><script src="${chunkUrl}"></script></head><body>Story 803</body></html>`,
        {
          status: 200,
          headers: { "content-type": "text/html" },
        },
      );
    }
    if (url === chunkUrl) {
      return new Response("console.log('story reader chunk');", {
        status: 200,
        headers: { "content-type": "application/javascript" },
      });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  try {
    await downloadStoryForOffline({
      db,
      storyId: 803,
      courseShort: "es-en",
      storyData: story,
    });

    const storyPagesBucket = fakeCaches.buckets.get(STORY_PAGES_CACHE_NAME);
    assert.ok(
      storyPagesBucket?.has("/story/803"),
      "story HTML should be cached",
    );

    const staticBucket = fakeCaches.buckets.get(NEXT_STATIC_CACHE_NAME);
    assert.ok(
      staticBucket?.has(chunkUrl),
      "referenced Next.js story reader chunk should be cached",
    );

    await removeCachedStoryPage(803);
    assert.equal(storyPagesBucket?.has("/story/803"), false);
  } finally {
    globalThis.fetch = originalFetch;
    (globalThis as Record<string, unknown>).caches = prevCaches;
  }
});

test("downloadCourseForOffline fails on MP3 error and resumes without re-downloading completed story or MP3s", async () => {
  const db = getStoryCacheDB();
  const story1 = makeStory(901, ["audio/901/1.mp3"]);
  const story2 = makeStory(902, ["audio/902/1.mp3", "audio/902/2.mp3"]);
  const originalFetch = globalThis.fetch;
  const fetchedUrls: string[] = [];
  let failLastTrack = true;

  globalThis.fetch = async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input.toString();
    fetchedUrls.push(url);
    if (url === "/api/story/901") {
      return new Response(JSON.stringify(story1), { status: 200 });
    }
    if (url === "/api/story/902") {
      return new Response(JSON.stringify(story2), { status: 200 });
    }
    if (url === `${BLOB_PUBLIC_BASE}audio/902/2.mp3` && failLastTrack) {
      return new Response("Unavailable", { status: 503 });
    }
    return new Response(new Uint8Array(96), {
      status: 200,
      headers: { "content-type": "audio/mpeg" },
    });
  };

  try {
    await assert.rejects(
      () =>
        downloadCourseForOffline({
          db,
          courseShort: "es-en",
          storyIds: [901, 902],
        }),
      /status 503/i,
    );

    // Story 901 completed fully; Story 902 failed on track 2 so it is not yet in `stories` or `courses`
    assert.equal(await db.isStoryFullyCached(901), true);
    assert.equal(await db.getStory(902), undefined);
    assert.ok(await db.getCachedAudio("audio/902/1.mp3"));
    assert.equal(await db.getCourse("es-en"), undefined);

    // Resume course download
    fetchedUrls.length = 0;
    failLastTrack = false;

    await downloadCourseForOffline({
      db,
      courseShort: "es-en",
      storyIds: [901, 902],
    });

    assert.equal(
      fetchedUrls.includes("/api/story/901"),
      false,
      "completed story 901 JSON should not be re-fetched",
    );
    assert.equal(
      fetchedUrls.includes(`${BLOB_PUBLIC_BASE}audio/901/1.mp3`),
      false,
      "completed story 901 audio should not be re-fetched",
    );
    assert.equal(
      fetchedUrls.includes(`${BLOB_PUBLIC_BASE}audio/902/1.mp3`),
      false,
      "already cached audio/902/1.mp3 should not be re-fetched",
    );
    assert.equal(
      fetchedUrls.includes(`${BLOB_PUBLIC_BASE}audio/902/2.mp3`),
      true,
    );

    assert.equal(await db.isStoryFullyCached(902), true);
    const course = await db.getCourse("es-en");
    assert.ok(course);
    assert.equal(course.storyCount, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("fetchWithTimeout and downloadStoryForOffline abort hung requests with TimeoutError", async () => {
  const db = getStoryCacheDB();
  const story = makeStory(903, ["audio/903/slow.mp3"]);
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (
    _input: string | URL | Request,
    init?: RequestInit,
  ) => {
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        const abortErr = new DOMException(
          "The operation was aborted",
          "AbortError",
        );
        reject(abortErr);
      });
    });
  };

  try {
    await assert.rejects(
      () => fetchWithTimeout("https://example.com/hang", 35),
      (err: unknown) =>
        err instanceof Error &&
        err.name === "TimeoutError" &&
        formatDownloadError(err) ===
          "Download timed out — check your connection.",
    );

    await assert.rejects(
      () =>
        downloadStoryForOffline({
          db,
          storyId: 903,
          courseShort: "es-en",
          storyData: story,
          timeoutMs: 35,
        }),
      (err: unknown) => err instanceof Error && err.name === "TimeoutError",
    );

    assert.equal(
      await db.getStory(903),
      undefined,
      "timed-out download must not save incomplete story",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("downloadStoryForOffline completes over slow delayed connection within timeoutMs", async () => {
  const db = getStoryCacheDB();
  const story = makeStory(904, ["audio/904/1.mp3", "audio/904/2.mp3"]);
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async () => {
    await new Promise((r) => setTimeout(r, 25));
    return new Response(new Uint8Array(64), {
      status: 200,
      headers: { "content-type": "audio/mpeg" },
    });
  };

  try {
    const progressSteps: number[] = [];
    await downloadStoryForOffline({
      db,
      storyId: 904,
      courseShort: "es-en",
      storyData: story,
      timeoutMs: 500,
      onProgress: (pct) => progressSteps.push(pct),
    });

    assert.deepEqual(progressSteps, [33, 67, 100]);
    assert.equal(await db.isStoryFullyCached(904), true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("downloadStoryForOffline warms /story/:id/auto_play HTML and chunks best-effort and cleans both on remove", async () => {
  const db = getStoryCacheDB();
  const story = makeStory(805, ["audio/805/1.mp3"]);
  const originalFetch = globalThis.fetch;
  const prevCaches = (globalThis as Record<string, unknown>).caches;
  const fakeCaches = createFakeCacheStorage();
  (globalThis as Record<string, unknown>).caches = fakeCaches;

  const readerChunk =
    "/_next/static/chunks/src_app_(stories)_story_%5Bstory_id%5D_page_1111.js";
  const autoPlayChunk =
    "/_next/static/chunks/src_app_(stories)_story_%5Bstory_id%5D_auto_play_page_2222.js";

  globalThis.fetch = async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === `${BLOB_PUBLIC_BASE}audio/805/1.mp3`) {
      return new Response(new Uint8Array(64), {
        status: 200,
        headers: { "content-type": "audio/mpeg" },
      });
    }
    if (url === "/story/805") {
      return new Response(
        `<!DOCTYPE html><html><head><script src="${readerChunk}"></script></head><body>Reader</body></html>`,
        { status: 200, headers: { "content-type": "text/html" } },
      );
    }
    if (url === "/story/805/auto_play") {
      return new Response(
        `<!DOCTYPE html><html><head><script src="${autoPlayChunk}"></script></head><body>AutoPlay</body></html>`,
        { status: 200, headers: { "content-type": "text/html" } },
      );
    }
    if (url === readerChunk || url === autoPlayChunk) {
      return new Response("console.log('chunk');", {
        status: 200,
        headers: { "content-type": "application/javascript" },
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  try {
    await downloadStoryForOffline({
      db,
      storyId: 805,
      courseShort: "es-en",
      storyData: story,
    });

    const storyPagesBucket = fakeCaches.buckets.get(STORY_PAGES_CACHE_NAME);
    assert.equal(storyPagesBucket?.has("/story/805"), true);
    assert.equal(storyPagesBucket?.has("/story/805/auto_play"), true);

    const staticBucket = fakeCaches.buckets.get(NEXT_STATIC_CACHE_NAME);
    assert.equal(staticBucket?.has(readerChunk), true);
    assert.equal(staticBucket?.has(autoPlayChunk), true);

    await removeCachedStoryPage(805);
    assert.equal(storyPagesBucket?.has("/story/805"), false);
    assert.equal(storyPagesBucket?.has("/story/805/auto_play"), false);
  } finally {
    globalThis.fetch = originalFetch;
    (globalThis as Record<string, unknown>).caches = prevCaches;
  }
});

test("downloadStoryForOffline warms course page and /downloads best-effort and removeCachedCoursePage cleans course-pages-v7", async () => {
  const db = getStoryCacheDB();
  const story = makeStory(806, ["audio/806/1.mp3"]);
  const originalFetch = globalThis.fetch;
  const prevCaches = (globalThis as Record<string, unknown>).caches;
  const fakeCaches = createFakeCacheStorage();
  (globalThis as Record<string, unknown>).caches = fakeCaches;

  const readerChunk =
    "/_next/static/chunks/src_app_(stories)_story_%5Bstory_id%5D_page_3333.js";
  const courseChunk =
    "/_next/static/chunks/src_app_(stories)_(main)_%5Bcourse_id%5D_page_4444.js";
  const downloadsChunk =
    "/_next/static/chunks/src_app_(stories)_(main)_downloads_page_5555.js";

  globalThis.fetch = async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === `${BLOB_PUBLIC_BASE}audio/806/1.mp3`) {
      return new Response(new Uint8Array(64), {
        status: 200,
        headers: { "content-type": "audio/mpeg" },
      });
    }
    if (url === "/story/806") {
      return new Response(
        `<!DOCTYPE html><html><head><script src="${readerChunk}"></script></head><body>Reader</body></html>`,
        { status: 200, headers: { "content-type": "text/html" } },
      );
    }
    if (url === "/story/806/auto_play") {
      return new Response("<!DOCTYPE html><html><body>AutoPlay</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }
    if (url === "/es-en") {
      return new Response(
        `<!DOCTYPE html><html><head><script src="${courseChunk}"></script></head><body>Course es-en</body></html>`,
        { status: 200, headers: { "content-type": "text/html" } },
      );
    }
    if (url === "/downloads") {
      return new Response(
        `<!DOCTYPE html><html><head><script src="${downloadsChunk}"></script></head><body>Downloads</body></html>`,
        { status: 200, headers: { "content-type": "text/html" } },
      );
    }
    if (url === readerChunk || url === courseChunk || url === downloadsChunk) {
      return new Response("console.log('chunk');", {
        status: 200,
        headers: { "content-type": "application/javascript" },
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  try {
    await downloadStoryForOffline({
      db,
      storyId: 806,
      courseShort: "es-en",
      storyData: story,
    });

    const coursePagesBucket = fakeCaches.buckets.get(COURSE_PAGES_CACHE_NAME);
    assert.equal(coursePagesBucket?.has("/es-en"), true);

    const navPagesBucket = fakeCaches.buckets.get(NAVIGATION_PAGES_CACHE_NAME);
    assert.equal(navPagesBucket?.has("/downloads"), true);

    const staticBucket = fakeCaches.buckets.get(NEXT_STATIC_CACHE_NAME);
    assert.equal(staticBucket?.has(courseChunk), true);
    assert.equal(staticBucket?.has(downloadsChunk), true);

    await removeCachedCoursePage("es-en");
    assert.equal(coursePagesBucket?.has("/es-en"), false);
  } finally {
    globalThis.fetch = originalFetch;
    (globalThis as Record<string, unknown>).caches = prevCaches;
  }
});

test("downloadStoryForOffline warms HTTP(S) story illustrations and character avatars into illustrations-v8 while skipping broken Daniel hash", async () => {
  const db = getStoryCacheDB();
  const base = makeStory(807, ["audio/807/1.mp3"]);
  const activeIll = "https://stories-cdn.duolingo.com/image/active_807.svg";
  const gildedIll = "https://stories-cdn.duolingo.com/image/gilded_807.svg";
  const avatarIll = "https://stories-cdn.duolingo.com/image/bea_807.svg";
  const brokenDaniel =
    "https://stories-cdn.duolingo.com/image/547791b824e6c7c17c9ed30c66c8e0f1c1d3d1b7.svg";

  const storyWithIllustrations: CachedStoryData = {
    ...base,
    illustrations: {
      active: activeIll,
      gilded: gildedIll,
      locked: activeIll,
    },
    elements: [
      {
        type: "HEADER",
        illustrationUrl: activeIll,
      },
      {
        type: "LINE",
        line: {
          avatarUrl: avatarIll,
          content: { text: "Hola", audio: { url: "audio/807/1.mp3" } },
        },
      },
      {
        type: "LINE",
        line: {
          avatarUrl: brokenDaniel,
          content: { text: "Buenos días" },
        },
      },
    ],
  };

  assert.deepEqual(
    extractStoryIllustrationUrls(storyWithIllustrations).sort(),
    [activeIll, avatarIll, gildedIll].sort(),
  );

  const originalFetch = globalThis.fetch;
  const prevCaches = (globalThis as Record<string, unknown>).caches;
  const fakeCaches = createFakeCacheStorage();
  (globalThis as Record<string, unknown>).caches = fakeCaches;

  globalThis.fetch = async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === `${BLOB_PUBLIC_BASE}audio/807/1.mp3`) {
      return new Response(new Uint8Array(64), {
        status: 200,
        headers: { "content-type": "audio/mpeg" },
      });
    }
    if (url.startsWith("https://stories-cdn.duolingo.com/")) {
      return new Response("<svg xmlns='http://www.w3.org/2000/svg'/>", {
        status: 200,
        headers: { "content-type": "image/svg+xml" },
      });
    }
    return new Response("<!DOCTYPE html><html><body>Page</body></html>", {
      status: 200,
      headers: { "content-type": "text/html" },
    });
  };

  try {
    await downloadStoryForOffline({
      db,
      storyId: 807,
      courseShort: "es-en",
      storyData: storyWithIllustrations,
    });

    const illBucket = fakeCaches.buckets.get(ILLUSTRATIONS_CACHE_NAME);
    assert.equal(illBucket?.has(activeIll), true);
    assert.equal(illBucket?.has(gildedIll), true);
    assert.equal(illBucket?.has(avatarIll), true);
    assert.equal(illBucket?.has(brokenDaniel), false);
  } finally {
    globalThis.fetch = originalFetch;
    (globalThis as Record<string, unknown>).caches = prevCaches;
  }
});
