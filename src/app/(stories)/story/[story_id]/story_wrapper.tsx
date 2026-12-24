"use client";
import { api } from "@convex/_generated/api";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { useRouter, useSearchParams } from "next/navigation";
import posthog from "posthog-js";
import React from "react";
import { StoryData } from "@/app/(stories)/story/[story_id]/getStory";
import type { StoryCrossLinksData } from "@/app/(stories)/story/[story_id]/getStoryCrossLinks";
import { DownloadButton } from "@/components/DownloadButton";
import { useNavigationMode } from "@/components/NavigationModeProvider";
import StoryProgress from "@/components/StoryProgress";
import { authClient } from "@/lib/auth-client";
import { getAudioCache } from "@/lib/offline/audioCache";
import {
  type CachedStoryData,
  getStoryCacheDB,
  type PendingOperation,
} from "@/lib/offline/db";
import {
  getDeviceUserAgent,
  getOrCreateDeviceId,
  OFFLINE_STORAGE_VERSION,
} from "@/lib/offline/deviceId";
import { flushPendingQueue } from "@/lib/offline/pendingQueue";
import { useStoryCache } from "@/lib/offline/useOfflineCache";
import {
  getCurrentPostHogUser,
  identifyPostHogUser,
  type PostHogUser,
} from "@/lib/posthog-user";
import {
  HIDE_STORY_QUESTIONS_COOKIE,
  isStoryQuestionsDisabled,
} from "@/lib/story-preferences";

// Read on the client so the server-rendered story page stays cacheable.
function readHideStoryQuestionsCookie() {
  const prefix = `${HIDE_STORY_QUESTIONS_COOKIE}=`;
  const value = document.cookie
    .split("; ")
    .find((entry) => entry.startsWith(prefix))
    ?.slice(prefix.length);
  return isStoryQuestionsDisabled(value);
}

