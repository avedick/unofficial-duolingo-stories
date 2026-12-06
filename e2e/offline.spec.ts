import { test, expect } from "@playwright/test";
import {
  createConsoleCollector,
  waitForServiceWorker,
  waitForDownloadState,
  getCachedStoryCount,
  getPendingQueueCount,
} from "./fixtures/sw-test-helper";

test.describe("Offline Mode — Service Worker", () => {
  test("SW registers on page load", async ({ page }) => {
    const collector = createConsoleCollector(page);
    collector.startCollecting();

    await page.goto("/");
    await expect(page.locator("body")).toBeAttached();

    const registered = await waitForServiceWorker(page);
    expect(registered).toBe(true);

    const errors = collector.getErrors();
    expect(errors.length).toBe(0);
  });

  test("No console errors during SW registration", async ({ page }) => {
    const collector = createConsoleCollector(page);
    collector.startCollecting();

    await page.goto("/");
    await waitForServiceWorker(page);

    const errors = collector.getErrors();
    expect(errors.length).toBe(0);
  });
});

test.describe("Offline Mode — Download", () => {
  test("Download course completes", async ({ page, context }) => {
    test.fixme(
      true,
      "Requires a course page with stories on the dev server",
    );

    const collector = createConsoleCollector(page);
    collector.startCollecting();

    // Navigate to a course page (e.g. Spanish)
    await page.goto("/es");
    await page.waitForLoadState("networkidle");

    // Click "Download course" button
    const downloadBtn = page.locator('button:has-text("Download course")');
    await expect(downloadBtn).toBeVisible({ timeout: 10_000 });
    await downloadBtn.click();

    // Wait for download to complete
    await waitForDownloadState(page, "button", "Course Downloaded", 30_000);

    // Verify stories were cached
    const storyCount = await getCachedStoryCount(page);
    expect(storyCount).toBeGreaterThan(0);

    const errors = collector.getErrors();
    expect(errors.length).toBe(0);
  });

  test("Download story completes individually", async ({ page }) => {
    test.fixme(
      true,
      "Requires a course page with story cards on the dev server",
    );

    const collector = createConsoleCollector(page);
    collector.startCollecting();

    await page.goto("/es");
    await page.waitForLoadState("networkidle");

    // Click "Download" on the first story
    const firstDownload = page.locator(
      'button:has-text("Download"):not(:has-text("course"))',
    );
    await expect(firstDownload.first()).toBeVisible({ timeout: 10_000 });
    await firstDownload.first().click();

    // Wait for individual story download
    await waitForDownloadState(page, "button", "Downloaded", 30_000);

    const errors = collector.getErrors();
    expect(errors.length).toBe(0);
  });

  test("Download progress updates", async ({ page }) => {
    test.fixme(
      true,
      "Requires a course with multiple stories on the dev server",
    );

    await page.goto("/es");
    await page.waitForLoadState("networkidle");

    const downloadBtn = page.locator('button:has-text("Download course")');
    await expect(downloadBtn).toBeVisible({ timeout: 10_000 });
    await downloadBtn.click();

    // Observe progress bar appearing
    const progressBar = page.locator('[role="progressbar"], div[style*="width"]');
    await expect(progressBar.first()).toBeVisible({ timeout: 5_000 });

    // Progress should reach 100%
    await waitForDownloadState(page, "button", "Course Downloaded", 60_000);
  });
});

