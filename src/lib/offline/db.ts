import { type DBSchema, type IDBPDatabase, openDB } from "idb";

export const BLOB_PUBLIC_BASE =
  "https://ptoqrnbx8ghuucmt.public.blob.vercel-storage.com/";

export const OFFLINE_QUEUE_EVENT = "duostories:offline-queue-updated";
export const OFFLINE_QUEUE_CHANNEL = "duostories-offline-queue";
export const OFFLINE_CACHE_EVENT = "duostories:offline-cache-updated";
export const OFFLINE_CACHE_CHANNEL = "duostories-offline-cache";

export type OfflineQueueUpdateReason = "enqueue" | "flush" | "update";

/**
 * Notify same-tab listeners and sibling tabs that the offline pending queue
 * has changed.
 */
export function notifyOfflineQueueUpdated(
  reason: OfflineQueueUpdateReason = "update",
): void {
  if (typeof window !== "undefined") {
    try {
      window.dispatchEvent(
        new CustomEvent(OFFLINE_QUEUE_EVENT, { detail: { reason } }),
      );
    } catch {
      // Ignore in restricted environments
    }
  }
  if (typeof BroadcastChannel !== "undefined") {
    try {
      const channel = new BroadcastChannel(OFFLINE_QUEUE_CHANNEL);
      channel.postMessage({ type: OFFLINE_QUEUE_EVENT, reason });
      channel.close();
    } catch {
      // Ignore if BroadcastChannel is unavailable
    }
  }
}

/**
 * Notify same-tab and sibling-tab UI components (e.g. DownloadButton,
 * DownloadCourseButton, DownloadsPage) that cached story or course state in
 * IndexedDB has changed.
 */
export function notifyOfflineCacheUpdated(courseShort?: string): void {
  if (typeof window !== "undefined") {
    try {
      window.dispatchEvent(
        new CustomEvent(OFFLINE_CACHE_EVENT, { detail: { courseShort } }),
      );
    } catch {
      // Ignore in restricted environments
    }
  }
  if (typeof BroadcastChannel !== "undefined") {
    try {
      const channel = new BroadcastChannel(OFFLINE_CACHE_CHANNEL);
      channel.postMessage({ type: OFFLINE_CACHE_EVENT, courseShort });
      channel.close();
    } catch {
      // Ignore if BroadcastChannel is unavailable
    }
  }
}

/**
 * Resolves a relative Vercel Blob audio path (e.g. "audio/12/ab.mp3") to a
 * full HTTPS URL for network fetching, leaving absolute/blob/root URLs intact.
 */
export function resolveAudioNetworkUrl(url: string): string {
  if (
    url.startsWith("http://") ||
    url.startsWith("https://") ||
    url.startsWith("blob:") ||
    url.startsWith("/")
  ) {
    return url;
  }
  return `${BLOB_PUBLIC_BASE}${url}`;
}

/**
 * Extracts all unique audio track URLs from raw story elements, supporting
 * top-level `element.audio`, `element.line.content.audio`,
 * `element.learningLanguageTitleContent.audio`, and `element.question.audio`.
 */
export function extractStoryAudioUrls(elements: unknown[]): string[] {
  const urls = new Set<string>();

  if (!Array.isArray(elements)) return [];

  const addMaybeAudio = (candidate: unknown) => {
    if (!candidate || typeof candidate !== "object") return;
    const audio = candidate as { url?: unknown };
    if (typeof audio.url === "string" && audio.url.trim().length > 0) {
      urls.add(audio.url);
    }
  };

  for (const element of elements) {
    if (!element || typeof element !== "object") continue;
    const el = element as Record<string, unknown>;
    addMaybeAudio(el.audio);

    if (el.line && typeof el.line === "object") {
      const lineObj = el.line as Record<string, unknown>;
      if (lineObj.content && typeof lineObj.content === "object") {
        addMaybeAudio((lineObj.content as Record<string, unknown>).audio);
      }
    }

    if (
      el.learningLanguageTitleContent &&
      typeof el.learningLanguageTitleContent === "object"
    ) {
      addMaybeAudio(
        (el.learningLanguageTitleContent as Record<string, unknown>).audio,
      );
    }

    if (el.question && typeof el.question === "object") {
      addMaybeAudio((el.question as Record<string, unknown>).audio);
    }
  }

  return Array.from(urls);
}

