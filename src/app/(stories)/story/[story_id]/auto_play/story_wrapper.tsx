"use client";
import { api } from "@convex/_generated/api";
import { useQuery } from "convex/react";
import Link from "next/link";
import React from "react";
import StoryAutoPlay from "@/components/StoryAutoPlay";
import StoryHeaderProgress from "@/components/StoryHeaderProgress";
import { hasNoAudioCourseTag } from "@/lib/course-tags";
import { getStoryCacheDB } from "@/lib/offline/db";

type LoadedStory = NonNullable<
  ReturnType<typeof useQuery<typeof api.storyRead.getStoryByLegacyId>>
>;

function normalizeHeaderIllustration(story: LoadedStory): LoadedStory {
  const fallbackIllustration = story.illustrations?.active;
  if (!fallbackIllustration) return story;
  const needsHeaderFix = story.elements.some(
    (el) => el.type === "HEADER" && !el.illustrationUrl,
  );
  if (!needsHeaderFix) return story;
  return {
    ...story,
    elements: story.elements.map((el) =>
      el.type === "HEADER" && !el.illustrationUrl
        ? { ...el, illustrationUrl: fallbackIllustration }
        : el,
    ),
  };
}

export default function StoryWrapper({ storyId }: { storyId: number }) {
  const [isOnline, setIsOnline] = React.useState(true);
  const [cachedStory, setCachedStory] = React.useState<LoadedStory | null>(
    null,
  );
  const [cacheChecked, setCacheChecked] = React.useState(false);

  React.useEffect(() => {
    if (typeof navigator === "undefined") return;
    setIsOnline(navigator.onLine);
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  const liveStory = useQuery(api.storyRead.getStoryByLegacyId, { storyId });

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

  const story = liveStory ?? (isOnline ? undefined : cachedStory);

  if (story === undefined) {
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

  if (story === null) return <p>Story not found.</p>;
  if (hasNoAudioCourseTag(story.course_tags)) {
    return <p>Listening mode is not available for this course.</p>;
  }

  return <StoryAutoPlay story={normalizeHeaderIllustration(story)} />;
}
