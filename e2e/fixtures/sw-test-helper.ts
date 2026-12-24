import { test as base, type Page } from "@playwright/test";

/**
 * Helper to collect console messages during a test.
 * Call `startCollecting()` before the navigation/actions,
 * then call `getConsoleEntries()` to retrieve collected messages.
 */
export function createConsoleCollector(page: import("@playwright/test").Page) {
  const entries: { type: string; text: string }[] = [];

  const handler = (msg: { type: string; text: () => string }) => {
    entries.push({ type: msg.type(), text: msg.text() });
  };

  return {
    startCollecting() {
      page.on("console", handler);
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
      page.off("console", handler);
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
export function logConsoleErrors(page: import("@playwright/test").Page): void {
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
 * Helper to check SW registration.
 */
export async function waitForServiceWorker(
  page: import("@playwright/test").Page,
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
 * Uses querySelectorAll so the first matching button is found regardless
 * of other buttons earlier in the DOM.
 */
export async function waitForDownloadState(
  page: import("@playwright/test").Page,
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
 * Fallback: returns 0 if SW not available.
 */
export async function getCachedStoryCount(
  page: import("@playwright/test").Page,
): Promise<number> {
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
 * Fallback: returns 0 if SW not available.
 */
export async function getPendingQueueCount(
  page: import("@playwright/test").Page,
): Promise<number> {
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
 * Deterministic story data matching the CachedStoryData shape.
 * Returned by mockStoryApiRoute when the Download button fetches `/api/story/:id`.
 */
function makeSampleStoryData(
  storyId: number,
  courseShort: string,
) {
  return {
    id: storyId,
    set_id: 1,
    course_id: 1,
    from_language: "test-en",
    from_language_id: 2,
    from_language_long: "Test English",
    from_language_rtl: false,
    from_language_name: "Test Story",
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
        learningLanguageTitleContent: { text: "Test Story", hintMap: [] },
        illustrationUrl: "",
        trackingProperties: { line_index: 0 },
      },
      {
        type: "LINE",
        lang: "test-es",
        line: {
          characterId: 1,
          characterName: "Speaker1",
          content: { text: "Hola", hints: "Hello", hintMap: "" },
        },
        trackingProperties: { line_index: 1 },
      },
    ],
    illustrations: {
      gilded:
        "https://stories-cdn.duolingo.com/image/e1d2c08f443668d8f99ef3d26f1d04b70d187ab3.svg",
      active:
        "https://stories-cdn.duolingo.com/image/e1d2c08f443668d8f99ef3d26f1d04b70d187ab3.svg",
      locked:
        "https://stories-cdn.duolingo.com/image/e1d2c08f443668d8f99ef3d26f1d04b70d187ab3.svg",
    },
  };
}

/**
 * Intercept `/api/story/:id` so single-story downloads get deterministic data
 * without hitting the real Convex backend.
 */
export async function mockStoryApiRoute(
  page: Page,
  storyId = 99999,
  courseShort = "test-es-test-en",
): Promise<void> {
  const storyData = makeSampleStoryData(storyId, courseShort);
  const jsonBody = JSON.stringify(storyData);
  // Use a glob pattern that matches any URL containing /api/story/
  await page.route("**/api/story/**", (route) => {
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: jsonBody,
    });
  });
}

/**
 * Navigate to the root page, ensure the Service Worker is registered and active,
 * so offline-mode navigations don't fail with ERR_INTERNET_DISCONNECTED.
 *
 * The SW is registered via the root layout's ServiceWorkerRegistration component.
 * This helper waits for navigator.serviceWorker.controller to be non-null,
 * reloading once if the first load didn't trigger registration.
 */
export async function ensureServiceWorkerActive(
  page: Page,
  timeoutMs = 15_000,
): Promise<boolean> {
  // Quick check — perhaps the SW is already controlling this page
  try {
    const active = await page.evaluate(
      () => Boolean(navigator.serviceWorker?.controller),
    );
    if (active) return true;
  } catch {
    // navigator.serviceWorker not available yet
  }

  const deadline = Date.now() + timeoutMs;

  // First attempt: navigate to homepage to trigger registration
  await page.goto("/", { timeout: Math.min(timeoutMs, 10_000) });
  await page.waitForLoadState("networkidle", { timeout: Math.min(timeoutMs, 10_000) });

  try {
    await page.waitForFunction(
      () => Boolean(navigator.serviceWorker?.controller),
      { timeout: Math.max(1, deadline - Date.now()) },
    );
    return true;
  } catch {
    // Registration may not have fired; reload and retry
    try {
      await page.reload({ timeout: Math.min(timeoutMs, 10_000) });
      await page.waitForLoadState("networkidle", { timeout: Math.min(timeoutMs, 10_000) });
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
 * Mock page.route interceptors so external resources needed by the offline
 * tests return deterministic responses without hitting real servers.
 *
 * Also intercepts the story API route so Download buttons can complete.
 */
export async function mockExternalRoutes(page: Page): Promise<void> {
  const silenceBuffer = Buffer.from(
    "RIFF----WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x44\xac\x00\x00\x88\x58\x01\x00\x02\x00\x10\x00data----",
  );
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#eee"/></svg>';

  // Audio from *.vercel-storage.com → silent WAV
  await page.route("**/*.vercel-storage.com/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith(".mp3") || url.pathname.endsWith(".wav")) {
      return route.fulfill({
        status: 200,
        contentType: "audio/wav",
        body: silenceBuffer,
      });
    }
    return route.fulfill({ status: 200, contentType: "text/plain", body: "" });
  });

  // Illustrations from stories-cdn.duolingo.com → placeholder SVG
  await page.route("**://stories-cdn.duolingo.com/**", (route) => {
    if (route.request().url().includes(".svg")) {
      return route.fulfill({
        status: 200,
        contentType: "image/svg+xml",
        body: Buffer.from(svg),
      });
    }
    return route.fulfill({ status: 200, contentType: "text/plain", body: "" });
  });

  // Story API route → deterministic JSON so downloads don't hit Convex
  await mockStoryApiRoute(page);

  // Convex HTTP WebSocket fallback – only needed if the page somehow falls
  // back to HTTP polling; the real WS connection goes to the dev deployment.
}

/**
 * Pre-seed the offline IndexedDB with a test story so download buttons and
 * the offline reader can operate without fetching real data.
 *
 * Uses addInitScript so the seeding runs before the page's JavaScript
 * (including the SW registration).  Then navigates the page and waits for
 * the seed to complete.
 *
 * The shape matches `CachedStoryData` from `src/lib/offline/db.ts`.
 */
export async function seedStoryInIndexedDB(
  page: Page,
  storyId = 99999,
  courseShort = "test-es-test-en",
): Promise<void> {
  const storyData = {
    id: storyId,
    set_id: 1,
    course_id: 1,
    from_language: "test-en",
    from_language_id: 2,
    from_language_long: "Test English",
    from_language_rtl: false,
    from_language_name: "Test Story",
    image: "e1d2c08f443668d8f99ef3d26f1d04b70d187ab3",
    learning_language: "test-es",
    learning_language_long: "Test Spanish",
    learning_language_rtl: false,
    public: true,
    course_short: courseShort,
    course_tags: [],
    elements: [
      { type: "HEADER", title: "Test Story", lang: "test-es", learningLanguageTitleContent: { text: "Test Story", hintMap: [] }, illustrationUrl: "", trackingProperties: { line_index: 0 } },
      { type: "LINE", lang: "test-es", line: { characterId: 1, characterName: "Speaker1", content: { text: "Hola", hints: "Hello", hintMap: "" } }, trackingProperties: { line_index: 1 } },
    ],
    illustrations: {
      gilded: "https://stories-cdn.duolingo.com/image/e1d2c08f443668d8f99ef3d26f1d04b70d187ab3.svg",
      active: "https://stories-cdn.duolingo.com/image/e1d2c08f443668d8f99ef3d26f1d04b70d187ab3.svg",
      locked: "https://stories-cdn.duolingo.com/image/e1d2c08f443668d8f99ef3d26f1d04b70d187ab3.svg",
    },
  };

  // Use addInitScript to seed IndexedDB before any page JS runs.
  // This avoids the "access denied" error that happens after the SW claims the page.
  // NOTE: we only seed the "stories" store, NOT "courses" or "progress", so that
  // DownloadCourseButton shows "Download course" (not "Course Downloaded") — the
  // button checks db.getCourse() to decide the label.
  await page.addInitScript(
    ({ data }: { data: { storyId: number; courseShort: string; storyData: unknown } }) => {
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
        if (!db.objectStoreNames.contains("progress")) {
          db.createObjectStore("progress", { keyPath: "courseShort" });
        }
        if (!db.objectStoreNames.contains("pendingQueue")) {
          const q = db.createObjectStore("pendingQueue", { keyPath: "id", autoIncrement: true });
          q.createIndex("by_created", "createdAt");
        }
        if (!db.objectStoreNames.contains("courses")) {
          db.createObjectStore("courses", { keyPath: "courseShort" });
        }
      };
      openReq.onsuccess = () => {
        const db = openReq.result;
        if (db.objectStoreNames.contains("stories")) {
          const tx = db.transaction(["stories"], "readwrite");
          tx.objectStore("stories").put({
            storyId: data.storyId,
            data: data.storyData,
            lastFetched: Date.now(),
            size_bytes: JSON.stringify(data.storyData).length,
            course_short: data.courseShort,
            compressed: false,
          });
          tx.oncomplete = () => db.close();
          tx.onerror = () => db.close();
        } else {
          db.close();
        }
      };
      openReq.onerror = () => {};
    },
    { data: { storyId, courseShort, storyData } },
  );
}

/**
 * Unregister all Service Workers so IndexedDB access is not blocked by
 * an active SW claim. Must be called after navigating to a controlled page.
 */
export async function unregisterSW(page: Page): Promise<void> {
  await page.evaluate(() => {
    return navigator.serviceWorker?.getRegistrations().then((regs) =>
      Promise.all(regs.map((r) => r.unregister())),
    );
  });
}

/**
 * Clear the offline IndexedDB stores so tests don't leak state.
 * Must be called AFTER unregisterSW when the SW no longer claims the page.
 */
export async function clearIndexedDB(page: Page): Promise<void> {
  await page.evaluate(() => {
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
  }).catch(() => {
    // If still denied, the SW may still be controlling; skip silently.
  });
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