/**
 * Stored representation of a story in IndexedDB.
 * When `compressed` is true, `data` is omitted on disk so only `compressedBytes`
 * occupies storage space, and `getStory` / `listCachedStories` hydrate `data`
 * transparently on read.
 */
interface StoredCachedStory {
  storyId: number;
  data?: CachedStoryData;
  lastFetched: number;
  lastModified?: string;
  size_bytes: number;
  course_short: string;
  compressed?: boolean;
  compressedBytes?: ArrayBuffer | Uint8Array;
}

/**
 * Database schema for offline story caching.
 */
interface StoryCacheDBSchema extends DBSchema {
  stories: {
    key: number;
    value: StoredCachedStory;
    indexes: { by_course: string };
  };
  audio: {
    key: string;
    value: CachedAudio;
    indexes: {};
  };
  illustrations: {
    key: string;
    value: CachedIllustration;
    indexes: {};
  };
  progress: {
    key: string;
    value: CachedProgress;
    indexes: {};
  };
  pendingQueue: {
    key: number;
    value: PendingOperation;
    indexes: { by_created: number };
  };
  courses: {
    key: string;
    value: CachedCourse;
    indexes: {};
  };
}

/**
 * Shape returned by api.storyRead.getStoryByLegacyId (Convex).
 * Matches the Convex storyReadResultValidator and the mobile StoryData type.
 */
export interface CachedStoryData {
  id: number;
  set_id: number;
  course_id: number;
  from_language: string;
  from_language_id: number;
  from_language_long: string;
  from_language_rtl: boolean;
  from_language_name: string;
  image: string;
  learning_language: string;
  learning_language_long: string;
  learning_language_rtl: boolean;
  public: boolean;
  course_short: string;
  course_tags: string[];
  elements: unknown[];
  illustrations: {
    gilded: string;
    active: string;
    locked: string;
  };
}

/**
 * Hydrated cached story returned to callers.
 */
export interface CachedStory {
  storyId: number;
  data: CachedStoryData;
  lastFetched: number;
  /** Server-side last-modified timestamp, if available. */
  lastModified?: string;
  size_bytes: number;
  course_short: string;
  /** Whether the data field was gzip-compressed on disk. */
  compressed?: boolean;
  /** Gzip-compressed JSON bytes — populated when compressed is true. */
  compressedBytes?: ArrayBuffer | Uint8Array;
}

/**
 * Cached audio in IndexedDB.
 */
export interface CachedAudio {
  url: string;
  blob: ArrayBuffer;
  contentType: string;
  size_bytes: number;
  cachedAt: number;
}

/**
 * Cached illustration in IndexedDB.
 */
export interface CachedIllustration {
  url: string;
  blob: ArrayBuffer;
  contentType: string;
  size_bytes: number;
  cachedAt: number;
}

/**
 * Cached progress for a course.
 */
export interface CachedProgress {
  courseShort: string;
  doneMap: Record<string, number>;
  lastSynced: number;
}

/**
 * Pending queue operations (completions and feedback).
 */
export interface PendingOperation {
  id?: number;
  type: "completion" | "feedback";
  payload: unknown;
  createdAt: number;
  retries: number;
}

/**
 * Cached course metadata.
 */
export interface CachedCourse {
  courseShort: string;
  downloadedAt: number;
  storyCount: number;
  totalSizeBytes: number;
}

/**
 * Database name and version.
 */
const DB_NAME = "duostories-offline";
const DB_VERSION = 1;

/**
 * Main database class for offline caching.
 */
export class StoryCacheDB {
  private db: IDBPDatabase<StoryCacheDBSchema> | null = null;
  private loggedCompressionFallback = false;

  /**
   * Get or create the database instance.
   */
  async getDb(): Promise<IDBPDatabase<StoryCacheDBSchema>> {
    if (this.db) return this.db;

    this.db = await openDB<StoryCacheDBSchema>(DB_NAME, DB_VERSION, {
      upgrade(db, _oldVersion, _newVersion, _transaction) {
        if (!db.objectStoreNames.contains("stories")) {
          const storiesStore = db.createObjectStore("stories", {
            keyPath: "storyId",
          });
          storiesStore.createIndex("by_course", "course_short");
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
          const queueStore = db.createObjectStore("pendingQueue", {
            keyPath: "id",
            autoIncrement: true,
          });
          queueStore.createIndex("by_created", "createdAt");
        }

        if (!db.objectStoreNames.contains("courses")) {
          db.createObjectStore("courses", { keyPath: "courseShort" });
        }
      },
    });

    return this.db;
  }

