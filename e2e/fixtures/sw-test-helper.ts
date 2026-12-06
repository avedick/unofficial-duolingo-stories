import { test as base } from "@playwright/test";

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
        (e) => e.type === "error" || e.type === "exception",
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
 * Helper to check SW registration.
 */
export async function waitForServiceWorker(
  page: import("@playwright/test").Page,
  timeoutMs = 10_000,
): Promise<boolean> {
  try {
    await page.waitForFunction(
      () => navigator.serviceWorker?.controller !== null,
      { timeout: timeoutMs },
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Helper to wait for a download button to reach a specific state.
 */
export async function waitForDownloadState(
  page: import("@playwright/test").Page,
  buttonSelector: string,
  expectedText: string,
  timeoutMs = 15_000,
): Promise<void> {
  await page.waitForFunction(
    ({ selector, text }: { selector: string; text: string }) => {
      const btn = document.querySelector(selector);
      return btn?.textContent?.trim().toLowerCase().includes(text.toLowerCase());
    },
    { selector: buttonSelector, text: expectedText },
    { timeout: timeoutMs },
  );
}

/**
 * Helper to check IndexedDB story cache.
 */
export async function getCachedStoryCount(
  page: import("@playwright/test").Page,
): Promise<number> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("duostories-offline", 1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction("stories", "readonly");
    const store = tx.objectStore("stories");
    const count = await new Promise<number>((resolve, reject) => {
      const req = store.count();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return count;
  });
}

/**
 * Helper to check IndexedDB pending queue count.
 */
export async function getPendingQueueCount(
  page: import("@playwright/test").Page,
): Promise<number> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("duostories-offline", 1);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction("pendingQueue", "readonly");
    const store = tx.objectStore("pendingQueue");
    const count = await new Promise<number>((resolve, reject) => {
      const req = store.count();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return count;
  });
}