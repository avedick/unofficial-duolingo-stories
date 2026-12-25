"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  type CachedCourse,
  type CachedStory,
  getStoryCacheDB,
  notifyOfflineCacheUpdated,
  OFFLINE_CACHE_EVENT,
} from "@/lib/offline/db";
import {
  removeCachedStoryPage,
  STORY_PAGES_CACHE_NAME,
} from "@/lib/offline/downloadManager";

export default function DownloadsPage() {
  const [courses, setCourses] = useState<CachedCourse[]>([]);
  const [stories, setStories] = useState<Record<string, CachedStory[]>>({});
  const [totalCacheSize, setTotalCacheSize] = useState(0);
  const [selectedCourse, setSelectedCourse] = useState<string | null>(null);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);

  const db = getStoryCacheDB();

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
    return () => {
      window.removeEventListener(OFFLINE_CACHE_EVENT, handleCacheUpdate);
    };
  }, [loadData]);

  const handleClearCourse = useCallback(
    async (courseShort: string) => {
      try {
        const courseStories = await db.listCachedStories(courseShort);
        await db.removeCourse(courseShort);
        await Promise.allSettled(
          courseStories.map((s) => removeCachedStoryPage(s.storyId)),
        );
        if (selectedCourse === courseShort) {
          setSelectedCourse(null);
        }
        notifyOfflineCacheUpdated(courseShort);
        await loadData();
      } catch {
        // ignore
      }
    },
    [db, loadData, selectedCourse],
  );

  const handleRemoveStory = useCallback(
    async (courseShort: string, storyId: number) => {
      try {
        await db.deleteStory(storyId);
        await removeCachedStoryPage(storyId);
        await db.syncCourseMetadata(courseShort, false);
        notifyOfflineCacheUpdated(courseShort);
        await loadData();
      } catch {
        // ignore
      }
    },
    [db, loadData],
  );

  const handleClearAll = useCallback(async () => {
    try {
      await db.clearContentCache();
      if (typeof caches !== "undefined") {
        await caches.delete(STORY_PAGES_CACHE_NAME).catch(() => {});
      }
      setSelectedCourse(null);
      notifyOfflineCacheUpdated();
      await loadData();
    } catch {
      // ignore
    }
  }, [db, loadData]);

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
