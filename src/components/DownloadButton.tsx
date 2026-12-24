"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  type CachedStoryData,
  extractStoryAudioUrls,
  getStoryCacheDB,
  notifyOfflineCacheUpdated,
  OFFLINE_CACHE_EVENT,
  resolveAudioNetworkUrl,
} from "../lib/offline/db";

const DEFAULT_TIMEOUT_MS = 30_000;

function formatDownloadError(error: unknown): string {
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
    if (error.message) return error.message;
  }
  return "Download failed — check your connection.";
}

async function fetchWithTimeout(
  url: string,
  timeoutMs: number,
  signal?: AbortSignal,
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
    return await fetch(url, { signal: controller.signal });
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

async function fetchStoryData(
  storyId: number,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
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

type DownloadState = "idle" | "downloading" | "cached" | "error";

interface DownloadButtonProps {
  storyId: number;
  storyData?: CachedStoryData;
  courseShort: string;
  /** Estimated size of the story in bytes (JSON + audio + illustrations). */
  estimatedSize?: number;
  /** Timeout in milliseconds per individual fetch request (default 30s). */
  timeoutMs?: number;
  onDownloadStart?: () => void;
  onDownloadComplete?: () => void;
  onDownloadError?: (error: string) => void;
  onRemove?: () => void;
}

export function DownloadButton({
  storyId,
  storyData,
  courseShort,
  estimatedSize,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  onDownloadStart,
  onDownloadComplete,
  onDownloadError,
  onRemove,
}: DownloadButtonProps) {
  const [state, setState] = useState<DownloadState>("idle");
  const [progress, setProgress] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isRemoving, setIsRemoving] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const db = getStoryCacheDB();

  const checkCache = useCallback(async () => {
    try {
      const meta = await db.getStoryMeta(storyId);
      setState(meta ? "cached" : "idle");
    } catch {
      // ignore
    }
  }, [storyId, db]);

  useEffect(() => {
    void checkCache();

    if (typeof window === "undefined") return;
    const handleCacheUpdate = () => {
      void checkCache();
    };
    window.addEventListener(OFFLINE_CACHE_EVENT, handleCacheUpdate);
    return () => {
      window.removeEventListener(OFFLINE_CACHE_EVENT, handleCacheUpdate);
    };
  }, [checkCache]);

  const handleDownload = useCallback(async () => {
    if (state === "downloading") return;
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      const msg = "You are offline. Reconnect to download.";
      setErrorMessage(msg);
      setState("error");
      onDownloadError?.(msg);
      return;
    }

    onDownloadStart?.();
    setErrorMessage(null);
    setState("downloading");
    setProgress(0);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await db.autoPruneIfNeeded();

      const data =
        storyData ??
        (await fetchStoryData(storyId, timeoutMs, controller.signal));

      const audioUrls = extractStoryAudioUrls(data.elements);

      // Count already-cached audio to skip (resume support)
      const cachedAudioUrls = new Set<string>();
      for (const url of audioUrls) {
        const cached = await db.getCachedAudio(url);
        if (cached) cachedAudioUrls.add(url);
      }

      const total = audioUrls.length + 1;
      let done = 0;

      const updateProgress = (increment: number) => {
        done += increment;
        setProgress(Math.round((done / total) * 100));
      };

      await db.saveStory(storyId, data);
      updateProgress(1);

      for (const rawUrl of audioUrls) {
        if (controller.signal.aborted) break;
        if (cachedAudioUrls.has(rawUrl)) {
          updateProgress(1);
          continue;
        }
        const fetchUrl = resolveAudioNetworkUrl(rawUrl);
        try {
          const response = await fetchWithTimeout(
            fetchUrl,
            timeoutMs,
            controller.signal,
          );
          if (!response.ok) {
            console.warn(
              `Failed to fetch audio: ${fetchUrl}`,
              `status ${response.status}`,
            );
            updateProgress(1);
            continue;
          }
          const blob = await response.arrayBuffer();
          const contentType =
            response.headers.get("content-type") || "audio/mpeg";
          await db.cacheAudio(rawUrl, blob, contentType);
        } catch (error) {
          if (controller.signal.aborted) break;
          if (
            (error &&
              typeof error === "object" &&
              "type" in error &&
              (error as { type?: unknown }).type === "quota_exceeded") ||
            (error instanceof Error && error.name === "TimeoutError")
          ) {
            throw error;
          }
          console.error(`Failed to cache audio: ${fetchUrl}`, error);
        }
        updateProgress(1);
      }

      await db.syncCourseMetadata(courseShort, true);

      if (!controller.signal.aborted) {
        setState("cached");
        setProgress(100);
        notifyOfflineCacheUpdated(courseShort);
        onDownloadComplete?.();
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        const message = formatDownloadError(error);
        setErrorMessage(message);
        setState("error");
        onDownloadError?.(message);
      }
    } finally {
      abortRef.current = null;
    }
  }, [
    state,
    storyData,
    storyId,
    courseShort,
    timeoutMs,
    db,
    onDownloadStart,
    onDownloadComplete,
    onDownloadError,
  ]);

  const handleRemove = useCallback(async () => {
    setIsRemoving(true);
    try {
      await db.deleteStory(storyId);
      await db.syncCourseMetadata(courseShort, false);
      setState("idle");
      setErrorMessage(null);
      setProgress(0);
      notifyOfflineCacheUpdated(courseShort);
      onRemove?.();
    } catch {
      // ignore
    } finally {
      setIsRemoving(false);
    }
  }, [storyId, courseShort, db, onRemove]);

  const handleDismissError = useCallback(() => {
    setErrorMessage(null);
    setState("idle");
    setProgress(0);
  }, []);

  const handleCancel = useCallback(() => {
    abortRef.current?.abort();
    setState("idle");
    setProgress(0);
  }, []);

  if (state === "cached") {
    return (
      <button
        type="button"
        onClick={handleRemove}
        disabled={isRemoving}
        aria-label="Remove downloaded story"
        className="flex items-center gap-1 rounded-full border border-green-500 px-2.5 py-1 text-[calc(12/16*1rem)] font-semibold text-green-600 transition-colors hover:bg-green-50 disabled:opacity-50"
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <polyline points="20 6 9 17 4 12" />
        </svg>
        Downloaded
      </button>
    );
  }

  if (state === "downloading") {
    return (
      <div className="flex items-center gap-2">
        <div
          role="progressbar"
          aria-valuenow={progress}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Story download progress"
          className="h-2 w-16 overflow-hidden rounded-full bg-gray-200"
        >
          <div
            className="h-full rounded-full bg-blue-500 transition-all duration-300"
            style={{ width: `${progress}%` }}
          />
        </div>
        <span className="text-[calc(11/16*1rem)] text-[var(--text-color-dim)]">
          {progress}%
        </span>
        <button
          type="button"
          onClick={handleCancel}
          aria-label="Cancel download"
          className="text-[calc(11/16*1rem)] text-red-500 hover:underline"
        >
          Cancel
        </button>
      </div>
    );
  }

  if (state === "error") {
    return (
      <div className="flex flex-col items-center gap-1">
        {errorMessage && (
          <span
            role="alert"
            className="max-w-[160px] text-center text-[calc(11/16*1rem)] leading-tight text-red-600"
          >
            {errorMessage}
          </span>
        )}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleDownload}
            aria-label="Retry download"
            className="flex items-center gap-1 rounded-full border border-red-400 px-2.5 py-1 text-[calc(12/16*1rem)] font-semibold text-red-600 transition-colors hover:bg-red-50"
          >
            Retry
          </button>
          <button
            type="button"
            onClick={handleDismissError}
            aria-label="Dismiss error"
            className="text-[calc(11/16*1rem)] text-[var(--text-color-dim)] hover:underline"
          >
            Dismiss
          </button>
        </div>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={handleDownload}
      aria-label={
        estimatedSize
          ? `Download story (${formatSize(estimatedSize)})`
          : "Download story"
      }
      title={
        estimatedSize
          ? `Estimated size: ${formatSize(estimatedSize)}`
          : undefined
      }
      className="flex items-center gap-1 rounded-full border border-[var(--overview-hr)] px-2.5 py-1 text-[calc(12/16*1rem)] font-semibold text-[var(--text-color-dim)] transition-colors hover:bg-[var(--body-background-dim)]"
    >
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
        <polyline points="7 10 12 15 17 10" />
        <line x1="12" y1="15" x2="12" y2="3" />
      </svg>
      Download
    </button>
  );
}

