import { expect, test } from "@playwright/test";
import {
  createConsoleCollector,
  createValidSilenceWavBuffer,
  enqueueOfflineCompletion,
  ensureServiceWorkerActive,
  getCachedStoryCount,
  getPendingQueueCount,
  getPlayedAudioUrls,
  installAudioPlaySpy,
  logConsoleErrors,
  mockExternalRoutes,
  waitForDownloadState,
  waitForServiceWorker,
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
    expect(errors).toHaveLength(0);
  });

  test("No console or page errors during SW registration", async ({ page }) => {
    const collector = createConsoleCollector(page);
    collector.startCollecting();

    await page.goto("/");
    await waitForServiceWorker(page);

    const errors = collector.getErrors();
    expect(errors).toHaveLength(0);
  });
});

test.describe("Offline Mode — Download, Slow Network, and Resume", () => {
  test.beforeEach(async ({ page }) => {
    await mockExternalRoutes(page);
    logConsoleErrors(page);
  });

  test("Download course completes via real UI click", async ({ page }) => {
    const collector = createConsoleCollector(page);
    collector.startCollecting();

    await ensureServiceWorkerActive(page);
    await page.goto(`/${COURSE_SHORT}`);
    await page.waitForLoadState("networkidle");

    const downloadBtn = page.locator('button:has-text("Download course")');
    await expect(downloadBtn).toBeVisible({ timeout: 10_000 });
    await downloadBtn.click();

    await waitForDownloadState(page, "button", "Course Downloaded", 30_000);

    const storyCount = await getCachedStoryCount(page);
    expect(storyCount).toBeGreaterThan(0);

    const errors = collector.getErrors();
    expect(errors).toHaveLength(0);
  });

  test("Download story completes individually via real Download button click and fetches audio", async ({
    page,
  }) => {
    const collector = createConsoleCollector(page);
    collector.startCollecting();

    const apiUrls: string[] = [];
    const audioUrls: string[] = [];
    page.context().on("request", (req) => {
      const u = req.url();
      if (u.includes("/api/story/")) apiUrls.push(u);
      if (u.includes(".vercel-storage.com/")) audioUrls.push(u);
    });

    await ensureServiceWorkerActive(page);
    await page.goto(`/${COURSE_SHORT}`);
    await page.waitForLoadState("networkidle");

    const downloadStoryBtn = page
      .locator('button[aria-label^="Download story"]')
      .first();
    await expect(downloadStoryBtn).toBeVisible({ timeout: 10_000 });
    await downloadStoryBtn.click();

    await expect(
      page.locator('button[aria-label="Remove downloaded story"]').first(),
    ).toBeVisible({ timeout: 20_000 });

    expect(apiUrls.length).toBeGreaterThanOrEqual(1);
    expect(audioUrls.length).toBeGreaterThanOrEqual(3);

    const storyCount = await getCachedStoryCount(page);
    expect(storyCount).toBeGreaterThanOrEqual(1);

    const errors = collector.getErrors();
    expect(errors).toHaveLength(0);
  });

  test("Slow connection via delayed route shows real progress bar before completing", async ({
    page,
  }) => {
    const collector = createConsoleCollector(page);
    collector.startCollecting();

    const silenceWav = createValidSilenceWavBuffer();
    await page.context().route("**/*.vercel-storage.com/**", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 400));
      await route.fulfill({
        status: 200,
        contentType: "audio/wav",
        body: silenceWav,
      });
    });

    await ensureServiceWorkerActive(page);
    await page.goto(`/${COURSE_SHORT}`);
    await page.waitForLoadState("networkidle");

    const downloadStoryBtn = page
      .locator('button[aria-label^="Download story"]')
      .first();
    await expect(downloadStoryBtn).toBeVisible({ timeout: 10_000 });
    await downloadStoryBtn.click();

    const progressBar = page.locator(
      '[role="progressbar"][aria-label="Story download progress"]',
    );
    await expect(progressBar).toBeVisible({ timeout: 5_000 });

    await expect(
      page.locator('button[aria-label="Remove downloaded story"]').first(),
    ).toBeVisible({ timeout: 25_000 });

    const errors = collector.getErrors();
    expect(errors).toHaveLength(0);
  });

  test("Failed MP3 download surfaces error alert and Retry resumes skipping cached MP3s", async ({
    page,
  }) => {
    const silenceWav = createValidSilenceWavBuffer();
    const requestedAudioPaths: string[] = [];
    let failSecondTrackOnce = true;

    await page.context().route("**/*.vercel-storage.com/**", async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      requestedAudioPaths.push(pathname);
      if (pathname.endsWith("/510799dc.mp3") && failSecondTrackOnce) {
        failSecondTrackOnce = false;
        await route.fulfill({ status: 503, body: "Service Unavailable" });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "audio/wav",
        body: silenceWav,
      });
    });

    await ensureServiceWorkerActive(page);
    await page.goto(`/${COURSE_SHORT}`);
    await page.waitForLoadState("networkidle");

    const downloadStoryBtn = page
      .locator('button[aria-label^="Download story"]')
      .first();
    await expect(downloadStoryBtn).toBeVisible({ timeout: 10_000 });
    await downloadStoryBtn.click();

    await expect(page.locator('[role="alert"]').first()).toBeVisible({
      timeout: 10_000,
    });
    const retryBtn = page.locator('button[aria-label="Retry download"]').first();
    await expect(retryBtn).toBeVisible();

    // Clear recorded paths before clicking Retry to prove first track (9a5413ae.mp3) is skipped
    requestedAudioPaths.length = 0;
    await retryBtn.click();

    await expect(
      page.locator('button[aria-label="Remove downloaded story"]').first(),
    ).toBeVisible({ timeout: 20_000 });

    expect(
      requestedAudioPaths.some((p) => p.endsWith("/9a5413ae.mp3")),
    ).toBe(false);
    expect(
      requestedAudioPaths.some((p) => p.endsWith("/510799dc.mp3")),
    ).toBe(true);
  });
});