  /**
   * Close the database connection.
   */
  async close() {
    if (this.db) {
      await this.db.close();
      this.db = null;
    }
  }

  /**
   * Decompresses a stored story record into a full `CachedStory` with `data`.
   */
  private async hydrateStory(
    raw: StoredCachedStory,
  ): Promise<CachedStory | undefined> {
    if (raw.compressed && raw.compressedBytes) {
      const decompressed = await this.decompress(raw.compressedBytes, true);
      const parsed = JSON.parse(decompressed) as CachedStoryData;
      return {
        ...raw,
        data: parsed,
      };
    }

    if (raw.data) {
      return {
        ...raw,
        data: raw.data,
      };
    }

    return undefined;
  }

  // =========================================================================
  // Stories CRUD
  // =========================================================================

  /**
   * Save a story to cache. When `CompressionStream` is available, only the
   * gzip-compressed payload (`compressedBytes`) is stored in IndexedDB without
   * duplicating the uncompressed `data` object on disk.
   */
  async saveStory(
    storyId: number,
    data: CachedStoryData,
    lastModified?: string,
  ): Promise<void> {
    const db = await this.getDb();
    const dataStr = JSON.stringify(data);
    const compressorAvailable =
      typeof CompressionStream !== "undefined" &&
      typeof DecompressionStream !== "undefined";

    if (!compressorAvailable && !this.loggedCompressionFallback) {
      this.loggedCompressionFallback = true;
      console.warn(
        "[StoryCacheDB] CompressionStream unavailable; storing story JSON uncompressed.",
      );
    }

    const compressedBytes = compressorAvailable
      ? await this.compress(dataStr)
      : undefined;
    const rawLength = new TextEncoder().encode(dataStr).byteLength;

    const story: StoredCachedStory = compressorAvailable
      ? {
          storyId,
          lastFetched: Date.now(),
          lastModified,
          size_bytes: compressedBytes!.byteLength,
          course_short: data.course_short,
          compressed: true,
          compressedBytes,
        }
      : {
          storyId,
          data,
          lastFetched: Date.now(),
          lastModified,
          size_bytes: rawLength,
          course_short: data.course_short,
          compressed: false,
        };

    try {
      await db.put("stories", story);
    } catch (error) {
      if (this.isQuotaExceededError(error)) {
        return Promise.reject({
          type: "quota_exceeded",
          message: "Storage quota exceeded",
          error,
        });
      }
      throw error;
    }
  }

  /**
   * Get a cached story by ID (transparently decompressing gzip bytes).
   */
  async getStory(storyId: number): Promise<CachedStory | undefined> {
    const db = await this.getDb();
    const raw = await db.get("stories", storyId);
    if (!raw) return undefined;
    return this.hydrateStory(raw);
  }

  /**
   * Get a cached story by ID without decompressing.
   * Useful when only metadata fields (e.g. storyId, course_short) are needed.
   */
  async getStoryMeta(
    storyId: number,
  ): Promise<
    | Pick<
        CachedStory,
        "storyId" | "course_short" | "size_bytes" | "compressed"
      >
    | undefined
  > {
    const db = await this.getDb();
    const story = await db.get("stories", storyId);
    if (!story) return undefined;
    return {
      storyId: story.storyId,
      course_short: story.course_short,
      size_bytes: story.size_bytes,
      compressed: story.compressed,
    };
  }

  /**
   * Checks whether a story and all of its referenced audio tracks are present
   * in IndexedDB. Returns false when any audio track is still missing so
   * interrupted or view-only cached stories can be downloaded/resumed.
   */
  async isStoryFullyCached(storyId: number): Promise<boolean> {
    const story = await this.getStory(storyId);
    if (!story) return false;

    const audioUrls = extractStoryAudioUrls(story.data.elements);
    for (const url of audioUrls) {
      const cachedAudio = await this.getCachedAudio(url);
      if (!cachedAudio) return false;
    }
    return true;
  }

