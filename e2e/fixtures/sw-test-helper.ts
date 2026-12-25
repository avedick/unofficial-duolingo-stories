import type { Page } from "@playwright/test";

/**
 * Builds a valid 16-bit mono 8000 Hz RIFF/WAVE PCM silence buffer (0.05s) so
 * Chromium's HTMLAudioElement decodes cached `blob:` audio without media errors.
 */
export function createValidSilenceWavBuffer(numSamples = 400): Buffer {
  const sampleRate = 8_000;
  const numChannels = 1;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const dataSize = numSamples * numChannels * bytesPerSample;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16); // PCM fmt chunk size
  buf.writeUInt16LE(1, 20); // AudioFormat = 1 (PCM)
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * numChannels * bytesPerSample, 28);
  buf.writeUInt16LE(numChannels * bytesPerSample, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataSize, 40);

  return buf;
}

/**
 * Helper to collect console messages and uncaught page errors during a test.
 * Call `startCollecting()` before navigation/actions, then `getErrors()`.
 */
export function createConsoleCollector(page: Page) {
  const entries: { type: string; text: string }[] = [];

  const consoleHandler = (msg: { type: () => string; text: () => string }) => {
    entries.push({ type: msg.type(), text: msg.text() });
  };

  const pageErrorHandler = (err: Error) => {
    entries.push({
      type: "exception",
      text: err?.stack || err?.message || String(err),
    });
  };

  return {
    startCollecting() {
      page.on("console", consoleHandler);
      page.on("pageerror", pageErrorHandler);
    },
    getConsoleEntries() {
      return [...entries];
    },
    getErrors() {
      return entries.filter(
        (e) =>
          (e.type === "error" || e.type === "exception") &&
          !e.text.includes("An empty string") &&
          !e.text.includes("/_next/hmr") &&
          !(
            e.text.includes("WebSocket connection to 'wss://") &&
            e.text.includes("ERR_INTERNET_DISCONNECTED")
          ),
      );
    },
    getWarnings() {
      return entries.filter((e) => e.type === "warning");
    },
    stopCollecting() {
      page.off("console", consoleHandler);
      page.off("pageerror", pageErrorHandler);
    },
    hasErrors() {
      return this.getErrors().length > 0;
    },
  };
}

/**
 * Hook console and pageerror events on the page to print errors immediately
 * to stdout so failures are easier to debug.
 */
export function logConsoleErrors(page: Page): void {
  page.on("console", (msg) => {
    if (msg.type() === "error" || msg.type() === "exception") {
      console.log("[BROWSER ERROR]", msg.text());
    }
  });
  page.on("pageerror", (err) => {
    console.log("[PAGE ERROR]", err);
  });
}

/**
 * Installs an init-script spy on `HTMLMediaElement.prototype.play` so tests
 * can assert real `<audio>` playback invocations and inspect `src` (`blob:` URLs).
 */
export async function installAudioPlaySpy(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const win = window as Window & { __playedAudioUrls?: string[] };
    win.__playedAudioUrls = [];
    const origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      // When `audio.src = "blob:..."` is followed synchronously by `load(); play()`,
      // `this.src` already holds the active `blob:` URL while `this.currentSrc` still
      // reflects the previous `<source>` URL until the async resource-selection task runs.
      const current = this.src || this.currentSrc || "";
      win.__playedAudioUrls?.push(current);
      return origPlay.call(this);
    };
  });
}

export async function getPlayedAudioUrls(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const win = window as Window & { __playedAudioUrls?: string[] };
    return Array.isArray(win.__playedAudioUrls) ? [...win.__playedAudioUrls] : [];
  });
}

/**
 * Helper to check SW registration.
 */