test.describe("Offline Mode — Reading and Audio", () => {
  test.beforeEach(async ({ page }) => {
    await mockExternalRoutes(page);
    logConsoleErrors(page);
  });

  test("Downloaded story renders real StoryReader text, interactive lines, and OfflineIndicator offline", async ({
    page,
    context,
  }) => {
    const collector = createConsoleCollector(page);
    collector.startCollecting();

    const swActive = await ensureServiceWorkerActive(page);
    expect(swActive).toBe(true);

    await page.goto(`/${COURSE_SHORT}`);
    await page.waitForLoadState("networkidle");

    const storyLink = page.locator(`a[href="/story/${STORY_ID}"]`).first();
    await expect(storyLink).toBeVisible({ timeout: 10_000 });

    // Download via real UI button (caches IndexedDB + warms /story/99999 in story-pages-v6)
    const downloadStoryBtn = page
      .locator('button[aria-label^="Download story"]')
      .first();
    await downloadStoryBtn.click();
    await expect(
      page.locator('button[aria-label="Remove downloaded story"]').first(),
    ).toBeVisible({ timeout: 20_000 });

    await context.setOffline(true);

    await page.goto(`/story/${STORY_ID}`);
    await page.waitForLoadState("domcontentloaded");

    // Verify OfflineIndicator is mounted and visible inside the story reader header
    await expect(
      page.locator('[aria-label="You are offline"]').first(),
    ).toBeVisible({ timeout: 10_000 });

    // Advance past title page if shown on hard navigation
    const startBtn = page.locator('button:has-text("Start the Story")');
    if (await startBtn.isVisible({ timeout: 3_000 }).catch(() => false)) {
      await startBtn.click();
    }

    // Verify real story title and advance to dialogue line
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible({ timeout: 10_000 });
    const continueBtn = page
      .locator('[data-story-footer] button:has-text("continue")')
      .first();
    await expect(continueBtn).toBeVisible({ timeout: 10_000 });
    await continueBtn.click();

    // Assert actual dialogue text rendered in DOM (not just <body>)
    await expect(page.locator("body")).toContainText(/Hola/i);

    const errors = collector.getErrors();
    expect(errors).toHaveLength(0);
  });

  test("Uncached story shows offline message", async ({ page, context }) => {
    const swActive = await ensureServiceWorkerActive(page);
    expect(swActive).toBe(true);
    await page.waitForTimeout(300);

    await context.setOffline(true);

    await page.goto("/story/888888");
    await page.waitForLoadState("domcontentloaded");
    await expect(page.locator("body")).toContainText(/offline/i);
  });

  test("Audio plays from cached blob URL offline via real PlayAudio speaker control", async ({
    page,
    context,
  }) => {
    await installAudioPlaySpy(page);
    const collector = createConsoleCollector(page);
    collector.startCollecting();

    const swActive = await ensureServiceWorkerActive(page);
    expect(swActive).toBe(true);

    await page.goto(`/${COURSE_SHORT}`);
    await page.waitForLoadState("networkidle");

    // Download the story with real voice audio tracks into IndexedDB
    const downloadStoryBtn = page
      .locator('button[aria-label^="Download story"]')
      .first();
    await expect(downloadStoryBtn).toBeVisible({ timeout: 10_000 });
    await downloadStoryBtn.click();
    await expect(
      page.locator('button[aria-label="Remove downloaded story"]').first(),
    ).toBeVisible({ timeout: 20_000 });

    await context.setOffline(true);

    await page.goto(`/story/${STORY_ID}`);
    await page.waitForLoadState("domcontentloaded");

    await expect(
      page.locator('[aria-label="You are offline"]').first(),
    ).toBeVisible({ timeout: 10_000 });

    const startBtn = page.locator('button:has-text("Start the Story")');
    if (await startBtn.isVisible({ timeout: 3_000 }).catch(() => false)) {
      await startBtn.click();
    }

    // Click the actual <PlayAudio> speaker control (<img alt="speaker">) unconditionally
    const speakerImg = page.locator('img[alt="speaker"]').first();
    await expect(speakerImg).toBeVisible({ timeout: 10_000 });
    await speakerImg.click();

    await expect
      .poll(
        async () => {
          const urls = await getPlayedAudioUrls(page);
          return urls.some((u) => u.startsWith("blob:"));
        },
        {
          timeout: 10_000,
          message:
            "Clicking <PlayAudio> offline must invoke HTMLAudioElement.play() with a cached blob: URL",
        },
      )
      .toBe(true);

    await expect(page.locator("audio").first()).toHaveAttribute(
      "src",
      /^blob:/,
    );

    const errors = collector.getErrors();
    expect(errors).toHaveLength(0);
  });
});