  /**
   * Delete a cached story and clean up any cached audio tracks that are not
   * referenced by another remaining cached story.
   */
  async deleteStory(storyId: number): Promise<void> {
    const db = await this.getDb();
    const targetRaw = await db.get("stories", storyId);
    if (!targetRaw) return;

    let candidateAudioUrls = new Set<string>();
    try {
      const targetStory = await this.hydrateStory(targetRaw);
      if (targetStory) {
        candidateAudioUrls = new Set(
          extractStoryAudioUrls(targetStory.data.elements),
        );
      }
    } catch {
      // Proceed with deleting the story record even if hydration fails
    }

    await db.delete("stories", storyId);

    if (candidateAudioUrls.size === 0) return;

    const remainingStories = await this.listCachedStories();
    const referencedKeys = new Set<string>();
    for (const remaining of remainingStories) {
      if (remaining.storyId === storyId) continue;
      for (const url of extractStoryAudioUrls(remaining.data.elements)) {
        for (const key of this.getAudioKeyCandidates(url)) {
          referencedKeys.add(key);
        }
      }
    }

    const unsharedAudioUrls = new Set<string>();
    for (const url of candidateAudioUrls) {
      const isShared = this.getAudioKeyCandidates(url).some((key) =>
        referencedKeys.has(key),
      );
      if (!isShared) {
        unsharedAudioUrls.add(url);
      }
    }

    if (unsharedAudioUrls.size > 0) {
      await this.deleteAudioByUrls(unsharedAudioUrls);
    }
  }

  /**
   * List cached stories (hydrated), optionally filtered by course.
   */
  async listCachedStories(courseShort?: string): Promise<CachedStory[]> {
    const db = await this.getDb();

    const rawStories = courseShort
      ? await db
          .transaction("stories")
          .store.index("by_course")
          .getAll(courseShort)
      : await db.getAll("stories");

    const hydrated: CachedStory[] = [];
    for (const raw of rawStories) {
      const story = await this.hydrateStory(raw);
      if (story) hydrated.push(story);
    }
    return hydrated;
  }

  /**
   * Get total cache size across all stores.
   */
  async getCacheSize(): Promise<number> {
    const db = await this.getDb();
    let total = 0;

    const stories = await db.getAll("stories");
    total += stories.reduce((sum, s) => sum + (s.size_bytes || 0), 0);

    const audio = await db.getAll("audio");
    total += audio.reduce((sum, a) => sum + (a.size_bytes || 0), 0);

    const illustrations = await db.getAll("illustrations");
    total += illustrations.reduce((sum, i) => sum + (i.size_bytes || 0), 0);

    return total;
  }

  /**
   * Collects all audio store key variants currently referenced by remaining
   * cached stories so pruning never strips audio from a still-cached story.
   */
  private async getProtectedAudioKeysForRemainingStories(): Promise<
    Set<string>
  > {
    const protectedKeys = new Set<string>();
    const remainingStories = await this.listCachedStories();
    for (const story of remainingStories) {
      for (const url of extractStoryAudioUrls(story.data.elements)) {
        for (const key of this.getAudioKeyCandidates(url)) {
          protectedKeys.add(key);
        }
      }
    }
    return protectedKeys;
  }

  /**
   * Prune old entries older than maxAgeMs while keeping remaining stories'
   * audio intact and synchronizing affected course metadata.
   * Returns number of deleted entries.
   */
  async pruneOldEntries(maxAgeMs: number): Promise<number> {
    const db = await this.getDb();
    const cutoff = Date.now() - maxAgeMs;
    let deleted = 0;
    const affectedCourses = new Set<string>();
    const prunedStoryAudioCandidates = new Set<string>();

    const stories = await db.getAll("stories");
    for (const story of stories) {
      if (story.lastFetched < cutoff) {
        try {
          const hydrated = await this.hydrateStory(story);
          if (hydrated) {
            for (const url of extractStoryAudioUrls(hydrated.data.elements)) {
              for (const key of this.getAudioKeyCandidates(url)) {
                prunedStoryAudioCandidates.add(key);
              }
            }
          }
        } catch {
          // Ignore hydration errors during prune
        }
        await db.delete("stories", story.storyId);
        if (story.course_short) affectedCourses.add(story.course_short);
        deleted++;
      }
    }

    const protectedAudioKeys =
      await this.getProtectedAudioKeysForRemainingStories();

    const audio = await db.getAll("audio");
    for (const item of audio) {
      if (protectedAudioKeys.has(item.url)) continue;
      if (item.cachedAt < cutoff || prunedStoryAudioCandidates.has(item.url)) {
        await db.delete("audio", item.url);
        deleted++;
      }
    }

    const illustrations = await db.getAll("illustrations");
    for (const item of illustrations) {
      if (item.cachedAt < cutoff) {
        await db.delete("illustrations", item.url);
        deleted++;
      }
    }

    for (const courseShort of affectedCourses) {
      await this.syncCourseMetadata(courseShort, false);
    }

    return deleted;
  }