export function DownloadCourseButton({
  courseShort,
  storyIds,
  storyCount,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  onDownloadStart,
  onDownloadComplete,
  onDownloadError,
}: {
  courseShort: string;
  /** Explicit list of legacy story IDs belonging to this course. */
  storyIds?: number[];
  storyCount?: number;
  /** Timeout in milliseconds per individual fetch request (default 30s). */
  timeoutMs?: number;
  onDownloadStart?: () => void;
  onDownloadComplete?: () => void;
  onDownloadError?: (error: string) => void;
}) {
  const [state, setState] = useState<
    "idle" | "downloading" | "cached" | "error"
  >("idle");
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const db = getStoryCacheDB();

  const checkCache = useCallback(async () => {
    try {
      const course = await db.getCourse(courseShort);
      if (!course) {
        setState("idle");
        return;
      }
      if (
        storyIds &&
        storyIds.length > 0 &&
        course.storyCount < storyIds.length
      ) {
        setState("idle");
        return;
      }
      setState("cached");
    } catch {
      // ignore
    }
  }, [courseShort, storyIds, db]);

  useEffect(() => {
    void checkCache();

    if (typeof window === "undefined") return;
    const handleCacheUpdate = () => {
      void checkCache();
    };
    window.addEventListener(OFFLINE_CACHE_EVENT, handleCacheUpdate);
    return () => {
      window.removeEventListener(OFFLINE_CACHE_EVENT, handleCacheUpdate);
    };
  }, [checkCache]);

  const handleDownload = useCallback(async () => {
    if (state === "downloading") return;
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      const msg = "You are offline. Reconnect to download course.";
      setErrorMessage(msg);
      setState("error");
      onDownloadError?.(msg);
      return;
    }

    onDownloadStart?.();
    setErrorMessage(null);
    setState("downloading");

    const controller = new AbortController();
    abortRef.current = controller;

    try {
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
      setProgress({ current: 0, total: totalWork });

      for (const id of targetIds) {
        if (controller.signal.aborted) break;

        let data = existingById.get(id);
        if (!data) {
          data = await fetchStoryData(id, timeoutMs, controller.signal);
          await db.saveStory(id, data);
        }

        const audioUrls = extractStoryAudioUrls(data.elements);
        if (audioUrls.length > 0) {
          totalWork += audioUrls.length;
        }

        completedWork += 1;
        setProgress({ current: completedWork, total: totalWork });

        for (const rawUrl of audioUrls) {
          if (controller.signal.aborted) break;

          const cached = await db.getCachedAudio(rawUrl);
          if (cached) {
            completedWork += 1;
            setProgress({ current: completedWork, total: totalWork });
            continue;
          }

          const fetchUrl = resolveAudioNetworkUrl(rawUrl);
          try {
            const response = await fetchWithTimeout(
              fetchUrl,
              timeoutMs,
              controller.signal,
            );
            if (!response.ok) {
              console.warn(
                `Failed to fetch audio: ${fetchUrl}`,
                `status ${response.status}`,
              );
            } else {
              const blob = await response.arrayBuffer();
              const contentType =
                response.headers.get("content-type") || "audio/mpeg";
              await db.cacheAudio(rawUrl, blob, contentType);
            }
          } catch (error) {
            if (controller.signal.aborted) break;
            if (
              (error &&
                typeof error === "object" &&
                "type" in error &&
                (error as { type?: unknown }).type === "quota_exceeded") ||
              (error instanceof Error && error.name === "TimeoutError")
            ) {
              throw error;
            }
            console.error(`Failed to cache audio: ${fetchUrl}`, error);
          }

          completedWork += 1;
          setProgress({ current: completedWork, total: totalWork });
        }
      }

      if (!controller.signal.aborted) {
        await db.syncCourseMetadata(courseShort, true);
        setState("cached");
        notifyOfflineCacheUpdated(courseShort);
        onDownloadComplete?.();
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        const message = formatDownloadError(error);
        setErrorMessage(message);
        setState("error");
        onDownloadError?.(message);
      }
    } finally {
      abortRef.current = null;
    }
  }, [
    state,
    courseShort,
    storyIds,
    timeoutMs,
    db,
    onDownloadStart,
    onDownloadComplete,
    onDownloadError,
  ]);

  const handleRemoveCourse = useCallback(async () => {
    try {
      await db.removeCourse(courseShort);
      setState("idle");
      setErrorMessage(null);
      setProgress({ current: 0, total: 0 });
      notifyOfflineCacheUpdated(courseShort);
    } catch {
      // ignore
    }
  }, [courseShort, db]);

  const handleCancel = useCallback(() => {
    abortRef.current?.abort();
    setState("idle");
    setProgress({ current: 0, total: 0 });
  }, []);

  if (state === "cached") {
    return (
      <button
        type="button"
        onClick={handleRemoveCourse}
        aria-label="Remove downloaded course"
        className="flex items-center gap-1 rounded-full border border-green-500 px-3 py-1.5 text-[calc(13/16*1rem)] font-semibold text-green-600 transition-colors hover:bg-green-50"
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <polyline points="20 6 9 17 4 12" />
        </svg>
        Course Downloaded
      </button>
    );
  }

  if (state === "downloading") {
    const pct =
      progress.total > 0
        ? Math.round((progress.current / progress.total) * 100)
        : 0;
    return (
      <div className="flex items-center gap-2">
        <div
          role="progressbar"
          aria-valuenow={pct}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Course download progress"
          className="h-2 w-24 overflow-hidden rounded-full bg-gray-200"
        >
          <div
            className="h-full rounded-full bg-blue-500 transition-all duration-300"
            style={{ width: `${pct}%` }}
          />
        </div>
        <span className="text-[calc(11/16*1rem)] text-[var(--text-color-dim)]">
          {progress.current}/{progress.total}
        </span>
        <button
          type="button"
          onClick={handleCancel}
          aria-label="Cancel course download"
          className="text-[calc(11/16*1rem)] text-red-500 hover:underline"
        >
          Cancel
        </button>
      </div>
    );
  }

  if (state === "error") {
    return (
      <div className="flex flex-col items-end gap-1">
        {errorMessage && (
          <span
            role="alert"
            className="text-right text-[calc(12/16*1rem)] text-red-600"
          >
            {errorMessage}
          </span>
        )}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleDownload}
            aria-label="Retry course download"
            className="flex items-center gap-1 rounded-full border border-red-400 px-3 py-1.5 text-[calc(13/16*1rem)] font-semibold text-red-600 transition-colors hover:bg-red-50"
          >
            Retry
          </button>
          <button
            type="button"
            onClick={() => {
              setErrorMessage(null);
              setState("idle");
            }}
            aria-label="Dismiss course download error"
            className="text-[calc(12/16*1rem)] text-[var(--text-color-dim)] hover:underline"
          >
            Dismiss
          </button>
        </div>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={handleDownload}
      aria-label={
        storyCount
          ? `Download course (${storyCount} stories)`
          : "Download course"
      }
      className="flex items-center gap-1 rounded-full border border-[var(--overview-hr)] px-3 py-1.5 text-[calc(13/16*1rem)] font-semibold text-[var(--text-color-dim)] transition-colors hover:bg-[var(--body-background-dim)]"
    >
      Download course
    </button>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