export async function waitForServiceWorker(
  page: Page,
  timeoutMs = 10_000,
): Promise<boolean> {
  try {
    await page.waitForFunction(
      () => Boolean(navigator.serviceWorker?.controller),
      { timeout: timeoutMs },
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Helper to wait for a button with the given text to appear on the page.
 */
export async function waitForDownloadState(
  page: Page,
  buttonSelector: string,
  expectedText: string,
  timeoutMs = 15_000,
): Promise<void> {
  await page.waitForFunction(
    ({ selector, text }: { selector: string; text: string }) => {
      const buttons = document.querySelectorAll(selector);
      return Array.from(buttons).some(
        (btn) =>
          btn?.textContent?.trim().toLowerCase().includes(text.toLowerCase()),
      );
    },
    { selector: buttonSelector, text: expectedText },
    { timeout: timeoutMs },
  );
}

/**
 * Helper to check IndexedDB story cache via SW message.
 */
export async function getCachedStoryCount(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const sw = navigator.serviceWorker?.controller;
    if (!sw) return 0;
    return new Promise<number>((resolve) => {
      const handler = (event: MessageEvent) => {
        if (event.data?.type === "cached-story-count") {
          navigator.serviceWorker.removeEventListener("message", handler);
          resolve(event.data.count as number);
        }
      };
      navigator.serviceWorker.addEventListener("message", handler);
      sw.postMessage({ type: "get-cached-story-count" });
      setTimeout(() => resolve(0), 3_000);
    });
  });
}

/**
 * Helper to check IndexedDB pending queue count via SW message.
 */
export async function getPendingQueueCount(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const sw = navigator.serviceWorker?.controller;
    if (!sw) return 0;
    return new Promise<number>((resolve) => {
      const handler = (event: MessageEvent) => {
        if (event.data?.type === "pending-queue-count") {
          navigator.serviceWorker.removeEventListener("message", handler);
          resolve(event.data.count as number);
        }
      };
      navigator.serviceWorker.addEventListener("message", handler);
      sw.postMessage({ type: "get-pending-queue-count" });
      setTimeout(() => resolve(0), 3_000);
    });
  });
}

/**
 * Deterministic story data matching `CachedStoryData`, including real voice
 * audio URLs and an interactive MULTIPLE_CHOICE challenge.
 */
export function makeSampleStoryData(storyId: number, courseShort: string) {
  const ill =
    "https://stories-cdn.duolingo.com/image/e1d2c08f443668d8f99ef3d26f1d04b70d187ab3.svg";
  const avatar1 =
    "https://stories-cdn.duolingo.com/image/f118359885a5dc9babe4808c746e1c15ea9cd6f4.svg";
  const avatar2 =
    "https://stories-cdn.duolingo.com/image/547791b824e6c7c17c9ed30c66c8e0f1c1d3d1b7.svg";
  const headerAudio =
    storyId === 100000 ? "audio/43/2a532e34.mp3" : "audio/989/9a5413ae.mp3";
  const line1Audio =
    storyId === 100000 ? "audio/43/2c75faa2.mp3" : "audio/6252/510799dc.mp3";
  const line2Audio =
    storyId === 100000 ? "audio/43/ab6157c8.mp3" : "audio/6252/7a0ca48a.mp3";

  return {
    id: storyId,
    set_id: 1,
    course_id: 1,
    from_language: "test-en",
    from_language_id: 2,
    from_language_long: "Test English",
    from_language_rtl: false,
    from_language_name: storyId === 100000 ? "Morning Coffee" : "Test Story",
    image: "e1d2c08f443668d8f99ef3d26f1d04b70d187ab3",
    learning_language: "test-es",
    learning_language_long: "Test Spanish",
    learning_language_rtl: false,
    public: true,
    course_short: courseShort,
    course_tags: [],
    elements: [
      {
        type: "HEADER",
        title: "Test Story",
        lang: "test-es",
        illustrationUrl: ill,
        learningLanguageTitleContent: {
          text: "¡Buenos días! (Test Story)",
          hints: ["Good morning!", "Test Story"],
          hintMap: [
            { hintIndex: 0, rangeFrom: 0, rangeTo: 12 },
            { hintIndex: 1, rangeFrom: 14, rangeTo: 25 },
          ],
          audio: { url: headerAudio, keypoints: [] },
        },
        audio: { url: headerAudio, keypoints: [] },
        trackingProperties: { line_index: 0 },
      },
      {
        type: "LINE",
        lang: "test-es",
        line: {
          type: "CHARACTER",
          characterId: 1,
          characterName: "Speaker1",
          avatarUrl: avatar1,
          content: {
            text: "¡Hola! ¿Dónde están mis llaves?",
            hints: ["Hello", "Where are", "my keys"],
            hintMap: [
              { hintIndex: 0, rangeFrom: 0, rangeTo: 5 },
              { hintIndex: 1, rangeFrom: 7, rangeTo: 18 },
              { hintIndex: 2, rangeFrom: 20, rangeTo: 29 },
            ],
            audio: { url: line1Audio, keypoints: [] },
          },
        },
        trackingProperties: { line_index: 1 },
      },
      {
        type: "LINE",
        lang: "test-es",
        line: {
          type: "CHARACTER",
          characterId: 2,
          characterName: "Speaker2",
          avatarUrl: avatar2,
          content: {
            text: "Tus llaves están aquí en la mesa.",
            hints: ["Your keys", "are here", "on the table"],
            hintMap: [],
            audio: { url: line2Audio, keypoints: [] },
          },
        },
        trackingProperties: { line_index: 2 },
      },
      {
        type: "MULTIPLE_CHOICE",
        lang: "test-en",
        question: { text: "Where were the keys?", hintMap: [] },
        answers: ["On the table.", "Inside the car."],
        correctAnswerIndex: 0,
        trackingProperties: {
          line_index: 3,
          challenge_type: "multiple-choice",
        },
      },
    ],
    illustrations: {
      gilded: ill,
      active: ill,
      locked: ill,
    },
  };
}

