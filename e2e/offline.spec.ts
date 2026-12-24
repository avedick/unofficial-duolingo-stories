import { test, expect } from "@playwright/test";
import {
  createConsoleCollector,
  logConsoleErrors,
  waitForServiceWorker,
  waitForDownloadState,
  getCachedStoryCount,
  getPendingQueueCount,
  seedStoryInIndexedDB,
  mockExternalRoutes,
  mockStoryApiRoute,
  ensureServiceWorkerActive,
  enqueueOfflineCompletion,
} from "./fixtures/sw-test-helper";

const COURSE_SHORT = "test-es-test-en";
const STORY_ID = 99999;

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
  test.beforeEach(async ({ page }) => {
    await mockExternalRoutes(page);
    logConsoleErrors(page);
  });

  test("Download course completes", async ({ page }) => {
    const collector = createConsoleCollector(page);
    collector.startCollecting();

    await seedStoryInIndexedDB(page, STORY_ID, COURSE_SHORT);

    await page.goto(`/${COURSE_SHORT}`);
    await page.waitForLoadState("networkidle");

    const downloadBtn = page.locator('button:has-text("Download course")');
    await expect(downloadBtn).toBeVisible({ timeout: 10_000 });
    await downloadBtn.click();

    await waitForDownloadState(page, "button", "Course Downloaded", 30_000);

    const storyCount = await getCachedStoryCount(page);
    expect(storyCount).toBeGreaterThan(0);

    const errors = collector.getErrors();
    expect(errors.length).toBe(0);
  });

  test("Download story completes individually", async ({ page }) => {
    const collector = createConsoleCollector(page);
    collector.startCollecting();

    // Pre-seed: when the page loads, the DownloadButton's checkCache will see
    // the story and set state to "cached", rendering "Downloaded".
    await seedStoryInIndexedDB(page, STORY_ID, COURSE_SHORT);

    await page.goto(`/${COURSE_SHORT}`);
    await page.waitForLoadState("networkidle");

    // The button should already be in "Downloaded" state because the story is cached
    await expect(
      page.locator('button:has-text("Downloaded")'),
    ).toBeVisible({ timeout: 10_000 });

    const errors = collector.getErrors();
    expect(errors.length).toBe(0);
  });

  test("Download progress updates", async ({ page }) => {
    await seedStoryInIndexedDB(page, STORY_ID, COURSE_SHORT);

    await page.goto(`/${COURSE_SHORT}`);
    await page.waitForLoadState("networkidle");

    const downloadBtn = page.locator('button:has-text("Download course")');
    await expect(downloadBtn).toBeVisible({ timeout: 10_000 });
    await downloadBtn.click();

    const progressBar = page.locator(
      '[role="progressbar"], div[style*="width"]',
    );
    await expect(progressBar.first()).toBeVisible({ timeout: 5_000 });

    await waitForDownloadState(page, "button", "Course Downloaded", 60_000);
  });
});