  // =========================================================================
  // Audio CRUD
  // =========================================================================

  /**
   * Cache audio from URL.
   */
  async cacheAudio(
    url: string,
    blob: ArrayBuffer,
    contentType: string,
  ): Promise<void> {
    const db = await this.getDb();
    const audio: CachedAudio = {
      url,
      blob,
      contentType,
      size_bytes: blob.byteLength,
      cachedAt: Date.now(),
    };

    try {
      await db.put("audio", audio);
    } catch (error) {
      if (this.isQuotaExceededError(error)) {
        return Promise.reject({
          type: "quota_exceeded",
          message: "Storage quota exceeded",
          error,
        });
      }
      throw error;
    }
  }

  /**
   * Build candidate lookup keys for an audio URL (raw relative key and full
   * Vercel Blob URL) so cache hits work regardless of caller URL format.
   */
  private getAudioKeyCandidates(url: string): string[] {
    const candidates = [url];
    if (url.startsWith(BLOB_PUBLIC_BASE)) {
      candidates.push(url.slice(BLOB_PUBLIC_BASE.length));
    } else if (
      !url.startsWith("http://") &&
      !url.startsWith("https://") &&
      !url.startsWith("blob:") &&
      !url.startsWith("/")
    ) {
      candidates.push(`${BLOB_PUBLIC_BASE}${url}`);
    }
    return candidates;
  }

  /**
   * Get cached audio by URL.
   */
  async getCachedAudio(url: string): Promise<ArrayBuffer | undefined> {
    const db = await this.getDb();
    for (const key of this.getAudioKeyCandidates(url)) {
      const audio = await db.get("audio", key);
      if (audio?.blob) return audio.blob;
    }
    return undefined;
  }

  /**
   * Delete cached audio (removing both raw and full-URL key variants if present).
   */
  async deleteAudio(url: string): Promise<void> {
    const db = await this.getDb();
    for (const key of this.getAudioKeyCandidates(url)) {
      await db.delete("audio", key);
    }
  }

  /**
   * Clear all cached audio.
   */
  async clearAllAudio(): Promise<void> {
    const db = await this.getDb();
    await db.clear("audio");
  }

  /**
   * Delete all cached audio entries matching the given URLs.
   */
  async deleteAudioByUrls(urls: Set<string>): Promise<number> {
    const db = await this.getDb();
    let deleted = 0;
    for (const url of urls) {
      for (const key of this.getAudioKeyCandidates(url)) {
        const exists = await db.get("audio", key);
        if (exists) {
          await db.delete("audio", key);
          deleted++;
        }
      }
    }
    return deleted;
  }

  // =========================================================================
  // Illustrations CRUD
  // =========================================================================

  /**
   * Cache illustration from URL.
   */
  async cacheIllustration(
    url: string,
    blob: ArrayBuffer,
    contentType: string,
  ): Promise<void> {
    const db = await this.getDb();
    const illustration: CachedIllustration = {
      url,
      blob,
      contentType,
      size_bytes: blob.byteLength,
      cachedAt: Date.now(),
    };

    try {
      await db.put("illustrations", illustration);
    } catch (error) {
      if (this.isQuotaExceededError(error)) {
        return Promise.reject({
          type: "quota_exceeded",
          message: "Storage quota exceeded",
          error,
        });
      }
      throw error;
    }
  }

  /**
   * Get cached illustration by URL.
   */
  async getCachedIllustration(url: string): Promise<ArrayBuffer | undefined> {
    const db = await this.getDb();
    const illustration = await db.get("illustrations", url);
    return illustration?.blob;
  }

  /**
   * Delete cached illustration.
   */
  async deleteIllustration(url: string): Promise<void> {
    const db = await this.getDb();
    await db.delete("illustrations", url);
  }

  /**
   * Clear all cached illustrations.
   */
  async clearAllIllustrations(): Promise<void> {
    const db = await this.getDb();
    await db.clear("illustrations");
  }

  // =========================================================================
  // Progress CRUD
  // =========================================================================

  /**
   * Get cached progress for a course.
   */
  async getProgress(courseShort: string): Promise<Record<string, number>> {
    const db = await this.getDb();
    const progress = await db.get("progress", courseShort);
    return progress?.doneMap || {};
  }

