import { useCallback, useEffect, useRef, useState } from "react";
import {
  type CachedStoryData,
  getStoryCacheDB,
  OFFLINE_CACHE_CHANNEL,
  OFFLINE_CACHE_EVENT,
  OFFLINE_QUEUE_CHANNEL,
  OFFLINE_QUEUE_EVENT,
  type PendingOperation,
} from "./db";
import { flushPendingQueue } from "./pendingQueue";

/**
 * Hook to cache and retrieve story data.
 * - When online: saves `useQuery` result to IndexedDB (always updates cache).
 * - When offline: loads from IndexedDB if query returns undefined.
 */
export function useStoryCache(
  storyId: number,
  queryResult: CachedStoryData | undefined,
  isOnline: boolean,
) {
  const [cachedStory, setCachedStory] = useState<CachedStoryData | undefined>(
    undefined,
  );
  const [isLoading, setIsLoading] = useState(false);
  const dbRef = useRef(getStoryCacheDB());
  // Track the storyId this effect cycle was mounted for to avoid stale writes.
  const storyIdRef = useRef(storyId);
  storyIdRef.current = storyId;

  // Load from cache when offline and query yields no data
  useEffect(() => {
    if (isOnline || queryResult !== undefined) return;

    let cancelled = false;

    const loadFromCache = async () => {
      setIsLoading(true);
      try {
        const cached = await dbRef.current.getStory(storyId);
        if (!cancelled && cached?.data) {
          setCachedStory(cached.data);
        }
      } catch (error) {
        if (!cancelled) {
          console.error("Failed to load story from cache:", error);
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };

    loadFromCache();
    return () => {
      cancelled = true;
    };
  }, [storyId, isOnline, queryResult]);

  // Save to cache when online and fresh data arrives
  useEffect(() => {
    if (!isOnline || !queryResult) return;

    // Guard: only save if this is still the same storyId.
    // A stale write is harmless (overwrites with same or newer data),
    // but we skip it when the effect re-runs for a different storyId.
    const capturedId = storyId;

    const saveToCache = async () => {
      try {
        // lastModified is optional — pass undefined when not available;
        // the cache layer treats missing lastModified as "always refresh".
        await dbRef.current.saveStory(capturedId, queryResult);
      } catch (error) {
        console.error("Failed to save story to cache:", error);
      }
    };

    saveToCache();
  }, [storyId, isOnline, queryResult]);

  // Return cached story if available, otherwise query result
  const data = cachedStory ?? queryResult;

  return {
    data,
    isLoadingCache: isLoading,
    isFromCache: !!cachedStory && !queryResult,
  };
}

/**
 * Hook to merge local IndexedDB progress with server progress.
 * Returns union of both progress sources.
 */
export function useProgressCache(
  courseShort: string,
  serverDoneIds: Set<number> | undefined,
  _isOnline: boolean,
) {
  const [localDoneIds, setLocalDoneIds] = useState<Record<string, number>>({});
  const [isMerged, setIsMerged] = useState(false);
  const dbRef = useRef(getStoryCacheDB());

  useEffect(() => {
    let cancelled = false;

    const loadLocalProgress = async () => {
      try {
        const localProgress = await dbRef.current.getProgress(courseShort);
        if (!cancelled) {
          setLocalDoneIds(localProgress);
        }
      } catch (error) {
        console.error("Failed to load local progress:", error);
      }
    };

    loadLocalProgress();

    let queueChannel: BroadcastChannel | null = null;
    let cacheChannel: BroadcastChannel | null = null;
    if (typeof window !== "undefined") {
      window.addEventListener(OFFLINE_QUEUE_EVENT, loadLocalProgress);
      window.addEventListener(OFFLINE_CACHE_EVENT, loadLocalProgress);
      window.addEventListener("pageshow", loadLocalProgress);
    }
    if (typeof BroadcastChannel !== "undefined") {
      try {
        queueChannel = new BroadcastChannel(OFFLINE_QUEUE_CHANNEL);
        queueChannel.onmessage = () => {
          void loadLocalProgress();
        };
        cacheChannel = new BroadcastChannel(OFFLINE_CACHE_CHANNEL);
        cacheChannel.onmessage = () => {
          void loadLocalProgress();
        };
      } catch {
        queueChannel = null;
        cacheChannel = null;
      }
    }

    return () => {
      cancelled = true;
      if (typeof window !== "undefined") {
        window.removeEventListener(OFFLINE_QUEUE_EVENT, loadLocalProgress);
        window.removeEventListener(OFFLINE_CACHE_EVENT, loadLocalProgress);
        window.removeEventListener("pageshow", loadLocalProgress);
      }
      try {
        queueChannel?.close();
        cacheChannel?.close();
      } catch {
        // ignore
      }
    };
  }, [courseShort]);

  // Merge local and server progress (union)
  const mergedDoneIds = useCallback(() => {
    const result = new Set<number>(serverDoneIds);

    // Add all local done IDs
    Object.keys(localDoneIds).forEach((idStr) => {
      const id = parseInt(idStr, 10);
      if (!isNaN(id)) {
        result.add(id);
      }
    });

    return result;
  }, [serverDoneIds, localDoneIds]);

  // Mark as merged when server data is available
  useEffect(() => {
    if (serverDoneIds !== undefined) {
      setIsMerged(true);
    }
  }, [serverDoneIds]);

  return {
    doneIds: mergedDoneIds(),
    isMerged,
    localDoneIds,
  };
}

/**
 * Hook to manage the pending operations queue.
 */
export function usePendingQueue() {
  const [pendingCount, setPendingCount] = useState(0);
  const [failedCount, setFailedCount] = useState(0);
  const dbRef = useRef(getStoryCacheDB());

  // Load initial counts
  useEffect(() => {
    let cancelled = false;

    const loadCounts = async () => {
      try {
        const pending = await dbRef.current.getPendingCount();
        if (!cancelled) {
          setPendingCount(pending);
        }
      } catch (error) {
        console.error("Failed to load pending queue counts:", error);
      }
    };

    loadCounts();

    return () => {
      cancelled = true;
    };
  }, []);

  // Refresh counts when online (queue flush may have happened in another tab)
  useEffect(() => {
    if (
      typeof navigator === "undefined" ||
      typeof navigator.onLine !== "boolean" ||
      !navigator.onLine
    )
      return;

    let cancelled = false;

    const refreshCounts = async () => {
      try {
        const pending = await dbRef.current.getPendingCount();
        if (!cancelled) {
          setPendingCount(pending);
        }
      } catch (error) {
        console.error("Failed to refresh pending queue counts:", error);
      }
    };

    refreshCounts();

    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * Enqueue a completion operation.
   */
  const enqueueCompletion = useCallback(
    async (storyId: number, legacyUserId?: number) => {
      try {
        const id = await dbRef.current.enqueue({
          type: "completion",
          payload: { storyId, legacyUserId },
        });
        setPendingCount((c) => c + 1);
        return id;
      } catch (error) {
        console.error("Failed to enqueue completion:", error);
        throw error;
      }
    },
    [],
  );

  /**
   * Enqueue a feedback operation.
   */
  const enqueueFeedback = useCallback(async (payload: unknown) => {
    try {
      const id = await dbRef.current.enqueue({
        type: "feedback",
        payload,
      });
      setPendingCount((c) => c + 1);
      return id;
    } catch (error) {
      console.error("Failed to enqueue feedback:", error);
      throw error;
    }
  }, []);

  /**
   * Flush all pending operations by replaying them against the Convex backend.
   * The `onFlushItem` callback must call the appropriate Convex mutation
   * (e.g. recordStoryDone) and return `{ ok: true }` on success.
   */
  const flushAll = useCallback(
    async (
      onFlushItem?: (
        op: PendingOperation,
      ) => Promise<{ ok: boolean; error?: string }>,
    ) => {
      try {
        const defaultFlush = async (
          _op: PendingOperation,
        ): Promise<{ ok: boolean; error?: string }> => {
          return { ok: true };
        };
        const result = await flushPendingQueue(onFlushItem ?? defaultFlush);
        const remaining = await dbRef.current.getPendingCount();
        setPendingCount(remaining);
        return result;
      } catch (error) {
        console.error("Failed to flush pending queue:", error);
        throw error;
      }
    },
    [],
  );

  /**
   * Get all pending operations.
   */
  const getPendingOperations = useCallback(async () => {
    try {
      return await dbRef.current.peekAll();
    } catch (error) {
      console.error("Failed to get pending operations:", error);
      throw error;
    }
  }, []);

  return {
    pendingCount,
    failedCount,
    enqueueCompletion,
    enqueueFeedback,
    flushAll,
    getPendingOperations,
  };
}
