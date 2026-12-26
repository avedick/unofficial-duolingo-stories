import {
  type CachedStoryData,
  extractStoryAudioUrls,
  resolveAudioNetworkUrl,
  type StoryCacheDB,
} from "./db";

export const DEFAULT_DOWNLOAD_TIMEOUT_MS = 30_000;
export const STORY_PAGES_CACHE_NAME = "story-pages-v8";
export const STORY_API_CACHE_NAME = "story-api-v8";
export const COURSE_PAGES_CACHE_NAME = "course-pages-v8";
export const NAVIGATION_PAGES_CACHE_NAME = "navigation-pages-v8";
export const NEXT_STATIC_CACHE_NAME = "next-static-v8";
export const AUDIO_CACHE_NAME = "audio-v8";
export const ILLUSTRATIONS_CACHE_NAME = "illustrations-v8";

const NEXT_STATIC_ASSET_RE = /\/_next\/static\/[^"'\s<>\\]+/g;
const LOCAL_DEMO_AUDIO_RE = /\/demo-audio\/[^"'\s<>\\]+\.mp3/g;

function normalizeExtractedStaticAssetPath(rawPath: string): string {
  let cleaned = rawPath.replace(/[;,]+$/, "");
  while (cleaned.endsWith(")")) {
    const opens = (cleaned.match(/\(/g) ?? []).length;
    const closes = (cleaned.match(/\)/g) ?? []).length;
    if (closes > opens) {
      cleaned = cleaned.slice(0, -1);
    } else {
      break;
    }
  }
  return cleaned;
}

async function warmPageHtmlAndStaticAssets(
  pagePath: string,
  storyCache: Cache | null,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<void> {
  if (storyCache) {
    const existingPage = await storyCache.match(pagePath);
    if (existingPage) return;
  }

  const response = await fetchWithTimeout(pagePath, timeoutMs, signal, {
    credentials: "same-origin",
    headers: { Accept: "text/html" },
  });

  if (!response.ok || response.redirected) {
    return;
  }

  if (!storyCache) {
    return;
  }

  await storyCache.put(pagePath, response.clone());

  const html = await response.text();
  const assetMatches = (html.match(NEXT_STATIC_ASSET_RE) ?? []).map(
    normalizeExtractedStaticAssetPath,
  );
  const uniqueAssets = Array.from(new Set(assetMatches)).filter(Boolean);
  if (uniqueAssets.length > 0) {
    const staticCache = await caches.open(NEXT_STATIC_CACHE_NAME);
    await Promise.allSettled(
      uniqueAssets.map(async (assetPath) => {
        if (signal?.aborted) return;
        const existing = await staticCache.match(assetPath);
        if (existing) return;
        const assetRes = await fetchWithTimeout(assetPath, timeoutMs, signal, {
          credentials: "same-origin",
        });
        if (assetRes.ok) {
          await staticCache.put(assetPath, assetRes);
        }
      }),
    );
  }

  const localAudioMatches = html.match(LOCAL_DEMO_AUDIO_RE) ?? [];
  const uniqueLocalAudio = Array.from(new Set(localAudioMatches));
  if (uniqueLocalAudio.length > 0) {
    const audioCache = await caches.open(AUDIO_CACHE_NAME);
    await Promise.allSettled(
      uniqueLocalAudio.map(async (audioPath) => {
        if (signal?.aborted) return;
        const existing = await audioCache.match(audioPath);
        if (existing) return;
        const audioRes = await fetchWithTimeout(audioPath, timeoutMs, signal, {
          credentials: "same-origin",
        });
        if (audioRes.ok) {
          await audioCache.put(audioPath, audioRes);
        }
      }),
    );
  }
}

/**
 * Best-effort warmup of `/story/${storyId}/auto_play` HTML and its JS/CSS chunks
 * so offline navigation in Listening mode renders the full `StoryAutoPlay` UI
 * instead of falling back to `OFFLINE_SHELL`. Never throws on failure.
 */
export async function warmStoryAutoPlayCache(
  storyId: number,
  timeoutMs: number = DEFAULT_DOWNLOAD_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) return;
  const canUseCacheStorage = typeof caches !== "undefined";
  const hasServiceWorker =
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator &&
    Boolean(navigator.serviceWorker?.controller);

  if (!canUseCacheStorage && !hasServiceWorker) {
    return;
  }

  try {
    const storyCache = canUseCacheStorage
      ? await caches.open(STORY_PAGES_CACHE_NAME)
      : null;
    await warmPageHtmlAndStaticAssets(
      `/story/${storyId}/auto_play`,
      storyCache,
      timeoutMs,
      signal,
    );
  } catch {
    // Best-effort: failure or absence of auto_play must never fail story/MP3 download
  }
}

async function warmMountedDomStaticAssets(
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<void> {
  if (
    typeof window === "undefined" ||
    typeof document === "undefined" ||
    typeof caches === "undefined" ||
    signal?.aborted
  ) {
    return;
  }

  try {
    const assetPaths = new Set<string>();
    const origin = window.location.origin;

    const addIfNextStatic = (rawUrl: string) => {
      if (!rawUrl || !rawUrl.includes("/_next/static/")) return;
      try {
        const parsed = new URL(rawUrl, origin);
        if (parsed.origin === origin) {
          assetPaths.add(parsed.pathname + parsed.search);
        }
      } catch {
        // Ignore malformed URLs
      }
    };

    for (const el of document.querySelectorAll<
      HTMLScriptElement | HTMLLinkElement
    >("script[src], link[href]")) {
      addIfNextStatic("src" in el ? el.src : el.href);
    }

    if (
      typeof performance !== "undefined" &&
      typeof performance.getEntriesByType === "function"
    ) {
      for (const entry of performance.getEntriesByType("resource")) {
        addIfNextStatic(entry.name);
      }
    }

    if (assetPaths.size === 0) return;

    const staticCache = await caches.open(NEXT_STATIC_CACHE_NAME);
    await Promise.allSettled(
      Array.from(assetPaths).map(async (assetPath) => {
        if (signal?.aborted) return;
        const existing = await staticCache.match(assetPath);
        if (existing) return;
        const res = await fetchWithTimeout(assetPath, timeoutMs, signal, {
          credentials: "same-origin",
        });
        if (res.ok) {
          await staticCache.put(assetPath, res);
        }
      }),
    );
  } catch {
    // Best-effort DOM static chunk warmup
  }
}

/**
 * Best-effort warmup of `/downloads` HTML in `navigation-pages-v7` and its
 * `/_next/static/*` chunks in `next-static-v7`. Never throws on failure.
 */
export async function warmDownloadsPageCache(
  timeoutMs: number = DEFAULT_DOWNLOAD_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted || typeof caches === "undefined") return;
  if (
    typeof navigator !== "undefined" &&
    typeof navigator.onLine === "boolean" &&
    !navigator.onLine
  ) {
    return;
  }

  try {
    const navCache = await caches.open(NAVIGATION_PAGES_CACHE_NAME);
    await warmPageHtmlAndStaticAssets(
      "/downloads",
      navCache,
      timeoutMs,
      signal,
    );
  } catch {
    // Best-effort: never fail main download
  }
}

/**
 * Best-effort warmup of `/${courseShort}` HTML in `course-pages-v7` (plus
 * `/downloads` in `navigation-pages-v7` and referenced `/_next/static/*` chunks
 * in `next-static-v7`) so a first-time Incognito visit to a course page works
 * offline without requiring a manual page reload. Never throws on failure.
 */
export async function warmCoursePageCache(
  courseShort: string,
  timeoutMs: number = DEFAULT_DOWNLOAD_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<void> {
  const trimmed = courseShort.trim().replace(/^\/+|\/+$/g, "");
  if (!trimmed || signal?.aborted || typeof caches === "undefined") {
    return;
  }
  if (
    typeof navigator !== "undefined" &&
    typeof navigator.onLine === "boolean" &&
    !navigator.onLine
  ) {
    return;
  }

  const pagePath = `/${trimmed}`;

  try {
    const courseCache = await caches.open(COURSE_PAGES_CACHE_NAME);
    const alreadyCached = Boolean(await courseCache.match(pagePath));
    if (!alreadyCached) {
      await warmPageHtmlAndStaticAssets(
        pagePath,
        courseCache,
        timeoutMs,
        signal,
      );
      if (
        typeof window !== "undefined" &&
        window.location?.pathname?.replace(/\/+$/, "") === pagePath
      ) {
        await warmMountedDomStaticAssets(timeoutMs, signal);
      }
    }
  } catch {
    // Best-effort: never fail story or course download
  }

  await warmDownloadsPageCache(timeoutMs, signal);
}

export function formatDownloadError(error: unknown): string {
  if (
    error &&
    typeof error === "object" &&
    "type" in error &&
    (error as { type?: unknown }).type === "quota_exceeded"
  ) {
    return "Not enough storage space to download offline content.";
  }
  if (error instanceof DOMException || error instanceof Error) {
    if (
      error.name === "TimeoutError" ||
      error.name === "AbortError" ||
      /timed?\s*out/i.test(error.message)
    ) {
      return "Download timed out — check your connection.";
    }
    if (
      error.name === "QuotaExceededError" ||
      error.name === "NS_ERROR_DOM_QUOTA_REACHED"
    ) {
      return "Not enough storage space to download offline content.";
    }
    if (
      error.name === "TypeError" &&
      /failed to fetch|networkerror|load failed/i.test(error.message)
    ) {
      return "Download failed — check your connection.";
    }
    if (error.message) return error.message;
  }
  return "Download failed — check your connection.";
}

export async function fetchWithTimeout(
  url: string,
  timeoutMs: number,
  signal?: AbortSignal,
  init?: RequestInit,
): Promise<Response> {
  let timedOut = false;
  const controller = new AbortController();

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const onCallerAbort = () => {
    controller.abort();
  };

  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer);
      controller.abort();
    } else {
      signal.addEventListener("abort", onCallerAbort, { once: true });
    }
  }

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (timedOut) {
      const timeoutErr = new Error(
        "Download timed out — check your connection.",
      );
      timeoutErr.name = "TimeoutError";
      throw timeoutErr;
    }
    throw error;
  } finally {
    clearTimeout(timer);
    if (signal) {
      signal.removeEventListener("abort", onCallerAbort);
    }
  }
}

