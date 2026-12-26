"use client";

import { api } from "@convex/_generated/api";
import { useMutation, useQuery } from "convex/react";
import Link from "next/link";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import {
  type CachedCourse,
  type CachedStory,
  getStoryCacheDB,
  notifyOfflineCacheUpdated,
  OFFLINE_CACHE_CHANNEL,
  OFFLINE_CACHE_EVENT,
} from "@/lib/offline/db";
import { getOrCreateDeviceId } from "@/lib/offline/deviceId";
import { reportDeviceOfflineSnapshot } from "@/lib/offline/deviceSync";
import {
  COURSE_PAGES_CACHE_NAME,
  removeCachedCoursePage,
  removeCachedStoryPage,
  STORY_API_CACHE_NAME,
  STORY_PAGES_CACHE_NAME,
} from "@/lib/offline/downloadManager";

function subscribeDownloadsOnline(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("online", onStoreChange);
  window.addEventListener("offline", onStoreChange);
  window.addEventListener("pageshow", onStoreChange);
  return () => {
    window.removeEventListener("online", onStoreChange);
    window.removeEventListener("offline", onStoreChange);
    window.removeEventListener("pageshow", onStoreChange);
  };
}

function getDownloadsOnlineSnapshot(): boolean {
  if (
    typeof navigator === "undefined" ||
    typeof navigator.onLine !== "boolean"
  ) {
    return true;
  }
  return navigator.onLine;
}