function normalizeStoryHeader(story: StoryData): StoryData {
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

type StoryWrapperProps = {
  story: StoryData;
  crossLinks?: StoryCrossLinksData | null;
};

// Cache Components keeps visited pages mounted (React Activity). Keying on
// bfcacheId restarts the story when it is opened via a link, while browser
// back/forward still returns to where the reader left off.
export default function StoryWrapper(props: StoryWrapperProps) {
  const { bfcacheId } = useRouter();
  return <StoryReader key={bfcacheId} {...props} />;
}

function StoryReader({ story, crossLinks }: StoryWrapperProps) {
  // Frozen at mount: the context flips to "soft" on later navigations, which
  // would otherwise remount StoryProgress (keyed on it) while this page is
  // hidden and lose the reader's place on browser Back.
  const navigationMode = useNavigationMode();
  const [mode] = React.useState(navigationMode);
  const router = useRouter();
  const searchParams = useSearchParams();
  const convexAuth = useConvexAuth();
  const recordStoryDone = useMutation(api.storyDone.recordStoryDone);
  const registerDevice = useMutation(api.offlineSync.registerDevice);
  const recordSyncCheckpoint = useMutation(
    api.offlineSync.recordSyncCheckpoint,
  );
  const [highlight_name, setHighlightName] = React.useState<string[]>([]);
  const [hideNonHighlighted, setHideNonHighlighted] = React.useState(false);
  const [effectiveHideStoryQuestions, setEffectiveHideStoryQuestions] =
    React.useState(false);
  const trackedStoryStart = React.useRef(false);
  const completionInFlight = React.useRef(false);
  const {
    data: session,
    error: sessionError,
    isPending: isSessionPending,
  } = authClient.useSession();
  const sessionUser = (session?.user ?? null) as PostHogUser | null;
  const completionAuthReady =
    !convexAuth.isLoading &&
    !isSessionPending &&
    !sessionError &&
    convexAuth.isAuthenticated === Boolean(sessionUser?.id);
  const role = typeof sessionUser?.role === "string" ? sessionUser.role : null;

  // === Offline cache integration ===
  const [isOnline, setIsOnline] = React.useState(true);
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

  // Revoke any offline audio blob URLs on unmount to avoid memory leaks
  React.useEffect(() => {
    return () => {
      getAudioCache().cleanup();
    };
  }, []);

  const normalizedStory = React.useMemo(
    () => normalizeStoryHeader(story),
    [story],
  );

  const { data: cachedData } = useStoryCache(
    normalizedStory.id,
    isOnline ? (normalizedStory as unknown as CachedStoryData) : undefined,
    isOnline,
  );

  const effectiveStory = React.useMemo(() => {
    if (!isOnline && cachedData) {
      return normalizeStoryHeader(cachedData as unknown as StoryData);
    }
    return normalizedStory;
  }, [cachedData, isOnline, normalizedStory]);

  const editHrefBase =
    role === "contributor" || role === "admin"
      ? `/editor/course/${effectiveStory.course_short}/story/${effectiveStory.id}`
      : undefined;
  const rawLine = searchParams.get("line");
  const parsedLine = typeof rawLine === "string" ? Number(rawLine) : undefined;
  const initialFocusLine =
    parsedLine !== undefined && Number.isFinite(parsedLine) && parsedLine > 0
      ? parsedLine
      : undefined;
  const nextStep = useQuery(
    api.storyDone.getNextStoryForCurrentUserInCourse,
    isOnline && sessionUser?.id
      ? {
          courseShort: effectiveStory.course_short,
          currentStoryId: effectiveStory.id,
        }
      : "skip",
  );

  const savedStoryPreferences = useQuery(
    api.userPreferences.getCurrentStoryPreferences,
    isOnline && convexAuth.isAuthenticated ? {} : "skip",
  );
  React.useEffect(() => {
    if (!convexAuth.isAuthenticated) {
      setEffectiveHideStoryQuestions(readHideStoryQuestionsCookie());
      return;
    }
    if (savedStoryPreferences === undefined) return;
    if (savedStoryPreferences?.hasSavedPreference) {
      setEffectiveHideStoryQuestions(savedStoryPreferences.hideStoryQuestions);
      return;
    }
    setEffectiveHideStoryQuestions(readHideStoryQuestionsCookie());
  }, [convexAuth.isAuthenticated, savedStoryPreferences]);
  const showNextStoryAction = isOnline && Boolean(nextStep?.nextStoryId);
  const nextStoryPreview = useQuery(
    api.storyRead.getStoryPreviewByLegacyId,
    showNextStoryAction && nextStep?.nextStoryId
      ? { storyId: nextStep.nextStoryId }
      : "skip",
  );

  const captureStoryEvent = React.useCallback(
    async (eventName: "story_started" | "story_completed") => {
      if (!identifyPostHogUser(sessionUser)) {
        identifyPostHogUser(await getCurrentPostHogUser());
      }
      posthog.capture(eventName, {
        story_id: effectiveStory.id,
        story_name: effectiveStory.from_language_name,
        course_id: effectiveStory.course_id,
        course_short: effectiveStory.course_short,
        learning_language: effectiveStory.learning_language_long,
      });
    },
    [
      sessionUser,
      effectiveStory.id,
      effectiveStory.from_language_name,
      effectiveStory.course_id,
      effectiveStory.course_short,
      effectiveStory.learning_language_long,
    ],
  );

  // Track story started on component mount
  React.useEffect(() => {
    if (trackedStoryStart.current) return;
    trackedStoryStart.current = true;
    void captureStoryEvent("story_started");
  }, [captureStoryEvent]);

  const finishedLabel = showNextStoryAction
    ? "Next story"
    : nextStep && !nextStep.nextStoryId
      ? "Review stories"
      : undefined;

  // Auto-flush pending queue when coming back online while inside StoryReader
  React.useEffect(() => {
    const handleOnline = async () => {
      let syncedAny = false;
      try {
        await flushPendingQueue(async (op: PendingOperation) => {
          if (op.type === "completion") {
            const payload = op.payload as {
              storyId?: number;
              time?: number;
            };
            if (payload.storyId) {
              try {
                await recordStoryDone({
                  legacyStoryId: payload.storyId,
                  time: payload.time ?? Date.now(),
                });
                syncedAny = true;
                return { ok: true };
              } catch (error) {
                return {
                  ok: false,
                  error: String(error),
                };
              }
            }
          }
          return { ok: true };
        });

        if (syncedAny) {
          const deviceId = getOrCreateDeviceId();
          try {
            await recordSyncCheckpoint({ deviceId });
          } catch {
            await registerDevice({
              deviceId,
              userId: sessionUser?.id ? String(sessionUser.id) : undefined,
              userAgent: getDeviceUserAgent(),
              storageVersion: OFFLINE_STORAGE_VERSION,
            }).catch(() => {});
          }
        }
      } catch {
        // Silently retry on next online event
      }
    };

    window.addEventListener("online", handleOnline);
    return () => window.removeEventListener("online", handleOnline);
  }, [recordStoryDone, recordSyncCheckpoint, registerDevice, sessionUser?.id]);

  async function completeStoryOnce() {
    const isOffline = typeof navigator !== "undefined" && !navigator.onLine;
    if (!completionAuthReady && !isOffline) return false;
    if (completionInFlight.current) return false;
    completionInFlight.current = true;
    let succeeded = false;

    try {
      await captureStoryEvent("story_completed");

      if (
        typeof navigator !== "undefined" &&
        typeof navigator.onLine === "boolean" &&
        !navigator.onLine
      ) {
        const db = getStoryCacheDB();
        await db.enqueue({
          type: "completion",
          payload: { storyId: effectiveStory.id, time: Date.now() },
        });
        await db.markOfflineDone(
          effectiveStory.course_short,
          effectiveStory.id,
        );
        succeeded = true;
        return true;
      }

      await recordStoryDone({
        legacyStoryId: effectiveStory.id,
        time: Date.now(),
      });
      succeeded = true;
      return true;
    } finally {
      if (!succeeded) {
        completionInFlight.current = false;
      }
    }
  }

  async function goToOverview() {
    try {
      await completeStoryOnce();
    } catch (error) {
      console.error("Failed to complete story:", error);
    }

    navigateToOverview();
  }

  function navigateToOverview() {
    const setHash =
      effectiveStory.set_id > 0 ? `#${effectiveStory.set_id}` : "";
    router.push(`/${effectiveStory.course_short}${setHash}`);
  }

  async function onEnd() {
    const didComplete = await completeStoryOnce();
    if (!didComplete) return;
    if (showNextStoryAction && nextStep?.nextStoryId) {
      posthog.capture("story_end_next_clicked", {
        language: effectiveStory.learning_language_long,
        story_id: nextStep.nextStoryId,
        completed_count: nextStep.completedCount,
        total_count: nextStep.totalCount,
      });
      router.push(`/story/${nextStep.nextStoryId}`);
      return;
    }
    navigateToOverview();
  }

  const shouldShowDefaultFinishedButton =
    !isOnline ||
    !sessionUser?.id ||
    nextStep === undefined ||
    nextStep === null;
  const showFinishedPrimaryAction =
    (completionAuthReady || !isOnline) &&
    (shouldShowDefaultFinishedButton || Boolean(finishedLabel));

  return (
    <>
      <StoryProgress
        key={`${effectiveStory.id}:${initialFocusLine ?? "start"}:${mode}`}
        story={effectiveStory}
        crossLinks={crossLinks}
        editHrefBase={editHrefBase}
        initialFocusLine={initialFocusLine}
        settings={{
          hide_questions: effectiveHideStoryQuestions,
          show_all: false,
          show_names: false,
          rtl: effectiveStory.learning_language_rtl,
          highlight_name: highlight_name,
          hideNonHighlighted: hideNonHighlighted,
          setHighlightName: setHighlightName,
          setHideNonHighlighted: setHideNonHighlighted,
          show_hints: true,
          setShowHints: () => {},
          show_audio: true,
          setShowAudio: () => {},
          id: effectiveStory.id,
          show_title_page: mode === "hard",
        }}
        onEnd={onEnd}
        onBackToOverview={goToOverview}
        finishedLabel={finishedLabel}
        nextStoryPreview={nextStoryPreview}
        showFinishedPrimaryAction={showFinishedPrimaryAction}
      />
      {isOnline && (
        <div className="fixed right-4 bottom-24 z-20">
          <DownloadButton
            storyId={effectiveStory.id}
            storyData={effectiveStory as unknown as CachedStoryData}
            courseShort={effectiveStory.course_short}
          />
        </div>
      )}
    </>
  );
}
