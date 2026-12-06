import { getStoryCacheDB } from "./db";
import { useState, useCallback } from "react";

/**
 * Maximum concurrent downloads for audio.
 */
const MAX_CONCURRENT_DOWNLOADS = 3;

/**
 * Extract audio URLs from story elements (the raw JSON structure
 * returned by Convex). Each element may have `audio.url`.
 */
function extractAudioUrls(elements: unknown[]): string[] {
  const urls = new Set<string>();

  for (const element of elements) {
    if (!element || typeof element !== "object") continue;
    const el = element as Record<string, unknown>;
    const audio = el.audio as { url?: string } | undefined;
    if (audio && typeof audio.url === "string" && audio.url.length > 0) {
      urls.add(audio.url);
    }
  }

  return Array.from(urls);
}

/**
 * Audio cache manager for web (IndexedDB backend).
 */
export class AudioCache {
  private db = getStoryCacheDB();
  private blobUrls = new Map<string, string>();

  /**
   * Prefetch all audio from story elements (raw JSON from Convex).
   * Respects MAX_CONCURRENT_DOWNLOADS limit.
   */
  async prefetchStoryAudio(elements: unknown[]): Promise<void> {
    const urls = extractAudioUrls(elements);

    // Download in batches of MAX_CONCURRENT_DOWNLOADS
    for (let i = 0; i < urls.length; i += MAX_CONCURRENT_DOWNLOADS) {
      const batch = urls.slice(i, i + MAX_CONCURRENT_DOWNLOADS);
      await Promise.allSettled(batch.map((url) => this.downloadAudio(url)));
    }
  }

  /**
   * Download a single audio file and cache it.
   * Skips if already cached.
   */
  private async downloadAudio(url: string): Promise<void> {
    // Avoid downloading if already cached
    const cached = await this.db.getCachedAudio(url);
    if (cached) return;

    try {
      const response = await fetch(url);
      if (!response.ok) {
        console.warn(
          `Failed to fetch audio: ${url}`,
          `status ${response.status}`,
        );
        return; // Don't cache failed responses
      }

      const blob = await response.arrayBuffer();
      const contentType = response.headers.get("content-type") || "audio/mpeg";

      await this.db.cacheAudio(url, blob, contentType);
    } catch (error) {
      // Network errors, aborted fetches — don't cache partial data
      console.error(`Failed to cache audio: ${url}`, error);
    }
  }

  /**
   * Get a cached audio URL as a Blob URL for playback.
   * Returns null if not cached.
   */
  async getCachedAudioUrl(url: string): Promise<string | null> {
    // Check if we already created a blob URL for this
    if (this.blobUrls.has(url)) {
      return this.blobUrls.get(url) || null;
    }

    const blob = await this.db.getCachedAudio(url);
    if (!blob) return null;

    const blobUrl = URL.createObjectURL(
      new Blob([blob], { type: "audio/mpeg" }),
    );
    this.blobUrls.set(url, blobUrl);
    return blobUrl;
  }

  /**
   * Get all cached audio for a story.
   */
  async getStoryAudioUrls(
    elements: unknown[],
  ): Promise<Map<string, string | null>> {
    const result = new Map<string, string | null>();
    const urls = extractAudioUrls(elements);

    for (const url of urls) {
      const cachedUrl = await this.getCachedAudioUrl(url);
      result.set(url, cachedUrl);
    }

    return result;
  }

  /**
   * Clean up all blob URLs to prevent memory leaks.
   * Should be called when component unmounts.
   */
  cleanup(): void {
    for (const url of this.blobUrls.values()) {
      URL.revokeObjectURL(url);
    }
    this.blobUrls.clear();
  }

  /**
   * Clear all cached audio.
   */
  async clearAll(): Promise<void> {
    this.cleanup();
    await this.db.clearAllAudio();
  }
}

/**
 * Singleton instance.
 */
let audioCacheInstance: AudioCache | null = null;

/**
 * Get or create the audio cache instance.
 */
export function getAudioCache(): AudioCache {
  if (!audioCacheInstance) {
    audioCacheInstance = new AudioCache();
  }
  return audioCacheInstance;
}

/**
 * Reset the singleton instance. Used only in tests for isolation.
 */
export function resetAudioCache(): void {
  audioCacheInstance = null;
}

/**
 * Resolve an audio URL to a cached blob URL if available.
 * Returns the blob URL if cached, otherwise null.
 * This is a standalone helper that can be used outside of React.
 */
export async function resolveOfflineAudioUrl(
  url: string,
): Promise<string | null> {
  return getAudioCache().getCachedAudioUrl(url);
}

/**
 * React hook for audio caching.
 * Returns audio playback URLs with caching support.
 */
export function useAudioCache() {
  const audioCache = getAudioCache();
  const [cachedUrls, setCachedUrls] = useState<Map<string, string | null>>(
    new Map(),
  );

  /**
   * Get cached audio URL for a story element.
   */
  const getCachedUrl = async (url: string): Promise<string | null> => {
    const result = await audioCache.getCachedAudioUrl(url);
    if (result) {
      setCachedUrls((prev) => new Map(prev).set(url, result));
    }
    return result;
  };

  /**
   * Get all cached audio URLs for story elements.
   */
  const getStoryAudio = async (
    elements: unknown[],
  ): Promise<Map<string, string | null>> => {
    const urls = await audioCache.getStoryAudioUrls(elements);
    setCachedUrls(urls);
    return urls;
  };

  /**
   * Clean up blob URLs on unmount.
   */
  const cleanup = useCallback(() => {
    audioCache.cleanup();
    setCachedUrls(new Map());
  }, [audioCache]);

  return {
    getCachedUrl,
    getStoryAudio,
    cleanup,
    cachedUrls,
  };
}