  /**
   * Save progress for a course.
   */
  async saveProgress(
    courseShort: string,
    doneMap: Record<string, number>,
  ): Promise<void> {
    const db = await this.getDb();
    const progress: CachedProgress = {
      courseShort,
      doneMap,
      lastSynced: Date.now(),
    };

    await db.put("progress", progress);
  }

  /**
   * Mark a story as done (offline) for a course.
   */
  async markOfflineDone(courseShort: string, storyId: number): Promise<void> {
    const db = await this.getDb();
    const progress = await db.get("progress", courseShort);
    const doneMap = progress?.doneMap || {};
    doneMap[String(storyId)] = Date.now();

    await this.saveProgress(courseShort, doneMap);
  }

  // =========================================================================
  // Pending Queue CRUD
  // =========================================================================

  /**
   * Enqueue an operation.
   */
  async enqueue(
    op: Omit<PendingOperation, "id" | "createdAt" | "retries">,
  ): Promise<number> {
    const db = await this.getDb();
    const operation: PendingOperation = {
      ...op,
      createdAt: Date.now(),
      retries: 0,
    };

    try {
      const id = await db.add("pendingQueue", operation);
      notifyOfflineQueueUpdated("enqueue");
      return id;
    } catch (error) {
      if (this.isQuotaExceededError(error)) {
        return Promise.reject({
          type: "quota_exceeded",
          message: "Storage quota exceeded",
          error,
        });
      }
      throw error;
    }
  }

  /**
   * Dequeue the oldest operation.
   */
  async dequeue(): Promise<PendingOperation | undefined> {
    const db = await this.getDb();
    const tx = db.transaction("pendingQueue", "readwrite");
    const index = tx.store.index("by_created");
    const cursor = await index.openCursor(null, "next");
    if (!cursor) return undefined;

    const { value } = cursor;
    await cursor.delete();
    await tx.done;
    notifyOfflineQueueUpdated();
    return value;
  }

  /**
   * Peek at all pending operations without removing them.
   */
  async peekAll(): Promise<PendingOperation[]> {
    const db = await this.getDb();
    const index = db.transaction("pendingQueue").store.index("by_created");
    return index.getAll();
  }

  /**
   * Flush all pending operations (clear the queue).
   */
  async flushAll(): Promise<void> {
    const db = await this.getDb();
    await db.clear("pendingQueue");
    notifyOfflineQueueUpdated();
  }

  /**
   * Delete a specific pending operation by its auto-increment id.
   */
  async dequeueById(id: number): Promise<void> {
    const db = await this.getDb();
    await db.delete("pendingQueue", id);
    notifyOfflineQueueUpdated();
  }

  /**
   * Mark a pending operation as permanently failed (retries exhausted).
   * We store retries = 99 as the sentinel value.
   */
  async markFailed(id: number): Promise<void> {
    const db = await this.getDb();
    const existing = await db.get("pendingQueue", id);
    if (existing) {
      await db.put("pendingQueue", { ...existing, retries: 99 });
      notifyOfflineQueueUpdated();
    }
  }

  /**
   * Increment retry count on a pending operation.
   */
  async updateRetries(id: number, retries: number): Promise<void> {
    const db = await this.getDb();
    const existing = await db.get("pendingQueue", id);
    if (existing) {
      await db.put("pendingQueue", { ...existing, retries });
    }
  }

  /**
   * Get count of pending operations.
   */
  async getPendingCount(): Promise<number> {
    const db = await this.getDb();
    const index = db.transaction("pendingQueue").store.index("by_created");
    return index.count();
  }

  /**
   * Get count of permanently failed operations (retries >= 99).
   */
  async getFailedCount(): Promise<number> {
    const db = await this.getDb();
    const all = await db.getAll("pendingQueue");
    return all.filter((op) => (op.retries ?? 0) >= 99).length;
  }

  // =========================================================================
  // Courses CRUD
  // =========================================================================

  /**
   * Mark a course as downloaded.
   */
  async markCourseDownloaded(
    courseShort: string,
    storyCount: number,
    totalSizeBytes: number,
  ): Promise<void> {
    const db = await this.getDb();
    const course: CachedCourse = {
      courseShort,
      downloadedAt: Date.now(),
      storyCount,
      totalSizeBytes,
    };

    await db.put("courses", course);
  }

  /**
   * Get cached course metadata.
   */
  async getCourse(courseShort: string): Promise<CachedCourse | undefined> {
    const db = await this.getDb();
    return db.get("courses", courseShort);
  }