/**
 * Intercept `/api/story/:id` so story downloads receive deterministic JSON
 * with voice audio tracks and challenges for whichever story ID is requested.
 */
export async function mockStoryApiRoute(
  page: Page,
  defaultStoryId = 99999,
  courseShort = "test-es-test-en",
): Promise<void> {
  await page.context().route("**/api/story/**", (route) => {
    const url = new URL(route.request().url());
    const idMatch = url.pathname.match(/\/api\/story\/(\d+)/);
    const id = idMatch ? Number(idMatch[1]) : defaultStoryId;
    const storyData = makeSampleStoryData(id, courseShort);
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(storyData),
    });
  });
}

/**
 * Navigate to the root page, ensure the Service Worker is registered and active,
 * so offline-mode navigations don't fail with ERR_INTERNET_DISCONNECTED.
 */
export async function ensureServiceWorkerActive(
  page: Page,
  timeoutMs = 15_000,
): Promise<boolean> {
  try {
    const active = await page.evaluate(
      () => Boolean(navigator.serviceWorker?.controller),
    );
    if (active) return true;
  } catch {
    // navigator.serviceWorker not available yet
  }

  const deadline = Date.now() + timeoutMs;

  await page.goto("/", { timeout: Math.min(timeoutMs, 10_000) });
  await page.waitForLoadState("networkidle", {
    timeout: Math.min(timeoutMs, 10_000),
  });

  try {
    await page.waitForFunction(
      () => Boolean(navigator.serviceWorker?.controller),
      { timeout: Math.max(1, deadline - Date.now()) },
    );
    return true;
  } catch {
    try {
      await page.reload({ timeout: Math.min(timeoutMs, 10_000) });
      await page.waitForLoadState("networkidle", {
        timeout: Math.min(timeoutMs, 10_000),
      });
      await page.waitForFunction(
        () => Boolean(navigator.serviceWorker?.controller),
        { timeout: Math.max(1, deadline - Date.now()) },
      );
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Mock external CDN routes (Vercel Blob audio, Duolingo illustrations,
 * CloudFront speaker icons) and `/api/story/*` with valid playable assets.
 */
export async function mockExternalRoutes(page: Page): Promise<void> {
  const ctx = page.context();
  const silenceWav = createValidSilenceWavBuffer();
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#eee"/></svg>';

  await ctx.route("**/*.vercel-storage.com/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith(".mp3") || url.pathname.endsWith(".wav")) {
      return route.fulfill({
        status: 200,
        contentType: "audio/wav",
        body: silenceWav,
      });
    }
    return route.fulfill({ status: 200, contentType: "text/plain", body: "" });
  });

  await ctx.route("**://stories-cdn.duolingo.com/**", (route) => {
    if (route.request().url().includes(".svg")) {
      return route.fulfill({
        status: 200,
        contentType: "image/svg+xml",
        body: Buffer.from(svg),
      });
    }
    return route.fulfill({ status: 200, contentType: "text/plain", body: "" });
  });

  await ctx.route("**://d35aaqx5ub95lt.cloudfront.net/**", (route) => {
    return route.fulfill({
      status: 200,
      contentType: "image/svg+xml",
      body: Buffer.from(svg),
    });
  });

  await mockStoryApiRoute(page);
}

/**
 * Pre-seed IndexedDB with a story + cached audio buffers when testing scenarios
 * that start from an already-populated IndexedDB state.
 */
export async function seedStoryInIndexedDB(
  page: Page,
  storyId = 99999,
  courseShort = "test-es-test-en",
): Promise<void> {
  const storyData = makeSampleStoryData(storyId, courseShort);
  const wavBytes = Array.from(createValidSilenceWavBuffer());
  const audioKeys =
    storyId === 100000
      ? [
          "audio/43/2a532e34.mp3",
          "audio/43/2c75faa2.mp3",
          "audio/43/ab6157c8.mp3",
        ]
      : [
          "audio/989/9a5413ae.mp3",
          "audio/6252/510799dc.mp3",
          "audio/6252/7a0ca48a.mp3",
        ];

  await page.addInitScript(
    ({
      data,
    }: {
      data: {
        storyId: number;
        courseShort: string;
        storyData: unknown;
        wavBytes: number[];
        audioKeys: string[];
      };
    }) => {
      const openReq = indexedDB.open("duostories-offline", 1);
      openReq.onupgradeneeded = () => {
        const db = openReq.result;
        if (!db.objectStoreNames.contains("stories")) {
          const s = db.createObjectStore("stories", { keyPath: "storyId" });
          s.createIndex("by_course", "course_short");
        }
        if (!db.objectStoreNames.contains("audio")) {
          db.createObjectStore("audio", { keyPath: "url" });
        }
        if (!db.objectStoreNames.contains("illustrations")) {
          db.createObjectStore("illustrations", { keyPath: "url" });
        }
        if (!db.objectStoreNames.contains("progress")) {
          db.createObjectStore("progress", { keyPath: "courseShort" });
        }
        if (!db.objectStoreNames.contains("pendingQueue")) {
          const q = db.createObjectStore("pendingQueue", {
            keyPath: "id",
            autoIncrement: true,
          });
          q.createIndex("by_created", "createdAt");
        }
        if (!db.objectStoreNames.contains("courses")) {
          db.createObjectStore("courses", { keyPath: "courseShort" });
        }
      };
      openReq.onsuccess = () => {
        const db = openReq.result;
        if (
          db.objectStoreNames.contains("stories") &&
          db.objectStoreNames.contains("audio")
        ) {
          const tx = db.transaction(["stories", "audio"], "readwrite");
          tx.objectStore("stories").put({
            storyId: data.storyId,
            data: data.storyData,
            lastFetched: Date.now(),
            size_bytes: JSON.stringify(data.storyData).length,
            course_short: data.courseShort,
            compressed: false,
          });
          const audioBuffer = new Uint8Array(data.wavBytes).buffer;
          for (const key of data.audioKeys) {
            tx.objectStore("audio").put({
              url: key,
              blob: audioBuffer,
              contentType: "audio/wav",
              size_bytes: audioBuffer.byteLength,
              cachedAt: Date.now(),
            });
          }
          tx.oncomplete = () => db.close();
          tx.onerror = () => db.close();
        } else {
          db.close();
        }
      };
      openReq.onerror = () => {};
    },
    { data: { storyId, courseShort, storyData, wavBytes, audioKeys } },
  );
}

export async function unregisterSW(page: Page): Promise<void> {
  await page.evaluate(() => {
    return navigator.serviceWorker
      ?.getRegistrations()
      .then((regs) => Promise.all(regs.map((r) => r.unregister())));
  });
}

export async function clearIndexedDB(page: Page): Promise<void> {
  await page
    .evaluate(() => {
      return new Promise<void>((resolve, reject) => {
        const req = indexedDB.open("duostories-offline", 1);
        req.onsuccess = () => {
          const db = req.result;
          const storeNames = [...db.objectStoreNames];
          if (storeNames.length === 0) {
            db.close();
            resolve();
            return;
          }
          const tx = db.transaction(storeNames, "readwrite");
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error);
          };
          for (const name of storeNames) {
            tx.objectStore(name).clear();
          }
        };
        req.onerror = () => reject(req.error);
      });
    })
    .catch(() => {});
}

export async function enqueueOfflineCompletion(
  page: Page,
  storyId: number,
): Promise<void> {
  await page.evaluate(async (sid) => {
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open("duostories-offline", 1);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(["pendingQueue"], "readwrite");
        tx.objectStore("pendingQueue").add({
          type: "completion",
          payload: { storyId: sid, time: Date.now() },
          createdAt: Date.now(),
          retries: 0,
        });
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error);
        };
      };
      req.onerror = () => reject(req.error);
    });
  }, storyId);
}