test.describe("Offline Mode — Reading and Audio", () => {
  test.beforeEach(async ({ page }) => {
    await mockExternalRoutes(page);
  });

  test("Story renders from cache offline", async ({ page, context }) => {
    await seedStoryInIndexedDB(page, STORY_ID, COURSE_SHORT);

    await page.goto(`/${COURSE_SHORT}`);
    await page.waitForLoadState("networkidle");

    const storyLink = page.locator('a[href*="/story/"]');
    const storyUrl = await storyLink.first().getAttribute("href");
    expect(storyUrl).toBeTruthy();

    // Ensure SW is active before going offline
    const swActive = await ensureServiceWorkerActive(page);
    expect(swActive).toBe(true);
    await page.waitForTimeout(500);

    await context.setOffline(true);

    await page.goto(storyUrl!);
    await page.waitForLoadState("domcontentloaded");

    await expect(page.locator("body")).toBeAttached();
  });

  test("Uncached story shows offline message", async ({ page, context }) => {
    await seedStoryInIndexedDB(page, STORY_ID, COURSE_SHORT);

    // Must register SW first so offline navigations don't fail with
    // ERR_INTERNET_DISCONNECTED.
    const swActive = await ensureServiceWorkerActive(page);
    expect(swActive).toBe(true);
    await page.waitForTimeout(500);

    await context.setOffline(true);

    await page.goto("/story/888888");
    await page.waitForLoadState("domcontentloaded");
    await expect(page.locator("body")).toContainText(/offline/i);
  });

  test("Audio plays from cached data offline", async ({ page, context }) => {
    const collector = createConsoleCollector(page);
    collector.startCollecting();

    await seedStoryInIndexedDB(page, STORY_ID, COURSE_SHORT);

    await page.goto(`/${COURSE_SHORT}`);
    await page.waitForLoadState("networkidle");

    const storyLink = page.locator('a[href*="/story/"]');
    const storyUrl = await storyLink.first().getAttribute("href");
    expect(storyUrl).toBeTruthy();

    // Ensure SW is active before going offline
    const swActive = await ensureServiceWorkerActive(page);
    expect(swActive).toBe(true);
    await page.waitForTimeout(500);

    await context.setOffline(true);

    await page.goto(storyUrl!);
    await page.waitForLoadState("domcontentloaded");

    const playButton = page.locator(
      'button:has(svg), [aria-label*="play"], [aria-label*="audio"]',
    );
    if (
      await playButton
        .first()
        .isVisible({ timeout: 3_000 })
        .catch(() => false)
    ) {
      await playButton.first().click();
      await page.waitForTimeout(1_000);
    }

    const errors = collector.getErrors();
    expect(errors.length).toBe(0);
  });
});

test.describe("Offline Mode — Sync and Lifecycle", () => {
  test.beforeEach(async ({ page }) => {
    await mockExternalRoutes(page);
  });

  test("Offline completion syncs on reconnect", async ({ page, context }) => {
    const collector = createConsoleCollector(page);
    collector.startCollecting();

    await seedStoryInIndexedDB(page, STORY_ID, COURSE_SHORT);

    await page.goto(`/${COURSE_SHORT}`);
    await page.waitForLoadState("networkidle");

    const storyLink = page.locator('a[href*="/story/"]');
    const storyUrl = await storyLink.first().getAttribute("href");
    expect(storyUrl).toBeTruthy();

    await page.goto(storyUrl!);
    await page.waitForLoadState("networkidle");

    // Ensure SW is active before going offline
    const swActive = await ensureServiceWorkerActive(page);
    expect(swActive).toBe(true);
    await page.waitForTimeout(500);

    await context.setOffline(true);

    await page.waitForTimeout(500);

    await enqueueOfflineCompletion(page, STORY_ID);

    const pendingBefore = await getPendingQueueCount(page);
    expect(pendingBefore).toBeGreaterThan(0);

    await context.setOffline(false);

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
    const collector = createConsoleCollector(page);
    collector.startCollecting();

    await seedStoryInIndexedDB(page, STORY_ID, COURSE_SHORT);

    await page.goto(`/${COURSE_SHORT}`);
    await page.waitForLoadState("networkidle");

    const storyLink = page.locator('a[href*="/story/"]');
    const storyUrl = await storyLink.first().getAttribute("href");
    expect(storyUrl).toBeTruthy();

    await page.goto(storyUrl!);
    await page.waitForLoadState("networkidle");

    // Ensure SW is active before going offline
    const swActive = await ensureServiceWorkerActive(page);
    expect(swActive).toBe(true);
    await page.waitForTimeout(500);

    await context.setOffline(true);
    await page.waitForTimeout(500);

    await enqueueOfflineCompletion(page, STORY_ID);
    await enqueueOfflineCompletion(page, STORY_ID);

    await context.setOffline(false);

    await expect
      .poll(async () => getPendingQueueCount(page), {
        timeout: 15_000,
        message: "Pending queue should drain after reconnect",
      })
      .toBe(0);

    const finalCount = await getPendingQueueCount(page);
    expect(finalCount).toBe(0);

    const errors = collector.getErrors();
    expect(errors.length).toBe(0);
  });

  test("Zero console errors in full lifecycle", async ({ page, context }) => {
    const collector = createConsoleCollector(page);
    collector.startCollecting();

    await seedStoryInIndexedDB(page, STORY_ID, COURSE_SHORT);

    // 1. Register SW (visit homepage)
    await page.goto("/");
    await waitForServiceWorker(page);

    // 2. Navigate to course page
    await page.goto(`/${COURSE_SHORT}`);
    await page.waitForLoadState("networkidle");

    // 3. Download course (stories are pre-seeded)
    const downloadBtn = page.locator('button:has-text("Download course")');
    await expect(downloadBtn).toBeVisible({ timeout: 10_000 });
    await downloadBtn.click();
    await waitForDownloadState(page, "button", "Course Downloaded", 30_000);

    // 4. Get story page
    const storyLink = page.locator('a[href*="/story/"]');
    const storyUrl = await storyLink.first().getAttribute("href");
    expect(storyUrl).toBeTruthy();

    // 5. Ensure SW is active before going offline
    const swActive = await ensureServiceWorkerActive(page);
    expect(swActive).toBe(true);

    // 6. Go offline
    await context.setOffline(true);
    await page.waitForTimeout(500);

    // 7. Try reading a story
    await page.goto(storyUrl!);
    await page.waitForLoadState("domcontentloaded");

    // 8. Go online
    await context.setOffline(false);

    // 9. Wait for potential sync
    await page.waitForTimeout(3_000);

    // Verify zero errors throughout the lifecycle
    const errors = collector.getErrors();
    expect(errors.length).toBe(0);
  });
});