  /**
   * Recomputes a course's cached story count and total byte size (stories +
   * their cached audio) and updates or removes the `courses` store entry.
   */
  async syncCourseMetadata(
    courseShort: string,
    createIfMissing = false,
  ): Promise<void> {
    const db = await this.getDb();
    const existing = await db.get("courses", courseShort);
    const courseStories = await this.listCachedStories(courseShort);

    if (courseStories.length === 0) {
      if (existing) {
        await db.delete("courses", courseShort);
      }
      return;
    }

    if (!existing && !createIfMissing) {
      return;
    }

    let totalBytes = 0;
    const seenAudioUrls = new Set<string>();
    for (const story of courseStories) {
      totalBytes += story.size_bytes || 0;
      for (const audioUrl of extractStoryAudioUrls(story.data.elements)) {
        if (seenAudioUrls.has(audioUrl)) continue;
        seenAudioUrls.add(audioUrl);
        for (const key of this.getAudioKeyCandidates(audioUrl)) {
          const audioEntry = await db.get("audio", key);
          if (audioEntry) {
            totalBytes += audioEntry.size_bytes || 0;
            break;
          }
        }
      }
    }

    await this.markCourseDownloaded(
      courseShort,
      courseStories.length,
      totalBytes,
    );
  }

  /**
   * Remove a course from cache, including its stories, audio,
   * illustrations, and progress.
   */
  async removeCourse(courseShort: string): Promise<void> {
    const db = await this.getDb();

    const audioUrls = new Set<string>();
    const illustrationUrls = new Set<string>();

    const courseStories = await this.listCachedStories(courseShort);
    for (const story of courseStories) {
      for (const audioUrl of extractStoryAudioUrls(story.data.elements)) {
        audioUrls.add(audioUrl);
      }

      const illus = story.data.illustrations;
      if (illus?.active) illustrationUrls.add(illus.active);
      if (illus?.gilded) illustrationUrls.add(illus.gilded);
      if (illus?.locked) illustrationUrls.add(illus.locked);

      await db.delete("stories", story.storyId);
    }

    await this.deleteAudioByUrls(audioUrls);

    for (const url of illustrationUrls) {
      const exists = await db.get("illustrations", url);
      if (exists) await db.delete("illustrations", url);
    }

    await db.delete("courses", courseShort);
    await db.delete("progress", courseShort);
  }

  /**
   * Clears cached offline content (`stories`, `audio`, `illustrations`,
   * `courses`) without deleting unsynced learner progress (`pendingQueue`,
   * `progress`).
   */
  async clearContentCache(): Promise<void> {
    const db = await this.getDb();
    await db.clear("stories");
    await db.clear("audio");
    await db.clear("illustrations");
    await db.clear("courses");
  }

  // =========================================================================
  // Utility Methods
  // =========================================================================

  /**
   * Check if error is QuotaExceededError across DOMException / Error / code shapes.
   */
  private isQuotaExceededError(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;
    const maybeErr = error as { name?: unknown; code?: unknown };
    if (
      maybeErr.name === "QuotaExceededError" ||
      maybeErr.name === "NS_ERROR_DOM_QUOTA_REACHED"
    ) {
      return true;
    }
    if (maybeErr.code === 22 || maybeErr.code === 1014) {
      return true;
    }
    return false;
  }

  /**
   * Check if browser is online.
   */
  isOnline(): boolean {
    if (
      typeof navigator === "undefined" ||
      typeof navigator.onLine !== "boolean"
    )
      return true;
    return navigator.onLine;
  }

  // ─── Storage quota & compression ─────────────────────────────────────

  /**
   * Estimate available storage via the StorageManager API.
   * Returns { usage, quota } in bytes, or null if unavailable.
   */
  async getStorageEstimate(): Promise<{ usage: number; quota: number } | null> {
    if (typeof navigator === "undefined" || !("storage" in navigator)) {
      return null;
    }
    try {
      const estimate = await navigator.storage.estimate();
      return {
        usage: estimate.usage ?? 0,
        quota: estimate.quota ?? 0,
      };
    } catch {
      return null;
    }
  }

  /**
   * Returns the percentage of storage quota used (0–100), or null if not
   * available. Useful for showing a "storage almost full" warning.
   */
  async getStorageUsedPercent(): Promise<number | null> {
    const est = await this.getStorageEstimate();
    if (!est || est.quota === 0) return null;
    return Math.round((est.usage / est.quota) * 100);
  }