export async function fetchStoryData(
  storyId: number,
  timeoutMs: number = DEFAULT_DOWNLOAD_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<CachedStoryData> {
  const res = await fetchWithTimeout(
    `/api/story/${storyId}`,
    timeoutMs,
    signal,
  );
  if (!res.ok) {
    throw new Error(
      res.status === 404
        ? `Story ${storyId} not found`
        : `Failed to fetch story data (status ${res.status})`,
    );
  }
  const data = await res.json();
  if (!data?.elements) {
    throw new Error("Invalid story data received");
  }
  return data as CachedStoryData;
}

const BROKEN_DANIEL_AVATAR_HASH = "547791b824e6c7c17c9ed30c66c8e0f1c1d3d1b7";

/**
 * Extracts unique HTTP(S) story illustration and character avatar URLs so they
 * can be warmed into CacheStorage (`illustrations-v8`) when downloading a story
 * for offline reading.
 */
export function extractStoryIllustrationUrls(data: CachedStoryData): string[] {
  const urls = new Set<string>();
  const addUrl = (candidate: unknown) => {
    if (typeof candidate !== "string") return;
    const trimmed = candidate.trim();
    if (
      (trimmed.startsWith("https://") || trimmed.startsWith("http://")) &&
      !trimmed.includes(BROKEN_DANIEL_AVATAR_HASH)
    ) {
      urls.add(trimmed);
    }
  };

  addUrl(data.illustrations?.active);
  addUrl(data.illustrations?.gilded);
  addUrl(data.illustrations?.locked);

  if (Array.isArray(data.elements)) {
    for (const raw of data.elements) {
      if (!raw || typeof raw !== "object") continue;
      const el = raw as Record<string, unknown>;
      addUrl(el.illustrationUrl);
      if (el.line && typeof el.line === "object") {
        addUrl((el.line as Record<string, unknown>).avatarUrl);
      }
    }
  }

  return Array.from(urls);
}

/**
 * Best-effort warmup of story illustrations and character avatars into
 * `illustrations-v8`. Never throws or aborts story download on CDN failure.
 */
export async function warmStoryIllustrationsCache(
  data: CachedStoryData,
  timeoutMs: number = DEFAULT_DOWNLOAD_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted || typeof caches === "undefined") return;
  const urls = extractStoryIllustrationUrls(data);
  if (urls.length === 0) return;

  try {
    const illCache = await caches.open(ILLUSTRATIONS_CACHE_NAME);
    await Promise.allSettled(
      urls.map(async (imgUrl) => {
        if (signal?.aborted) return;
        const existing = await illCache.match(imgUrl);
        if (existing) return;
        const res = await fetchWithTimeout(imgUrl, timeoutMs, signal, {
          mode: "no-cors",
          credentials: "omit",
        });
        if (res.ok || res.type === "opaque") {
          await illCache.put(imgUrl, res);
        }
      }),
    );
  } catch {
    // Best-effort: illustration CDN warmup must never fail story download
  }
}