export default function DownloadsPage() {
  const [courses, setCourses] = useState<CachedCourse[]>([]);
  const [stories, setStories] = useState<Record<string, CachedStory[]>>({});
  const [totalCacheSize, setTotalCacheSize] = useState(0);
  const [selectedCourse, setSelectedCourse] = useState<string | null>(null);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const [deviceId, setDeviceId] = useState<string | null>(null);

  const isOnline = useSyncExternalStore(
    subscribeDownloadsOnline,
    getDownloadsOnlineSnapshot,
    () => true,
  );
  const syncDeviceContent = useMutation(
    api.offlineSync.syncDeviceOfflineContent,
  );
  const syncedDevices = useQuery(
    api.offlineSync.getUserDevices,
    isOnline && deviceId ? { currentDeviceId: deviceId } : "skip",
  );

  const db = getStoryCacheDB();

  useEffect(() => {
    setDeviceId(getOrCreateDeviceId());
  }, []);

  const loadData = useCallback(async () => {
    try {
      const dbInstance = await db.getDb();
      const storedCourses = await dbInstance.getAll("courses");

      const allStories = await db.listCachedStories();
      const grouped: Record<string, CachedStory[]> = {};
      for (const story of allStories) {
        const key = story.course_short || "unknown";
        if (!grouped[key]) grouped[key] = [];
        grouped[key].push(story);
      }

      const courseMap = new Map<string, CachedCourse>();
      for (const course of storedCourses) {
        courseMap.set(course.courseShort, course);
      }
      for (const [courseShort, courseStories] of Object.entries(grouped)) {
        if (!courseMap.has(courseShort)) {
          const storiesBytes = courseStories.reduce(
            (sum, s) => sum + (s.size_bytes || 0),
            0,
          );
          courseMap.set(courseShort, {
            courseShort,
            downloadedAt: Math.max(
              ...courseStories.map((s) => s.lastFetched || 0),
            ),
            storyCount: courseStories.length,
            totalSizeBytes: storiesBytes,
          });
        }
      }

      setCourses(Array.from(courseMap.values()));
      setStories(grouped);

      const totalSize = await db.getCacheSize();
      setTotalCacheSize(totalSize);

      const estimate = await db.getStorageEstimate();
      if (estimate && estimate.quota > 0) {
        const pct = Math.round((estimate.usage / estimate.quota) * 100);
        if (pct > 80) {
          setStorageWarning(
            `Storage is ${pct}% full. Consider clearing some cached content.`,
          );
        } else {
          setStorageWarning(null);
        }
      }
    } catch {
      // IndexedDB unavailable
    }
  }, [db]);

  useEffect(() => {
    void loadData();

    if (typeof window === "undefined") return;
    const handleCacheUpdate = () => {
      void loadData();
    };
    window.addEventListener(OFFLINE_CACHE_EVENT, handleCacheUpdate);

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== "undefined") {
      try {
        channel = new BroadcastChannel(OFFLINE_CACHE_CHANNEL);
        channel.onmessage = () => {
          void loadData();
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
  }, [loadData]);

  const handleClearCourse = useCallback(
    async (courseShort: string) => {
      try {
        const courseStories = await db.listCachedStories(courseShort);
        await db.removeCourse(courseShort);
        await Promise.allSettled([
          ...courseStories.map((s) => removeCachedStoryPage(s.storyId)),
          removeCachedCoursePage(courseShort),
        ]);
        if (selectedCourse === courseShort) {
          setSelectedCourse(null);
        }
        notifyOfflineCacheUpdated(courseShort);
        void reportDeviceOfflineSnapshot(db, syncDeviceContent);
        await loadData();
      } catch {
        // ignore
      }
    },
    [db, loadData, selectedCourse, syncDeviceContent],
  );

  const handleRemoveStory = useCallback(
    async (courseShort: string, storyId: number) => {
      try {
        await db.deleteStory(storyId);
        await removeCachedStoryPage(storyId);
        await db.syncCourseMetadata(courseShort, false);
        const remainingStories = await db.listCachedStories(courseShort);
        if (remainingStories.length === 0) {
          await removeCachedCoursePage(courseShort);
        }
        notifyOfflineCacheUpdated(courseShort);
        void reportDeviceOfflineSnapshot(db, syncDeviceContent);
        await loadData();
      } catch {
        // ignore
      }
    },
    [db, loadData, syncDeviceContent],
  );

  const handleClearAll = useCallback(async () => {
    try {
      await db.clearContentCache();
      if (typeof caches !== "undefined") {
        await Promise.allSettled([
          caches.delete(STORY_PAGES_CACHE_NAME),
          caches.delete(COURSE_PAGES_CACHE_NAME),
          caches.delete(STORY_API_CACHE_NAME),
        ]);
      }
      setSelectedCourse(null);
      notifyOfflineCacheUpdated();
      void reportDeviceOfflineSnapshot(db, syncDeviceContent);
      await loadData();
    } catch {
      // ignore
    }
  }, [db, loadData, syncDeviceContent]);

  if (courses.length === 0) {
    return (
      <div className="mx-auto mt-8 max-w-[720px]">
        <h1 className="mb-4 text-2xl font-bold">Downloads</h1>
        <div className="rounded-xl border border-[var(--overview-hr)] p-8 text-center">
          <p className="mb-2 text-lg font-semibold text-[var(--text-color-dim)]">
            No downloaded stories yet
          </p>
          <p className="text-[calc(14/16*1rem)] text-[var(--text-color-dim)]">
            Download a story or course to read it offline anytime.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto mt-8 max-w-[720px]">
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold">Downloads</h1>
        <button
          type="button"
          onClick={handleClearAll}
          className="rounded-lg border border-red-400 px-3 py-1.5 text-[calc(13/16*1rem)] font-semibold text-red-600 transition-colors hover:bg-red-50"
        >
          Clear all cache
        </button>
      </div>

      {storageWarning && (
        <div className="mb-4 rounded-xl border border-yellow-600/50 bg-yellow-50 px-4 py-3 text-yellow-900">
          <p className="font-semibold">Storage warning</p>
          <p className="mt-1 text-sm">{storageWarning}</p>
        </div>
      )}

      <div className="mb-4 text-[calc(14/16*1rem)] text-[var(--text-color-dim)]">
        Total cache size: {formatSize(totalCacheSize)}
      </div>

      {isOnline && syncedDevices && syncedDevices.length > 0 && (
        <div
          data-cy="synced-devices-panel"
          className="mb-4 rounded-xl border border-[var(--overview-hr)] px-4 py-3 text-[calc(12/16*1rem)] text-[var(--text-color-dim)]"
        >
          <div className="mb-1 font-semibold text-[var(--text-color)]">
            Synced offline devices ({syncedDevices.length})
          </div>
          <ul className="space-y-1">
            {syncedDevices.map((dev) => (
              <li
                key={dev.deviceId}
                className="flex items-center justify-between gap-2"
              >
                <span>
                  {dev.isCurrentDevice
                    ? "This browser"
                    : `Device ${dev.deviceId.slice(0, 8)}`}
                </span>
                <span>
                  {dev.cachedStoryIds.length}{" "}
                  {dev.cachedStoryIds.length === 1 ? "story" : "stories"} · sync
                  v{dev.syncVersion}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="space-y-3">
        {courses.map((course) => {
          const courseStories = stories[course.courseShort] ?? [];
          const storiesSize = courseStories.reduce(
            (sum, s) => sum + (s.size_bytes || 0),
            0,
          );
          const displaySize = Math.max(course.totalSizeBytes || 0, storiesSize);
          const count =
            courseStories.length > 0 ? courseStories.length : course.storyCount;
          const isExpanded = selectedCourse === course.courseShort;

          return (
            <div
              key={course.courseShort}
              className="rounded-xl border border-[var(--overview-hr)]"
            >
              <div className="flex w-full items-center justify-between px-4 py-3 transition-colors hover:bg-[var(--body-background-dim)]">
                <button
                  type="button"
                  onClick={() =>
                    setSelectedCourse(isExpanded ? null : course.courseShort)
                  }
                  className="flex flex-1 items-center text-left"
                >
                  <span className="font-semibold">{course.courseShort}</span>
                  <span className="ml-2 text-[calc(12/16*1rem)] text-[var(--text-color-dim)]">
                    {count} {count !== 1 ? "stories" : "story"}
                  </span>
                </button>
                <div className="flex items-center gap-3">
                  <Link
                    href={`/${course.courseShort}`}
                    className="text-[calc(12/16*1rem)] font-semibold text-[var(--link-color)] hover:underline"
                  >
                    Open course
                  </Link>
                  <span className="text-[calc(12/16*1rem)] text-[var(--text-color-dim)]">
                    {formatSize(displaySize)}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      void handleClearCourse(course.courseShort);
                    }}
                    className="text-[calc(12/16*1rem)] text-red-500 hover:underline"
                  >
                    Remove
                  </button>
                  <button
                    type="button"
                    aria-label={
                      isExpanded ? "Collapse stories" : "Expand stories"
                    }
                    onClick={() =>
                      setSelectedCourse(isExpanded ? null : course.courseShort)
                    }
                  >
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className={`transition-transform ${isExpanded ? "rotate-180" : ""}`}
                      aria-hidden="true"
                    >
                      <polyline points="6 9 12 15 18 9" />
                    </svg>
                  </button>
                </div>
              </div>

              {isExpanded && (
                <div className="border-t border-[var(--overview-hr)]">
                  {courseStories.length === 0 ? (
                    <p className="px-4 py-3 text-[calc(13/16*1rem)] text-[var(--text-color-dim)]">
                      No stories cached for this course.
                    </p>
                  ) : (
                    <ul className="divide-y divide-[var(--overview-hr)]">
                      {courseStories.map((story) => {
                        const title =
                          story.data?.from_language_name ||
                          `Story #${story.storyId}`;
                        return (
                          <li
                            key={story.storyId}
                            className="flex items-center justify-between px-4 py-2.5 text-[calc(13/16*1rem)]"
                          >
                            <Link
                              href={`/story/${story.storyId}`}
                              className="font-medium text-[var(--link-color)] hover:underline"
                            >
                              {title}
                            </Link>
                            <div className="flex items-center gap-3">
                              <span className="text-[calc(12/16*1rem)] text-[var(--text-color-dim)]">
                                {formatSize(story.size_bytes || 0)}
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  void handleRemoveStory(
                                    course.courseShort,
                                    story.storyId,
                                  );
                                }}
                                aria-label={`Remove ${title}`}
                                className="text-[calc(12/16*1rem)] text-red-500 hover:underline"
                              >
                                Remove
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
