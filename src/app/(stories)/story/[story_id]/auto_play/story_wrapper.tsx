"use client";
import { api } from "@convex/_generated/api";
import { useMutation, useQuery } from "convex/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import posthog from "posthog-js";
import React, { useSyncExternalStore } from "react";
import type { StoryData } from "@/app/(stories)/story/[story_id]/getStory";
import StoryAutoPlay from "@/components/StoryAutoPlay";
import StoryHeaderProgress from "@/components/StoryHeaderProgress";
import { hasNoAudioCourseTag } from "@/lib/course-tags";
import { getAudioCache } from "@/lib/offline/audioCache";
import { type CachedStoryData, getStoryCacheDB } from "@/lib/offline/db";
import { useStoryCache } from "@/lib/offline/useOfflineCache";
import { stopAllStoryAudio } from "@/lib/story-audio-lifecycle";

type LoadedStory = StoryData;

const BROKEN_DANIEL_AVATAR_HASH = "547791b824e6c7c17c9ed30c66c8e0f1c1d3d1b7";
const FALLBACK_DANIEL_AVATAR_URL = "/demo-avatars/daniel.svg";

function subscribeOnlineStatus(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("online", onStoreChange);
  window.addEventListener("offline", onStoreChange);
  window.addEventListener("pageshow", onStoreChange);
  window.addEventListener("focus", onStoreChange);
  document.addEventListener("visibilitychange", onStoreChange);
  return () => {
    window.removeEventListener("online", onStoreChange);
    window.removeEventListener("offline", onStoreChange);
    window.removeEventListener("pageshow", onStoreChange);
    window.removeEventListener("focus", onStoreChange);
    document.removeEventListener("visibilitychange", onStoreChange);
  };
}

function getClientOnlineSnapshot(): boolean {
  if (
    typeof navigator === "undefined" ||
    typeof navigator.onLine !== "boolean"
  ) {
    return true;
  }
  return navigator.onLine;
}

function normalizeAutoPlayStory(story: LoadedStory): LoadedStory {
  const fallbackIllustration = story.illustrations?.active;
  let changed = false;

  const elements = story.elements.map((el) => {
    if (
      el.type === "HEADER" &&
      !el.illustrationUrl &&
      Boolean(fallbackIllustration)
    ) {
      changed = true;
      return { ...el, illustrationUrl: fallbackIllustration };
    }
    if (
      el.type === "LINE" &&
      el.line?.type === "CHARACTER" &&
      typeof el.line.avatarUrl === "string" &&
      el.line.avatarUrl.includes(BROKEN_DANIEL_AVATAR_HASH)
    ) {
      changed = true;
      return {
        ...el,
        line: {
          ...el.line,
          avatarUrl: FALLBACK_DANIEL_AVATAR_URL,
        },
      };
    }
    return el;
  });

  return changed ? { ...story, elements } : story;
}

export default function StoryWrapper({
  storyId,
  initialStory,
}: {
  storyId: number;
  initialStory?: LoadedStory | null;
}) {
  const { bfcacheId } = useRouter();
  return (
    <AutoPlayStoryReader
      key={bfcacheId}
      storyId={storyId}
      initialStory={initialStory}
    />
  );
}

