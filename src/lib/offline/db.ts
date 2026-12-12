import { openDB, type DBSchema, type IDBPDatabase } from "idb";

/**
 * Database schema for offline story caching.
 */
interface StoryCacheDBSchema extends DBSchema {
  stories: {
    key: number;
    value: CachedStory;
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
 * Cached story in IndexedDB.
 */
export interface CachedStory {
  storyId: number;
  data: CachedStoryData;
  lastFetched: number;
  /** Server-side last-modified timestamp, if available. */
  lastModified?: string;
  size_bytes: number;
  course_short: string;
  /** Whether the data field is gzip-compressed. */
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

  /**
   * Get or create the database instance.
   */
  async getDb(): Promise<IDBPDatabase<StoryCacheDBSchema>> {
    if (this.db) return this.db;

    this.db = await openDB<StoryCacheDBSchema>(DB_NAME, DB_VERSION, {
      upgrade(db, _oldVersion, _newVersion, _transaction) {
        // Stories store
        if (!db.objectStoreNames.contains("stories")) {
          const storiesStore = db.createObjectStore("stories", {
            keyPath: "storyId",
          });
          storiesStore.createIndex("by_course", "course_short");
        }

        // Audio store
        if (!db.objectStoreNames.contains("audio")) {
          db.createObjectStore("audio", { keyPath: "url" });
        }

        // Illustrations store
        if (!db.objectStoreNames.contains("illustrations")) {
          db.createObjectStore("illustrations", { keyPath: "url" });
        }

        // Progress store
        if (!db.objectStoreNames.contains("progress")) {
          db.createObjectStore("progress", { keyPath: "courseShort" });
        }

        // Pending queue store
        if (!db.objectStoreNames.contains("pendingQueue")) {
          const queueStore = db.createObjectStore("pendingQueue", {
            keyPath: "id",
            autoIncrement: true,
          });
          queueStore.createIndex("by_created", "createdAt");
        }

        // Courses store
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

  // =========================================================================
  // Stories CRUD
  // =========================================================================

  /**
   * Save a story to cache.
   */
  async saveStory(
    storyId: number,
    data: CachedStoryData,
    lastModified?: string,
  ): Promise<void> {
    const db = await this.getDb();
    const dataStr = JSON.stringify(data);
    const compressorAvailable = typeof CompressionStream !== "undefined";
    const compressedBytes = compressorAvailable
      ? await this.compress(dataStr)
      : new TextEncoder().encode(dataStr);

    const story: CachedStory = {
      storyId,
      data,
      lastFetched: Date.now(),
      lastModified,
      size_bytes: compressedBytes.byteLength,
      course_short: data.course_short,
      compressed: compressorAvailable,
      compressedBytes,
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
   * Get a cached story by ID.
   */
  async getStory(storyId: number): Promise<CachedStory | undefined> {
    const db = await this.getDb();
    const story = await db.get("stories", storyId);
    if (!story) return undefined;

    // Decompress if stored compressed
    if (story.compressed && story.compressedBytes) {
      const decompressed = await this.decompress(
        story.compressedBytes,
        true,
      );
      story.data = JSON.parse(decompressed);
    }

    return story;
  }

  /**
   * Get a cached story by ID without decompressing.
   * Useful when only metadata fields (e.g. storyId, course_short) are needed.
   */
  async getStoryMeta(
    storyId: number,
  ): Promise<Pick<CachedStory, "storyId" | "course_short" | "size_bytes" | "compressed"> | undefined> {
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
   * Delete a cached story.
   */
  async deleteStory(storyId: number): Promise<void> {
    const db = await this.getDb();
    await db.delete("stories", storyId);
  }

  /**
   * List cached stories, optionally filtered by course.
   */
  async listCachedStories(courseShort?: string): Promise<CachedStory[]> {
    const db = await this.getDb();

    if (courseShort) {
      const index = db.transaction("stories").store.index("by_course");
      return index.getAll(courseShort);
    }

    return db.getAll("stories");
  }

  /**
   * Get total cache size across all stores.
   */
  async getCacheSize(): Promise<number> {
    const db = await this.getDb();
    let total = 0;

    // Count stories
    const stories = await db.getAll("stories");
    total += stories.reduce((sum, s) => sum + (s.size_bytes || 0), 0);

    // Count audio
    const audio = await db.getAll("audio");
    total += audio.reduce((sum, a) => sum + (a.size_bytes || 0), 0);

    // Count illustrations
    const illustrations = await db.getAll("illustrations");
    total += illustrations.reduce((sum, i) => sum + (i.size_bytes || 0), 0);

    return total;
  }

  /**
   * Prune old entries older than maxAgeMs.
   * Returns number of deleted entries.
   */
  async pruneOldEntries(maxAgeMs: number): Promise<number> {
    const db = await this.getDb();
    const cutoff = Date.now() - maxAgeMs;
    let deleted = 0;

    // Prune stories
    const stories = await db.getAll("stories");
    for (const story of stories) {
      if (story.lastFetched < cutoff) {
        await db.delete("stories", story.storyId);
        deleted++;
      }
    }

    // Prune audio
    const audio = await db.getAll("audio");
    for (const item of audio) {
      if (item.cachedAt < cutoff) {
        await db.delete("audio", item.url);
        deleted++;
      }
    }

    // Prune illustrations
    const illustrations = await db.getAll("illustrations");
    for (const item of illustrations) {
      if (item.cachedAt < cutoff) {
        await db.delete("illustrations", item.url);
        deleted++;
      }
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
   * Get cached audio by URL.
   */
  async getCachedAudio(url: string): Promise<ArrayBuffer | undefined> {
    const db = await this.getDb();
    const audio = await db.get("audio", url);
    return audio?.blob;
  }

  /**
   * Delete cached audio.
   */
  async deleteAudio(url: string): Promise<void> {
    const db = await this.getDb();
    await db.delete("audio", url);
  }

  /**
   * Clear all cached audio.
   */
  async clearAllAudio(): Promise<void> {
    const db = await this.getDb();
    await db.clear("audio");
  }

  /**
   * Collect all audio URLs that match the given set of story IDs
   * by scanning the audio store keys.
   * Returns URLs that were deleted.
   */
  async deleteAudioByUrls(urls: Set<string>): Promise<number> {
    const db = await this.getDb();
    let deleted = 0;
    for (const url of urls) {
      const exists = await db.get("audio", url);
      if (exists) {
        await db.delete("audio", url);
        deleted++;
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
      return await db.add("pendingQueue", operation);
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
  }

  /**
   * Delete a specific pending operation by its auto-increment id.
   */
  async dequeueById(id: number): Promise<void> {
    const db = await this.getDb();
    await db.delete("pendingQueue", id);
  }

  /**
   * Mark a pending operation as permanently failed (retries exhausted).
   * We store retries = MAX_RETRIES as the sentinel value.
   */
  async markFailed(id: number): Promise<void> {
    const db = await this.getDb();
    const existing = await db.get("pendingQueue", id);
    if (existing) {
      await db.put("pendingQueue", { ...existing, retries: 99 });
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
   * Remove a course from cache, including its stories, audio,
   * illustrations, and progress.
   */
  async removeCourse(courseShort: string): Promise<void> {
    const db = await this.getDb();

    // Collect audio and illustration URLs from the course's stories,
    // then delete them together with the stories.
    const audioUrls = new Set<string>();
    const illustrationUrls = new Set<string>();

    const stories = await db.getAll("stories");
    for (const story of stories) {
      if (story.course_short !== courseShort) continue;

      // Collect audio URLs from story elements
      const elements = story.data.elements as unknown[];
      for (const element of elements) {
        const el = element as Record<string, unknown>;
        const audio = el?.audio as { url?: string } | undefined;
        if (audio?.url) audioUrls.add(audio.url);
      }

      // Collect illustration URLs from story data
      const illus = story.data.illustrations;
      if (illus?.active) illustrationUrls.add(illus.active);
      if (illus?.gilded) illustrationUrls.add(illus.gilded);
      if (illus?.locked) illustrationUrls.add(illus.locked);

      await db.delete("stories", story.storyId);
    }

    // Delete associated audio
    for (const url of audioUrls) {
      const exists = await db.get("audio", url);
      if (exists) await db.delete("audio", url);
    }

    // Delete associated illustrations
    for (const url of illustrationUrls) {
      const exists = await db.get("illustrations", url);
      if (exists) await db.delete("illustrations", url);
    }

    // Delete course metadata and progress
    await db.delete("courses", courseShort);
    await db.delete("progress", courseShort);
  }

  // =========================================================================
  // Utility Methods
  // =========================================================================

  /**
   * Check if error is QuotaExceededError.
   */
  private isQuotaExceededError(error: unknown): boolean {
    if (error instanceof Error) {
      return (
        error.name === "QuotaExceededError" ||
        error.name === "NS_ERROR_DOM_QUOTA_REACHED"
      );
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
   * entries first (by lastFetched / cachedAt) until usage drops below
   * thresholdPercent (default: 80%).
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

    // Prune stories: oldest first
    const stories = await db.getAll("stories");
    stories.sort((a, b) => a.lastFetched - b.lastFetched);
    for (const story of stories.slice(0, batchSize)) {
      await db.delete("stories", story.storyId);
      pruned++;
    }

    // Prune audio: oldest first
    const audio = await db.getAll("audio");
    audio.sort((a, b) => a.cachedAt - b.cachedAt);
    for (const item of audio.slice(0, batchSize)) {
      await db.delete("audio", item.url);
      pruned++;
    }

    // Prune illustrations: oldest first
    const illustrations = await db.getAll("illustrations");
    illustrations.sort((a, b) => a.cachedAt - b.cachedAt);
    for (const item of illustrations.slice(0, batchSize)) {
      await db.delete("illustrations", item.url);
      pruned++;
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
    const [output] = await Promise.all([
      new Response(stream.readable).text(),
      (async () => {
        await writer.write(data as BufferSource);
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