test.describe("Offline Mode — Reading and Audio", () => {
  test("Story renders from cache offline", async ({ page, context }) => {
    test.fixme(
      true,
      "Requires a previously cached story and known story URL",
    );

    // First download a story online
    await page.goto("/es");
    await page.waitForLoadState("networkidle");

    const downloadBtn = page.locator('button:has-text("Download course")');
    await expect(downloadBtn).toBeVisible({ timeout: 10_000 });
    await downloadBtn.click();
    await waitForDownloadState(page, "button", "Course Downloaded", 30_000);

    // Get a story URL
    const storyLink = page.locator('a[href*="/story/"]');
    const storyUrl = await storyLink.first().getAttribute("href");
    expect(storyUrl).toBeTruthy();

    // Go offline
    await context.setOffline(true);

    // Navigate to the story
    await page.goto(storyUrl!);
    await page.waitForLoadState("domcontentloaded");

    // Story content should be visible
    await expect(page.locator("body")).toBeAttached();
  });

  test("Uncached story shows offline message", async ({ page, context }) => {
    test.fixme(
      true,
      "Requires a known story URL that is not cached",
    );

    // Go offline immediately
    await context.setOffline(true);

    // Navigate to a story that hasn't been cached
    await page.goto("/story/999999");
    await page.waitForLoadState("domcontentloaded");
  });

  test("Audio plays from cached data offline", async ({ page, context }) => {
    test.fixme(
      true,
      "Requires a running server with story content and audio",
    );

    const collector = createConsoleCollector(page);
    collector.startCollecting();

    // Download a story first
    await page.goto("/es");
    await page.waitForLoadState("networkidle");

    const downloadBtn = page.locator('button:has-text("Download course")');
    await expect(downloadBtn).toBeVisible({ timeout: 10_000 });
    await downloadBtn.click();
    await waitForDownloadState(page, "button", "Course Downloaded", 30_000);

    // Get a story URL
    const storyLink = page.locator('a[href*="/story/"]');
    const storyUrl = await storyLink.first().getAttribute("href");
    expect(storyUrl).toBeTruthy();

    // Go offline
    await context.setOffline(true);

    // Navigate to story
    await page.goto(storyUrl!);
    await page.waitForLoadState("domcontentloaded");

    // Try to click a play button
    const playButton = page.locator('button:has(svg), [aria-label*="play"], [aria-label*="audio"]');
    if (await playButton.first().isVisible({ timeout: 3_000 }).catch(() => false)) {
      await playButton.first().click();
      // Wait for potential audio errors
      await page.waitForTimeout(1_000);
    }

    const errors = collector.getErrors();
    expect(errors.length).toBe(0);
  });
});

test.describe("Offline Mode — Sync and Lifecycle", () => {
  test("Offline completion syncs on reconnect", async ({ page, context }) => {
    test.fixme(
      true,
      "Requires a running server with story content",
    );

    const collector = createConsoleCollector(page);
    collector.startCollecting();

    // Go to a story page
    await page.goto("/es");
    await page.waitForLoadState("networkidle");

    const storyLink = page.locator('a[href*="/story/"]');
    const storyUrl = await storyLink.first().getAttribute("href");
    expect(storyUrl).toBeTruthy();

    await page.goto(storyUrl!);
    await page.waitForLoadState("networkidle");

    // Go offline before completing
    await context.setOffline(true);

    // Complete the story (creates a pending queue entry)
    const finishBtn = page.locator(
      'button:has-text("Finish"), button:has-text("Complete")',
    );
    if (await finishBtn.isVisible({ timeout: 3_000 }).catch(() => false)) {
      await finishBtn.click();
    }

    // Verify pending queue has entries
    const pendingBefore = await getPendingQueueCount(page);
    expect(pendingBefore).toBeGreaterThan(0);

    // Go back online
    await context.setOffline(false);

    // Wait for sync to flush
    await expect
      .poll(async () => getPendingQueueCount(page), {
        timeout: 15_000,
        message: "Pending queue should drain after reconnect",
      })
      .toBe(0);

    const errors = collector.getErrors();
    expect(errors.length).toBe(0);
  });

  test("No duplicate entries after sync", async ({ page, context }) => {
    test.fixme(
      true,
      "Requires content and backend stub"
    );
    // There is no server to verify deduplication against in dev
    expect(true).toBe(true);
  });

  test("Zero console errors in full lifecycle", async ({ page, context }) => {
    test.fixme(
      true,
      "Requires a full test environment with content",
    );

    const collector = createConsoleCollector(page);
    collector.startCollecting();

    // 1. Register SW (visit homepage)
    await page.goto("/");
    await waitForServiceWorker(page);

    // 2. Navigate to course page
    await page.goto("/es");
    await page.waitForLoadState("networkidle");

    // 3. Download course
    const downloadBtn = page.locator('button:has-text("Download course")');
    if (await downloadBtn.isVisible({ timeout: 5_000 }).catch(() => false)) {
      await downloadBtn.click();
      try {
        await waitForDownloadState(page, "button", "Course Downloaded", 30_000);
      } catch {
        // download may fail in test env without backend
      }
    }

    // 4. Get story page
    const storyLink = page.locator('a[href*="/story/"]');
    const storyUrl = await storyLink.first().getAttribute("href").catch(() => null);

    // 5. Go offline
    await context.setOffline(true);

    // 6. Try reading a story
    if (storyUrl) {
      await page.goto(storyUrl);
      await page.waitForLoadState("domcontentloaded");
    }

    // 7. Go online
    await context.setOffline(false);

    // 8. Wait for potential sync
    await page.waitForTimeout(3_000);

    // Verify zero errors throughout the lifecycle
    const errors = collector.getErrors();
    expect(errors.length).toBe(0);
  });
});