/**
 * Warms the Service Worker `story-pages-v8` HTML cache and `next-static-v8`
 * JS/CSS chunks for `/story/${storyId}` (and best-effort `/story/${storyId}/auto_play`)
 * so a story downloaded from a course page opens offline in both normal mode
 * and Listening mode instead of `OFFLINE_SHELL`.
 */
export async function warmStoryPageCache(
  storyId: number,
  timeoutMs: number = DEFAULT_DOWNLOAD_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<void> {
  const canUseCacheStorage = typeof caches !== "undefined";
  const hasServiceWorker =
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator &&
    Boolean(navigator.serviceWorker?.controller);

  if (!canUseCacheStorage && !hasServiceWorker) {
    return;
  }

  const storyCache = canUseCacheStorage
    ? await caches.open(STORY_PAGES_CACHE_NAME)
    : null;

  await warmPageHtmlAndStaticAssets(
    `/story/${storyId}`,
    storyCache,
    timeoutMs,
    signal,
  );

  if (signal?.aborted) return;

  await warmStoryAutoPlayCache(storyId, timeoutMs, signal);
}

/**
 * Best-effort removal of a story's cached HTML pages (`/story/:id` and
 * `/story/:id/auto_play`) from `story-pages-v7` and its API entry from
 * `story-api-v7`.
 */
export async function removeCachedStoryPage(storyId: number): Promise<void> {
  if (typeof caches === "undefined") return;
  try {
    const storyCache = await caches.open(STORY_PAGES_CACHE_NAME);
    await storyCache.delete(`/story/${storyId}`);
    await storyCache.delete(`/story/${storyId}/auto_play`);
  } catch {
    // Ignore CacheStorage errors in restricted contexts
  }
  try {
    const apiCache = await caches.open(STORY_API_CACHE_NAME);
    await apiCache.delete(`/api/story/${storyId}`);
  } catch {
    // Ignore CacheStorage errors in restricted contexts
  }
}

/**
 * Best-effort removal of a course's cached HTML page (`/${courseShort}`) from
 * `course-pages-v7` when all downloaded stories of that course are removed.
 */
export async function removeCachedCoursePage(
  courseShort: string,
): Promise<void> {
  if (typeof caches === "undefined") return;
  const trimmed = courseShort.trim().replace(/^\/+|\/+$/g, "");
  if (!trimmed) return;
  try {
    const courseCache = await caches.open(COURSE_PAGES_CACHE_NAME);
    await courseCache.delete(`/${trimmed}`);
    await courseCache.delete(`/${trimmed}/`);
  } catch {
    // Ignore CacheStorage errors in restricted contexts
  }
}

async function downloadAndCacheAudioTrack(
  db: StoryCacheDB,
  rawUrl: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<void> {
  const fetchUrl = resolveAudioNetworkUrl(rawUrl);
  const isCrossOrigin =
    fetchUrl.startsWith("http://") || fetchUrl.startsWith("https://");
  const response = await fetchWithTimeout(
    fetchUrl,
    timeoutMs,
    signal,
    isCrossOrigin ? { mode: "cors", credentials: "omit" } : undefined,
  );
  if (!response.ok || response.type === "opaque") {
    throw new Error(
      `Failed to download audio (status ${response.status}) — check your connection.`,
    );
  }
  const blob = await response.arrayBuffer();
  const contentType = response.headers.get("content-type") || "audio/mpeg";
  await db.cacheAudio(rawUrl, blob, contentType);
}

/**
 * Downloads all MP3 tracks for a single story BEFORE writing the story record
 * to IndexedDB `stories` and warms `/story/${storyId}` in `story-pages-v6`.
 * If any MP3 fails, already-cached MP3s remain in IndexedDB `audio` so retry
 * resumes from the first missing track without re-fetching completed ones.
 */
export async function downloadStoryForOffline(options: {
  db: StoryCacheDB;
  storyId: number;
  courseShort: string;
  storyData?: CachedStoryData;
  timeoutMs?: number;
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
}): Promise<void> {
  const {
    db,
    storyId,
    courseShort,
    storyData,
    timeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS,
    signal,
    onProgress,
  } = options;

  await db.autoPruneIfNeeded();

  const data = storyData ?? (await fetchStoryData(storyId, timeoutMs, signal));

  const audioUrls = extractStoryAudioUrls(data.elements);
  const cachedAudioUrls = new Set<string>();
  for (const url of audioUrls) {
    const cached = await db.getCachedAudio(url);
    if (cached) cachedAudioUrls.add(url);
  }

  const total = audioUrls.length + 1;
  let done = 0;

  const advance = () => {
    done += 1;
    onProgress?.(Math.round((done / total) * 100));
  };

  for (const rawUrl of audioUrls) {
    if (signal?.aborted) return;
    if (cachedAudioUrls.has(rawUrl)) {
      advance();
      continue;
    }
    await downloadAndCacheAudioTrack(db, rawUrl, timeoutMs, signal);
    advance();
  }

  if (signal?.aborted) return;

  await warmStoryPageCache(storyId, timeoutMs, signal);
  if (signal?.aborted) return;

  await warmStoryIllustrationsCache(data, timeoutMs, signal);
  if (signal?.aborted) return;

  await warmCoursePageCache(courseShort, timeoutMs, signal);
  if (signal?.aborted) return;

  await db.saveStory(storyId, data);
  await db.syncCourseMetadata(courseShort, true);
  advance();
}

/**
 * Downloads all stories and their MP3 tracks for a course with per-track
 * resume support. Each story is persisted in `stories` only after all of its
 * MP3 tracks succeed, and any audio failure surfaces immediately for retry.
 */
export async function downloadCourseForOffline(options: {
  db: StoryCacheDB;
  courseShort: string;
  storyIds?: number[];
  timeoutMs?: number;
  signal?: AbortSignal;
  onProgress?: (current: number, total: number) => void;
}): Promise<void> {
  const {
    db,
    courseShort,
    storyIds,
    timeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS,
    signal,
    onProgress,
  } = options;

  await db.autoPruneIfNeeded();

  const existingStories = await db.listCachedStories(courseShort);
  const existingById = new Map(
    existingStories.map((story) => [story.storyId, story.data]),
  );

  const targetIds = Array.from(
    new Set([
      ...(storyIds ?? []),
      ...existingStories.map((story) => story.storyId),
    ]),
  );

  let totalWork = Math.max(targetIds.length, 1);
  let completedWork = 0;
  onProgress?.(0, totalWork);

  for (const id of targetIds) {
    if (signal?.aborted) return;

    const alreadySavedStory = existingById.get(id);
    const data =
      alreadySavedStory ?? (await fetchStoryData(id, timeoutMs, signal));

    const audioUrls = extractStoryAudioUrls(data.elements);
    if (audioUrls.length > 0) {
      totalWork += audioUrls.length;
      onProgress?.(completedWork, totalWork);
    }

    for (const rawUrl of audioUrls) {
      if (signal?.aborted) return;

      const cached = await db.getCachedAudio(rawUrl);
      if (!cached) {
        await downloadAndCacheAudioTrack(db, rawUrl, timeoutMs, signal);
      }

      completedWork += 1;
      onProgress?.(completedWork, totalWork);
    }

    if (signal?.aborted) return;

    await warmStoryPageCache(id, timeoutMs, signal);
    if (signal?.aborted) return;

    await warmStoryIllustrationsCache(data, timeoutMs, signal);
    if (signal?.aborted) return;

    if (!alreadySavedStory) {
      await db.saveStory(id, data);
    }
    completedWork += 1;
    onProgress?.(completedWork, totalWork);
  }

  if (signal?.aborted) return;

  await warmCoursePageCache(courseShort, timeoutMs, signal);
  if (signal?.aborted) return;

  await db.syncCourseMetadata(courseShort, true);
}