  /**
   * Prune old cached entries when storage is running low. Removes the oldest
   * stories first (by lastFetched), cleans up only unreferenced audio tracks,
   * and updates affected course metadata so remaining stories never lose audio.
   *
   * Returns the number of pruned entries.
   */
  async autoPruneIfNeeded(
    thresholdPercent = 80,
    batchSize = 20,
  ): Promise<number> {
    const pct = await this.getStorageUsedPercent();
    if (pct === null || pct < thresholdPercent) return 0;

    const db = await this.getDb();
    let pruned = 0;
    const affectedCourses = new Set<string>();
    const prunedStoryAudioCandidates = new Set<string>();

    const stories = await db.getAll("stories");
    stories.sort((a, b) => a.lastFetched - b.lastFetched);
    for (const story of stories.slice(0, batchSize)) {
      try {
        const hydrated = await this.hydrateStory(story);
        if (hydrated) {
          for (const url of extractStoryAudioUrls(hydrated.data.elements)) {
            for (const key of this.getAudioKeyCandidates(url)) {
              prunedStoryAudioCandidates.add(key);
            }
          }
        }
      } catch {
        // Ignore hydration errors during prune
      }
      await db.delete("stories", story.storyId);
      if (story.course_short) affectedCourses.add(story.course_short);
      pruned++;
    }

    const protectedAudioKeys =
      await this.getProtectedAudioKeysForRemainingStories();

    for (const key of prunedStoryAudioCandidates) {
      if (protectedAudioKeys.has(key)) continue;
      const existing = await db.get("audio", key);
      if (existing) {
        await db.delete("audio", key);
        pruned++;
      }
    }

    const audio = await db.getAll("audio");
    audio.sort((a, b) => a.cachedAt - b.cachedAt);
    let orphanAudioPruned = 0;
    for (const item of audio) {
      if (orphanAudioPruned >= batchSize) break;
      if (protectedAudioKeys.has(item.url)) continue;
      await db.delete("audio", item.url);
      orphanAudioPruned++;
      pruned++;
    }

    const illustrations = await db.getAll("illustrations");
    illustrations.sort((a, b) => a.cachedAt - b.cachedAt);
    for (const item of illustrations.slice(0, batchSize)) {
      await db.delete("illustrations", item.url);
      pruned++;
    }

    for (const courseShort of affectedCourses) {
      await this.syncCourseMetadata(courseShort, false);
    }

    if (pruned > 0) {
      notifyOfflineCacheUpdated();
    }

    return pruned;
  }

  // ─── Compression (gzip) ─────────────────────────────────────────

  /**
   * Compress a string to a gzip ArrayBuffer.
   * Falls back to uncompressed bytes if CompressionStream is unavailable.
   */
  private async compress(data: string): Promise<ArrayBuffer | Uint8Array> {
    if (typeof CompressionStream === "undefined") {
      return new TextEncoder().encode(data);
    }
    const stream = new CompressionStream("gzip");
    const writer = stream.writable.getWriter();
    const [output] = await Promise.all([
      new Response(stream.readable).arrayBuffer(),
      (async () => {
        await writer.write(new TextEncoder().encode(data) as BufferSource);
        await writer.close();
      })(),
    ]);
    return output;
  }

  /**
   * Decompress a gzip ArrayBuffer back to a string.
   * If wasCompressed is false, assumes raw bytes (fallback path).
   */
  private async decompress(
    data: ArrayBuffer | Uint8Array,
    wasCompressed: boolean,
  ): Promise<string> {
    if (!wasCompressed) return new TextDecoder().decode(data);
    if (typeof DecompressionStream === "undefined") {
      return new TextDecoder().decode(data);
    }
    const stream = new DecompressionStream("gzip");
    const writer = stream.writable.getWriter();
    const chunk = data instanceof Uint8Array ? data : new Uint8Array(data);
    const [output] = await Promise.all([
      new Response(stream.readable).text(),
      (async () => {
        await writer.write(chunk as BufferSource);
        await writer.close();
      })(),
    ]);
    return output;
  }
}

// Singleton instance
let instance: StoryCacheDB | null = null;

/**
 * Get or create the singleton database instance.
 */
export function getStoryCacheDB(): StoryCacheDB {
  if (!instance) {
    instance = new StoryCacheDB();
  }
  return instance;
}

/**
 * Reset the singleton instance. Used only in tests for isolation.
 */
export function resetStoryCacheDB(): void {
  instance = null;
}
