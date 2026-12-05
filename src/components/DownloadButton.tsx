"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { getStoryCacheDB } from "../lib/offline/db";
import type { CachedStoryData } from "../lib/offline/db";
import { AudioCache } from "../lib/offline/audioCache";

async function fetchStoryData(storyId: number): Promise<CachedStoryData> {
  const res = await fetch(`/api/story/${storyId}`);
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
  onDownloadStart,
  onDownloadComplete,
  onDownloadError,
  onRemove,
}: DownloadButtonProps) {
  const [state, setState] = useState<DownloadState>("idle");
  const [progress, setProgress] = useState(0);
  const [isRemoving, setIsRemoving] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const db = getStoryCacheDB();

  useEffect(() => {
    let cancelled = false;

    const checkCache = async () => {
      try {
        const cached = await db.getStory(storyId);
        if (!cancelled) {
          setState(cached ? "cached" : "idle");
        }
      } catch {
        // ignore
      }
    };

    checkCache();
    return () => {
      cancelled = true;
    };
  }, [storyId, db]);

  const handleDownload = useCallback(async () => {
    if (state === "downloading") return;

    onDownloadStart?.();
    setState("downloading");
    setProgress(0);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const data = storyData ?? (await fetchStoryData(storyId));

      const elements = data.elements as { audio?: { url: string } }[];
      const audioUrls: string[] = [];
      for (const el of elements) {
        if (el.audio?.url) {
          audioUrls.push(el.audio.url);
        }
      }

      const total = audioUrls.length + 1;
      let done = 0;

      const updateProgress = (increment: number) => {
        done += increment;
        setProgress(Math.round((done / total) * 100));
      };

      await db.saveStory(storyId, data);
      updateProgress(1);

      const audioCache = new AudioCache();
      await audioCache.prefetchStoryAudio(elements);
      updateProgress(audioUrls.length);

      const sizeBytes = JSON.stringify(data).length + audioUrls.length * 10000;
      await db.markCourseDownloaded(courseShort, 1, sizeBytes);

      if (!controller.signal.aborted) {
        setState("cached");
        setProgress(100);
        onDownloadComplete?.();
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        const message =
          error instanceof Error ? error.message : "Download failed";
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
    db,
    onDownloadStart,
    onDownloadComplete,
    onDownloadError,
  ]);

  const handleRemove = useCallback(async () => {
    setIsRemoving(true);
    try {
      await db.deleteStory(storyId);
      setState("idle");
      setProgress(0);
      onRemove?.();
    } catch {
      // ignore
    } finally {
      setIsRemoving(false);
    }
  }, [storyId, db, onRemove]);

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
        <div className="h-2 w-16 overflow-hidden rounded-full bg-gray-200">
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
          onClick={handleRemove}
          aria-label="Dismiss error"
          className="text-[calc(11/16*1rem)] text-[var(--text-color-dim)] hover:underline"
        >
          Dismiss
        </button>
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
  storyCount,
  onDownloadStart,
  onDownloadComplete,
  onDownloadError,
}: {
  courseShort: string;
  storyCount?: number;
  onDownloadStart?: () => void;
  onDownloadComplete?: () => void;
  onDownloadError?: (error: string) => void;
}) {
  const [state, setState] = useState<
    "idle" | "downloading" | "cached" | "error"
  >("idle");
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  const abortRef = useRef<AbortController | null>(null);
  const db = getStoryCacheDB();

  const checkCache = useCallback(async () => {
    try {
      const course = await db.getCourse(courseShort);
      setState(course ? "cached" : "idle");
    } catch {
      // ignore
    }
  }, [courseShort, db]);

  useEffect(() => {
    checkCache();
  }, [checkCache]);

  const handleDownload = useCallback(async () => {
    if (state === "downloading") return;

    onDownloadStart?.();
    setState("downloading");

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const cachedStories = await db.listCachedStories(courseShort);
      const storiesToDownload = cachedStories;
      const total = storiesToDownload.length || 1;
      let downloaded = 0;

      setProgress({ current: 0, total });

      for (const story of storiesToDownload) {
        if (controller.signal.aborted) break;

        const already = await db.getStory(story.storyId);
        if (!already) {
          await db.saveStory(story.storyId, story.data);
        }

        downloaded++;
        setProgress({ current: downloaded, total });
      }

      if (!controller.signal.aborted) {
        setState("cached");
        onDownloadComplete?.();
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setState("error");
        onDownloadError?.(
          error instanceof Error ? error.message : "Download failed",
        );
      }
    } finally {
      abortRef.current = null;
    }
  }, [
    state,
    courseShort,
    db,
    onDownloadStart,
    onDownloadComplete,
    onDownloadError,
  ]);

  const handleRemoveCourse = useCallback(async () => {
    try {
      await db.removeCourse(courseShort);
      setState("idle");
      setProgress({ current: 0, total: 0 });
    } catch {
      // ignore
    }
  }, [courseShort, db]);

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
    return (
      <div className="flex items-center gap-2">
        <div className="h-2 w-24 overflow-hidden rounded-full bg-gray-200">
          <div
            className="h-full rounded-full bg-blue-500 transition-all duration-300"
            style={{
              width: `${progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0}%`,
            }}
          />
        </div>
        <span className="text-[calc(11/16*1rem)] text-[var(--text-color-dim)]">
          {progress.current}/{progress.total}
        </span>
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