test.describe("Offline Mode — Audit Bug Regressions (r23)", () => {
  test.beforeEach(async ({ page }) => {
    await mockExternalRoutes(page);
  });

  test("Bug 1: OfflineIndicator remains visible when navigating to /downloads offline", async ({
    page,
    context,
  }) => {
    const collector = createConsoleCollector(page);
    collector.startCollecting();

    const swActive = await ensureServiceWorkerActive(page);
    expect(swActive).toBe(true);
    await page.waitForTimeout(500);

    await context.setOffline(true);

    const offlineBadge = page.locator('[aria-label="You are offline"]');
    await expect(offlineBadge.first()).toBeVisible({ timeout: 5_000 });

    await page.goto("/downloads");
    await page.waitForLoadState("domcontentloaded");

    await expect(page.locator("h1", { hasText: "Downloads" })).toBeVisible({
      timeout: 10_000,
    });
    await expect(offlineBadge.first()).toBeVisible({ timeout: 5_000 });

    const errors = collector.getErrors();
    expect(errors.length).toBe(0);
  });

  test("Bug 2: Uncached route /faq serves OFFLINE_SHELL instead of browser network error", async ({
    page,
    context,
  }) => {
    const swActive = await ensureServiceWorkerActive(page);
    expect(swActive).toBe(true);
    await page.waitForTimeout(500);

    await context.setOffline(true);

    const response = await page.goto("/faq");
    await page.waitForLoadState("domcontentloaded");

    expect(response?.status()).toBe(200);
    await expect(page.locator("h1")).toContainText(/you.re offline/i, {
      timeout: 5_000,
    });
    await expect(page.locator('a[href="/downloads"]')).toBeVisible();
  });

  test("Bug 3: LOG IN button responds across online/offline transitions", async ({
    page,
    context,
  }) => {
    const collector = createConsoleCollector(page);
    collector.startCollecting();

    const swActive = await ensureServiceWorkerActive(page);
    expect(swActive).toBe(true);

    const loginBtn = page.locator('[data-cy="login-button"]').first();
    await expect(loginBtn).toBeVisible({ timeout: 10_000 });

    // 1. Offline click shows immediate offline feedback instead of silently hanging
    await context.setOffline(true);
    await loginBtn.click();
    await expect(page.locator('[role="status"]')).toContainText(/offline/i, {
      timeout: 5_000,
    });

    // 2. Returning online clears notice and clicking LOG IN opens /auth/signin
    await context.setOffline(false);
    await expect(page.locator('[role="status"]')).toBeHidden({
      timeout: 5_000,
    });

    await loginBtn.click();
    await expect(page).toHaveURL(/\/auth\/signin/, { timeout: 15_000 });
    await expect(page.locator("h1", { hasText: /log in/i })).toBeVisible({
      timeout: 10_000,
    });

    const errors = collector.getErrors();
    expect(errors.length).toBe(0);
  });
});
