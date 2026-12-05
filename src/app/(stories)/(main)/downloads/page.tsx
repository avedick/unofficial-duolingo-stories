"use client";

import { useEffect, useState, useCallback } from "react";
import { getStoryCacheDB } from "@/lib/offline/db";
import type { CachedCourse, CachedStory } from "@/lib/offline/db";
import Link from "next/link";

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
      const allCourses = await dbInstance.getAll("courses");
      setCourses(allCourses);

      const allStories = await db.listCachedStories();
      const grouped: Record<string, CachedStory[]> = {};
      for (const story of allStories) {
        const key = story.course_short;
        if (!grouped[key]) grouped[key] = [];
        grouped[key].push(story);
      }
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
    loadData();
  }, [loadData]);

  const handleClearCourse = useCallback(
    async (courseShort: string) => {
      try {
        await db.removeCourse(courseShort);
        setSelectedCourse(null);
        await loadData();
      } catch {
        // ignore
      }
    },
    [db, loadData],
  );

  const handleClearAll = useCallback(async () => {
    try {
      const dbInstance = await db.getDb();
      await dbInstance.clear("stories");
      await dbInstance.clear("audio");
      await dbInstance.clear("illustrations");
      await dbInstance.clear("progress");
      await dbInstance.clear("pendingQueue");
      await dbInstance.clear("courses");
      setSelectedCourse(null);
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
          const size = courseStories.reduce(
            (sum, s) => sum + (s.size_bytes || 0),
            0,
          );
          const isExpanded = selectedCourse === course.courseShort;

          return (
            <div
              key={course.courseShort}
              className="rounded-xl border border-[var(--overview-hr)]"
            >
              <button
                type="button"
                onClick={() =>
                  setSelectedCourse(isExpanded ? null : course.courseShort)
                }
                className="flex w-full items-center justify-between px-4 py-3 text-left transition-colors hover:bg-[var(--body-background-dim)]"
              >
                <div>
                  <span className="font-semibold">{course.courseShort}</span>
                  <span className="ml-2 text-[calc(12/16*1rem)] text-[var(--text-color-dim)]">
                    {courseStories.length} story
                    {courseStories.length !== 1 ? "ies" : "y"}
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-[calc(12/16*1rem)] text-[var(--text-color-dim)]">
                    {formatSize(size)}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleClearCourse(course.courseShort);
                    }}
                    className="text-[calc(12/16*1rem)] text-red-500 hover:underline"
                  >
                    Remove
                  </button>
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
                </div>
              </button>

              {isExpanded && (
                <div className="border-t border-[var(--overview-hr)]">
                  {courseStories.length === 0 ? (
                    <p className="px-4 py-3 text-[calc(13/16*1rem)] text-[var(--text-color-dim)]">
                      No stories cached for this course.
                    </p>
                  ) : (
                    <ul className="divide-y divide-[var(--overview-hr)]">
                      {courseStories.map((story) => (
                        <li
                          key={story.storyId}
                          className="flex items-center justify-between px-4 py-2.5 text-[calc(13/16*1rem)]"
                        >
                          <Link
                            href={`/story/${story.storyId}`}
                            className="text-[var(--link-color)] hover[underline]"
                          >
                            {story.data?.id ?? story.storyId}
                          </Link>
                          <span className="text-[calc(12/16*1rem)] text-[var(--text-color-dim)]">
                            {formatSize(story.size_bytes || 0)}
                          </span>
                        </li>
                      ))}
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
