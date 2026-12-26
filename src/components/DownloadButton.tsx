"use client";

import { api } from "@convex/_generated/api";
import { useMutation } from "convex/react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type CachedStoryData,
  getStoryCacheDB,
  notifyOfflineCacheUpdated,
  OFFLINE_CACHE_CHANNEL,
  OFFLINE_CACHE_EVENT,
} from "../lib/offline/db";
import { reportDeviceOfflineSnapshot } from "../lib/offline/deviceSync";
import {
  DEFAULT_DOWNLOAD_TIMEOUT_MS,
  downloadCourseForOffline,
  downloadStoryForOffline,
  formatDownloadError,
  removeCachedCoursePage,
  removeCachedStoryPage,
} from "../lib/offline/downloadManager";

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
  timeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS,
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
  const syncDeviceContent = useMutation(
    api.offlineSync.syncDeviceOfflineContent,
  );

  const checkCache = useCallback(async () => {
    try {
      const fullyCached = await db.isStoryFullyCached(storyId);
      setState((prev) =>
        prev === "downloading" ? prev : fullyCached ? "cached" : "idle",
      );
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

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== "undefined") {
      try {
        channel = new BroadcastChannel(OFFLINE_CACHE_CHANNEL);
        channel.onmessage = () => {
          void checkCache();
        };
      } catch {
        channel = null;
      }
    }

    return () => {
      window.removeEventListener(OFFLINE_CACHE_EVENT, handleCacheUpdate);
      try {
        channel?.close();
      } catch {
        // ignore
      }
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
      await downloadStoryForOffline({
        db,
        storyId,
        courseShort,
        storyData,
        timeoutMs,
        signal: controller.signal,
        onProgress: setProgress,
      });

      if (!controller.signal.aborted) {
        setState("cached");
        setProgress(100);
        notifyOfflineCacheUpdated(courseShort);
        void reportDeviceOfflineSnapshot(db, syncDeviceContent);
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
    syncDeviceContent,
    onDownloadStart,
    onDownloadComplete,
    onDownloadError,
  ]);

  const handleRemove = useCallback(async () => {
    setIsRemoving(true);
    try {
      await db.deleteStory(storyId);
      await removeCachedStoryPage(storyId);
      await db.syncCourseMetadata(courseShort, false);
      const remainingCourse = await db.getCourse(courseShort);
      if (!remainingCourse) {
        const remainingStories = await db.listCachedStories(courseShort);
        if (remainingStories.length === 0) {
          await removeCachedCoursePage(courseShort);
        }
      }
      setState("idle");
      setErrorMessage(null);
      setProgress(0);
      notifyOfflineCacheUpdated(courseShort);
      void reportDeviceOfflineSnapshot(db, syncDeviceContent);
      onRemove?.();
    } catch {
      // ignore
    } finally {
      setIsRemoving(false);
    }
  }, [storyId, courseShort, db, syncDeviceContent, onRemove]);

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
  timeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS,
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
  const syncDeviceContent = useMutation(
    api.offlineSync.syncDeviceOfflineContent,
  );

  const checkCache = useCallback(async () => {
    try {
      const course = await db.getCourse(courseShort);
      if (!course) {
        setState((prev) => (prev === "downloading" ? prev : "idle"));
        return;
      }
      if (
        storyIds &&
        storyIds.length > 0 &&
        course.storyCount < storyIds.length
      ) {
        setState((prev) => (prev === "downloading" ? prev : "idle"));
        return;
      }
      if (storyIds && storyIds.length > 0) {
        for (const id of storyIds) {
          if (!(await db.isStoryFullyCached(id))) {
            setState((prev) => (prev === "downloading" ? prev : "idle"));
            return;
          }
        }
      }
      setState((prev) => (prev === "downloading" ? prev : "cached"));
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

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== "undefined") {
      try {
        channel = new BroadcastChannel(OFFLINE_CACHE_CHANNEL);
        channel.onmessage = () => {
          void checkCache();
        };
      } catch {
        channel = null;
      }
    }

    return () => {
      window.removeEventListener(OFFLINE_CACHE_EVENT, handleCacheUpdate);
      try {
        channel?.close();
      } catch {
        // ignore
      }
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
      await downloadCourseForOffline({
        db,
        courseShort,
        storyIds,
        timeoutMs,
        signal: controller.signal,
        onProgress: (current, total) => {
          setProgress({ current, total });
        },
      });

      if (!controller.signal.aborted) {
        setState("cached");
        notifyOfflineCacheUpdated(courseShort);
        void reportDeviceOfflineSnapshot(db, syncDeviceContent);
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
    syncDeviceContent,
    onDownloadStart,
    onDownloadComplete,
    onDownloadError,
  ]);

  const handleRemoveCourse = useCallback(async () => {
    try {
      const courseStories = await db.listCachedStories(courseShort);
      await db.removeCourse(courseShort);
      await Promise.allSettled([
        ...courseStories.map((s) => removeCachedStoryPage(s.storyId)),
        removeCachedCoursePage(courseShort),
      ]);
      setState("idle");
      setErrorMessage(null);
      setProgress({ current: 0, total: 0 });
      notifyOfflineCacheUpdated(courseShort);
      void reportDeviceOfflineSnapshot(db, syncDeviceContent);
    } catch {
      // ignore
    }
  }, [courseShort, db, syncDeviceContent]);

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