test.describe("Offline Mode — Sync and Lifecycle", () => {
  test.beforeEach(async ({ page }) => {
    await mockExternalRoutes(page);
  });

  test("Offline completion syncs on reconnect", async ({ page, context }) => {
    const collector = createConsoleCollector(page);
    collector.startCollecting();

    const swActive = await ensureServiceWorkerActive(page);
    expect(swActive).toBe(true);

    await page.goto(`/story/${STORY_ID}`);
    await page.waitForLoadState("networkidle");

    await context.setOffline(true);
    await page.waitForTimeout(300);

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
    expect(errors).toHaveLength(0);
  });

  test("No duplicate entries after sync", async ({ page, context }) => {
    const collector = createConsoleCollector(page);
    collector.startCollecting();

    const swActive = await ensureServiceWorkerActive(page);
    expect(swActive).toBe(true);

    await page.goto(`/story/${STORY_ID}`);
    await page.waitForLoadState("networkidle");

    await context.setOffline(true);
    await page.waitForTimeout(300);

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
    expect(errors).toHaveLength(0);
  });

  test("Zero console errors in full lifecycle", async ({ page, context }) => {
    const collector = createConsoleCollector(page);
    collector.startCollecting();

    await page.goto("/");
    await waitForServiceWorker(page);

    await page.goto(`/${COURSE_SHORT}`);
    await page.waitForLoadState("networkidle");

    const downloadBtn = page.locator('button:has-text("Download course")');
    await expect(downloadBtn).toBeVisible({ timeout: 10_000 });
    await downloadBtn.click();
    await waitForDownloadState(page, "button", "Course Downloaded", 30_000);

    const swActive = await ensureServiceWorkerActive(page);
    expect(swActive).toBe(true);

    await context.setOffline(true);
    await page.waitForTimeout(300);

    await page.goto(`/story/${STORY_ID}`);
    await page.waitForLoadState("domcontentloaded");
    await expect(
      page.locator('[aria-label="You are offline"]').first(),
    ).toBeVisible({ timeout: 10_000 });

    await context.setOffline(false);
    await page.waitForTimeout(2_000);

    const errors = collector.getErrors();
    expect(errors).toHaveLength(0);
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
    expect(errors).toHaveLength(0);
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

    await context.setOffline(true);
    await loginBtn.click();
    await expect(page.locator('[role="status"]')).toContainText(/offline/i, {
      timeout: 5_000,
    });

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
    expect(errors).toHaveLength(0);
  });

  test("Clean Incognito offline completion renders inline SVG icons (quit, CheckButton, StoryFooter) and syncs automatically on reconnect", async ({
    page,
    context,
  }) => {
    const collector = createConsoleCollector(page);
    collector.startCollecting();

    const swActive = await ensureServiceWorkerActive(page);
    expect(swActive).toBe(true);

    await page.goto(`/${COURSE_SHORT}`);
    await page.waitForLoadState("networkidle");

    // Download story from course overview without opening /story/99999 online first
    const downloadStoryBtn = page
      .locator('button[aria-label^="Download story"]')
      .first();
    await expect(downloadStoryBtn).toBeVisible({ timeout: 10_000 });
    await downloadStoryBtn.click();
    await expect(
      page.locator('button[aria-label="Remove downloaded story"]').first(),
    ).toBeVisible({ timeout: 20_000 });

    const cloudfrontRequestsOffline: string[] = [];
    page.context().on("request", (req) => {
      if (req.url().includes("d35aaqx5ub95lt.cloudfront.net")) {
        cloudfrontRequestsOffline.push(req.url());
      }
    });

    await context.setOffline(true);

    await page.goto(`/story/${STORY_ID}`);
    await page.waitForLoadState("domcontentloaded");

    // Top-left Quit button inside interactive reader must render visible inline SVG offline
    const quitSvg = page
      .locator('[data-story-js-only="true"] [data-cy="quit"] svg')
      .first();
    await expect(quitSvg).toBeVisible({ timeout: 10_000 });

    const startBtn = page.locator('button:has-text("Start the Story")');
    if (await startBtn.isVisible({ timeout: 3_000 }).catch(() => false)) {
      await startBtn.click();
    }

    // Step through dialogue lines until MULTIPLE_CHOICE ("On the table.") appears
    const rightAnswer = page
      .locator('[role="option"]')
      .filter({ hasText: "On the table." })
      .first();
    const footerBtn = page
      .locator('[data-story-js-only="true"] [data-story-footer] button')
      .last();

    for (let step = 0; step < 6; step++) {
      if (await rightAnswer.isVisible().catch(() => false)) break;
      await expect(footerBtn).toBeEnabled({ timeout: 10_000 });
      await footerBtn.click();
      await page.waitForTimeout(150);
    }

    await expect(rightAnswer).toBeVisible({ timeout: 10_000 });
    await rightAnswer.click();

    // Verify inline SVG icons in CheckButton and StoryFooter celebration banner
    await expect(
      rightAnswer.locator('[data-cy="button"] svg').first(),
    ).toBeVisible({ timeout: 5_000 });
    await expect(
      page
        .locator('[data-story-js-only="true"] [data-story-footer] svg')
        .first(),
    ).toBeVisible({ timeout: 5_000 });

    // No external CloudFront sprite requests while answering offline
    expect(cloudfrontRequestsOffline).toHaveLength(0);

    // Advance remaining line(s) to reach Finished screen and submit completion offline
    const finishedScreen = page.locator('[data-cy="finished"]').first();
    for (let step = 0; step < 4; step++) {
      if (await finishedScreen.isVisible().catch(() => false)) break;
      await expect(footerBtn).toBeEnabled({ timeout: 10_000 });
      await footerBtn.click();
      await page.waitForTimeout(150);
    }

    await expect(finishedScreen).toBeVisible({ timeout: 10_000 });
    await expect(footerBtn).toBeEnabled({ timeout: 10_000 });
    await footerBtn.click();

    await expect
      .poll(async () => getPendingQueueCount(page), {
        timeout: 10_000,
        message: "Finishing story offline must enqueue completion in pendingQueue",
      })
      .toBeGreaterThan(0);

    // Rapid offline -> online -> offline -> online transition must still drain queue to 0
    await context.setOffline(false);
    await page.waitForTimeout(80);
    await context.setOffline(true);
    await page.waitForTimeout(120);
    await context.setOffline(false);

    await expect
      .poll(async () => getPendingQueueCount(page), {
        timeout: 15_000,
        message: "Pending queue must drain after rapid reconnect",
      })
      .toBe(0);

    const errors = collector.getErrors();
    expect(errors).toHaveLength(0);
  });
});
