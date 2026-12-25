import { useCallback, useState } from "react";
import {
  BLOB_PUBLIC_BASE,
  extractStoryAudioUrls,
  getStoryCacheDB,
  resolveAudioNetworkUrl,
} from "./db";

export { BLOB_PUBLIC_BASE, extractStoryAudioUrls, resolveAudioNetworkUrl };

/**
 * Maximum concurrent downloads for audio.
 */
const MAX_CONCURRENT_DOWNLOADS = 3;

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
    const urls = extractStoryAudioUrls(elements);

    for (let i = 0; i < urls.length; i += MAX_CONCURRENT_DOWNLOADS) {
      const batch = urls.slice(i, i + MAX_CONCURRENT_DOWNLOADS);
      await Promise.allSettled(batch.map((url) => this.downloadAudio(url)));
    }
  }

  /**
   * Download a single audio file and cache it under its original key.
   * Skips if already cached.
   */
  private async downloadAudio(url: string): Promise<void> {
    const cached = await this.db.getCachedAudio(url);
    if (cached) return;

    const fetchUrl =
      typeof window !== "undefined" ? resolveAudioNetworkUrl(url) : url;

    try {
      const isCrossOrigin =
        fetchUrl.startsWith("http://") || fetchUrl.startsWith("https://");
      const response = await fetch(
        fetchUrl,
        isCrossOrigin ? { mode: "cors", credentials: "omit" } : undefined,
      );
      if (!response.ok || response.type === "opaque") {
        console.warn(
          `Failed to fetch audio: ${fetchUrl}`,
          `status ${response.status}`,
        );
        return;
      }

      const blob = await response.arrayBuffer();
      const contentType = response.headers.get("content-type") || "audio/mpeg";

      await this.db.cacheAudio(url, blob, contentType);
    } catch (error) {
      console.error(`Failed to cache audio: ${fetchUrl}`, error);
    }
  }

  /**
   * Get a cached audio URL as a Blob URL for playback.
   * Returns null if not cached.
   */
  async getCachedAudioUrl(url: string): Promise<string | null> {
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
    const urls = extractStoryAudioUrls(elements);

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

  const getCachedUrl = async (url: string): Promise<string | null> => {
    const result = await audioCache.getCachedAudioUrl(url);
    if (result) {
      setCachedUrls((prev) => new Map(prev).set(url, result));
    }
    return result;
  };

  const getStoryAudio = async (
    elements: unknown[],
  ): Promise<Map<string, string | null>> => {
    const urls = await audioCache.getStoryAudioUrls(elements);
    setCachedUrls(urls);
    return urls;
  };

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