function AutoPlayStoryReader({
  storyId,
  initialStory,
}: {
  storyId: number;
  initialStory?: LoadedStory | null;
}) {
  const router = useRouter();
  const isOnline = useSyncExternalStore(
    subscribeOnlineStatus,
    getClientOnlineSnapshot,
    () => true,
  );
  const [cachedStory, setCachedStory] = React.useState<LoadedStory | null>(
    null,
  );
  const [cacheChecked, setCacheChecked] = React.useState(false);
  const completionInFlightRef = React.useRef(false);

  const recordStoryDone = useMutation(api.storyDone.recordStoryDone);
  const liveStory = useQuery(
    api.storyRead.getStoryByLegacyId,
    isOnline ? { storyId } : "skip",
  );

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const cached = await getStoryCacheDB().getStory(storyId);
        if (!cancelled && cached?.data) {
          setCachedStory(cached.data as unknown as LoadedStory);
        }
      } catch {
        // IndexedDB unavailable
      } finally {
        if (!cancelled) setCacheChecked(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [storyId]);

  const onlineCandidate = liveStory ?? initialStory ?? undefined;
  const { data: syncedCacheData } = useStoryCache(
    storyId,
    isOnline && onlineCandidate
      ? (onlineCandidate as unknown as CachedStoryData)
      : undefined,
    isOnline,
  );

  // Best-effort prefetch of audio tracks into IndexedDB while listening online
  React.useEffect(() => {
    if (!isOnline || !onlineCandidate?.elements?.length) return;
    void getAudioCache()
      .prefetchStoryAudio(onlineCandidate.elements)
      .catch(() => {});
  }, [isOnline, onlineCandidate]);

  const story = React.useMemo(() => {
    if (!isOnline) {
      return (
        cachedStory ??
        (syncedCacheData as unknown as LoadedStory | undefined) ??
        initialStory ??
        liveStory
      );
    }
    return liveStory ?? initialStory ?? cachedStory;
  }, [cachedStory, initialStory, isOnline, liveStory, syncedCacheData]);

  const normalizedStory = React.useMemo(
    () => (story ? normalizeAutoPlayStory(story) : story),
    [story],
  );

  const completeAndNavigateToCourse = React.useCallback(async () => {
    stopAllStoryAudio();
    if (!normalizedStory) {
      router.push("/");
      return;
    }

    const courseShort =
      normalizedStory.course_short ||
      `${normalizedStory.learning_language}-${normalizedStory.from_language}`;
    const setHash =
      (normalizedStory.set_id ?? 0) > 0 ? `#${normalizedStory.set_id}` : "";
    const overviewHref = courseShort ? `/${courseShort}${setHash}` : "/";

    if (!completionInFlightRef.current) {
      completionInFlightRef.current = true;
      const now = Date.now();
      const db = getStoryCacheDB();
      const currentlyOffline =
        typeof navigator !== "undefined" &&
        typeof navigator.onLine === "boolean" &&
        !navigator.onLine;

      try {
        if (currentlyOffline) {
          await db.enqueue({
            type: "completion",
            payload: { storyId: normalizedStory.id, time: now },
          });
          if (courseShort) {
            await db.markOfflineDone(courseShort, normalizedStory.id);
          }
        } else {
          try {
            posthog.capture("story_completed", {
              story_id: normalizedStory.id,
              story_name: normalizedStory.from_language_name,
              course_id: normalizedStory.course_id,
              course_short: courseShort,
              learning_language: normalizedStory.learning_language_long,
              mode: "auto_play",
            });
          } catch {
            // Analytics is best-effort
          }

          try {
            await recordStoryDone({
              legacyStoryId: normalizedStory.id,
              time: now,
            });
            if (courseShort) {
              await db
                .markOfflineDone(courseShort, normalizedStory.id)
                .catch(() => {});
            }
          } catch {
            // Network dropped during completion — preserve in offline sync queue
            await db
              .enqueue({
                type: "completion",
                payload: { storyId: normalizedStory.id, time: now },
              })
              .catch(() => {});
            if (courseShort) {
              await db
                .markOfflineDone(courseShort, normalizedStory.id)
                .catch(() => {});
            }
          }
        }
      } catch {
        completionInFlightRef.current = false;
      }
    }

    router.push(overviewHref);
  }, [normalizedStory, recordStoryDone, router]);

  if (normalizedStory === undefined) {
    if (!isOnline && cacheChecked) {
      return (
        <div className="min-h-screen pt-[126px] max-[500px]:pt-[72px]">
          <StoryHeaderProgress course="" showOfflineIndicator />
          <div className="mx-auto max-w-[520px] p-6 text-center">
            <p className="mb-3 font-bold">
              This story is not available offline.
            </p>
            <p className="mb-4 text-sm text-[var(--text-color-dim)]">
              Download the story while online to listen to it without an
              internet connection.
            </p>
            <Link
              href="/downloads"
              className="font-semibold underline underline-offset-2"
            >
              Go to Downloads
            </Link>
          </div>
        </div>
      );
    }
    return null;
  }

  if (normalizedStory === null) return <p>Story not found.</p>;
  if (hasNoAudioCourseTag(normalizedStory.course_tags)) {
    return <p>Listening mode is not available for this course.</p>;
  }

  return (
    <StoryAutoPlay
      story={normalizedStory}
      onFinish={completeAndNavigateToCourse}
      onBackToOverview={completeAndNavigateToCourse}
    />
  );
}
