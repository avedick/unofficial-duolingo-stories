"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import React from "react";
import type { StoryType } from "@/components/editor/story/syntax_parser_new";
import type {
  StoryElement,
  StoryElementHeader,
  StoryElementLine,
} from "@/components/editor/story/syntax_parser_types";
import { useLocalisation } from "@/components/LocalisationProvider/LocalisationProviderContext";
import Button from "@/components/ui/button";
import { isTypingTarget } from "@/lib/is-typing-target";
import { getAudioCache } from "@/lib/offline/audioCache";
import { BLOB_PUBLIC_BASE, getStoryCacheDB } from "@/lib/offline/db";
import { playSoundEffect } from "@/lib/sound-effects";
import {
  registerStoryAudioStopper,
  stopAllStoryAudio,
  stopHTMLAudioElement,
} from "@/lib/story-audio-lifecycle";
import { splitStoryElementsIntoParts } from "@/lib/story-parts";
import { cn } from "@/lib/utils";
import Legal from "../layout/legal";
import StoryHeader from "../StoryHeader";
import StoryHeaderProgress from "../StoryHeaderProgress";
import StoryTextLine from "../StoryTextLine";
import { getPlayableKeypoints } from "../StoryTextLine/use-audio.hook";

interface StoryAutoPlayProps {
  story: StoryType & {
    id: number;
    set_id?: number;
    learning_language_rtl?: boolean;
    learning_language?: string;
    from_language?: string;
    from_language_name?: string;
    course_short?: string;
    illustrations?: {
      active: string;
      gilded: string;
      locked?: string;
    };
  };
  onFinish?: () => void | Promise<void>;
  onBackToOverview?: () => void | Promise<void>;
}

const autoPlaySettings = {
  hide_questions: true,
  show_all: true,
  show_names: false,
  rtl: false,
  highlight_name: [] as string[],
  hideNonHighlighted: false,
  setHighlightName: () => {},
  setHideNonHighlighted: () => {},
  show_hints: true,
  setShowHints: () => {},
  show_audio: true,
  setShowAudio: () => {},
  id: 0,
  show_title_page: false,
};

type AutoPlayableElement = StoryElementHeader | StoryElementLine;

type TimelineSegment = {
  segmentIndex: number;
  lineIndex: number;
  rawAudioUrl: string;
  audioUrl: string;
  displayElement: AutoPlayableElement;
  keypoints?: { rangeEnd: number; audioStart: number }[];
};

function toAbsoluteAudioUrl(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("blob:")) return trimmed;
  if (/^https?:\/\//.test(trimmed)) return trimmed;
  if (trimmed.startsWith("/")) return trimmed;
  return `${BLOB_PUBLIC_BASE}${trimmed.replace(/^\/+/, "")}`;
}

function getElementRawAudioUrl(element: AutoPlayableElement): string | null {
  const url =
    element.type === "HEADER"
      ? (element.learningLanguageTitleContent?.audio?.url ?? element.audio?.url)
      : (element.line?.content?.audio?.url ?? element.audio?.url);
  return url && url.trim().length > 0 ? url.trim() : null;
}

function getElementKeypoints(
  element: AutoPlayableElement,
): { rangeEnd: number; audioStart: number }[] | undefined {
  const points =
    element.type === "HEADER"
      ? (element.learningLanguageTitleContent?.audio?.keypoints ??
        element.audio?.keypoints)
      : (element.line?.content?.audio?.keypoints ?? element.audio?.keypoints);
  return points?.length ? points : undefined;
}

function stripElementAudioForAutoPlay(element: StoryElement): StoryElement {
  if (element.type === "LINE") {
    return {
      ...element,
      hideRangesForChallenge: undefined,
      line: {
        ...element.line,
        content: {
          ...element.line.content,
          hintMap: [],
          hints_pronunciation: [],
          audio: undefined,
        },
      },
      audio: undefined,
    };
  }

  if (element.type === "HEADER") {
    return {
      ...element,
      learningLanguageTitleContent: {
        ...element.learningLanguageTitleContent,
        hintMap: [],
        hints_pronunciation: [],
        audio: undefined,
      },
      audio: undefined,
    };
  }

  return element;
}

function PlayIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="currentColor"
      className="h-4 w-4 shrink-0"
    >
      <path d="M8 5.14v13.72a1 1 0 0 0 1.53.85l10.78-6.86a1 1 0 0 0 0-1.7L9.53 4.29A1 1 0 0 0 8 5.14Z" />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="currentColor"
      className="h-4 w-4 shrink-0"
    >
      <rect x="6" y="5" width="4.5" height="14" rx="1.2" />
      <rect x="13.5" y="5" width="4.5" height="14" rx="1.2" />
    </svg>
  );
}

function ReplayIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-4 w-4 shrink-0"
    >
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
    </svg>
  );
}

export default function StoryAutoPlay({
  story,
  onFinish,
  onBackToOverview,
}: StoryAutoPlayProps) {
  const router = useRouter();
  const pathname = usePathname();
  const localisation = useLocalisation();

  const parts = React.useMemo(
    () => splitStoryElementsIntoParts(story.elements),
    [story.elements],
  );
  const course =
    story.course_short ?? `${story.learning_language}-${story.from_language}`;
  const storyId = story.id;
  const storyTitle =
    story.from_language_name ||
    (story as { meta?: Record<string, string> }).meta?.fromLanguageName ||
    `Story ${storyId}`;

  const settings = React.useMemo(
    () => ({
      ...autoPlaySettings,
      id: storyId,
      rtl: story.learning_language_rtl ?? false,
    }),
    [story.learning_language_rtl, storyId],
  );

  const timelineSegments = React.useMemo(() => {
    const entries: TimelineSegment[] = [];
    for (const [partIndex, part] of parts.entries()) {
      for (const element of part) {
        if (element.type !== "HEADER" && element.type !== "LINE") continue;

        const rawAudioUrl = getElementRawAudioUrl(element);
        if (!rawAudioUrl) continue;
        const audioUrl = toAbsoluteAudioUrl(rawAudioUrl);
        if (!audioUrl) continue;

        const keypoints = getElementKeypoints(element);
        const processed = stripElementAudioForAutoPlay(element);
        if (processed.type !== "HEADER" && processed.type !== "LINE") continue;

        entries.push({
          segmentIndex: entries.length,
          lineIndex: partIndex,
          rawAudioUrl,
          audioUrl,
          keypoints,
          displayElement: processed,
        });
      }
    }
    return entries;
  }, [parts]);

  const audioRef = React.useRef<HTMLAudioElement>(null);
  const lineRefs = React.useRef<Record<number, HTMLDivElement | null>>({});
  const timelineSegmentsRef = React.useRef<TimelineSegment[]>(timelineSegments);
  const initializedStoryIdRef = React.useRef<number | null>(null);
  const playRequestRef = React.useRef(0);
  const currentSegmentIndexRef = React.useRef(0);
  const loadedSegmentIndexRef = React.useRef<number | null>(null);
  const loadedSrcRef = React.useRef<string | null>(null);
  const pendingMetadataCleanupRef = React.useRef<(() => void) | null>(null);
  const tempBlobUrlsRef = React.useRef<Set<string>>(new Set());
  const mountedRef = React.useRef(true);

  timelineSegmentsRef.current = timelineSegments;

  const [loadState, setLoadState] = React.useState<
    "idle" | "loading" | "ready" | "error"
  >("idle");
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const [currentSegmentIndex, setCurrentSegmentIndex] = React.useState(0);
  const [segmentProgress, setSegmentProgress] = React.useState(0);
  const [isPlaying, setIsPlaying] = React.useState(false);
  const [isFinished, setIsFinished] = React.useState(
    () => timelineSegments.length === 0,
  );
  const [isSubmittingFinish, setIsSubmittingFinish] = React.useState(false);
  const [activeAudioRange, setActiveAudioRange] = React.useState(99999);

  currentSegmentIndexRef.current = currentSegmentIndex;

  const revokeTempBlobUrls = React.useCallback(() => {
    for (const blobUrl of tempBlobUrlsRef.current) {
      try {
        URL.revokeObjectURL(blobUrl);
      } catch {
        // Ignore
      }
    }
    tempBlobUrlsRef.current.clear();
  }, []);

  const clearMediaSession = React.useCallback(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) {
      return;
    }
    try {
      navigator.mediaSession.playbackState = "none";
      navigator.mediaSession.setActionHandler("play", null);
      navigator.mediaSession.setActionHandler("pause", null);
    } catch {
      // Ignore unsupported mediaSession actions
    }
  }, []);

  const stopAndResetAudio = React.useCallback(() => {
    playRequestRef.current += 1;
    pendingMetadataCleanupRef.current?.();
    pendingMetadataCleanupRef.current = null;

    const audio = audioRef.current;
    if (audio) {
      stopHTMLAudioElement(audio);
      audio.removeAttribute("src");
      try {
        audio.load();
      } catch {
        // Ignore in non-browser environments
      }
    }

    loadedSegmentIndexRef.current = null;
    loadedSrcRef.current = null;
    setIsPlaying(false);
    setActiveAudioRange(99999);
    clearMediaSession();
    revokeTempBlobUrls();
    getAudioCache().cleanup();
  }, [clearMediaSession, revokeTempBlobUrls]);

  const pause = React.useCallback(() => {
    playRequestRef.current += 1;
    pendingMetadataCleanupRef.current?.();
    pendingMetadataCleanupRef.current = null;
    try {
      audioRef.current?.pause();
    } catch {
      // Ignore
    }
    setIsPlaying(false);
  }, []);

  const resolveSegmentPlaybackSrc = React.useCallback(
    async (segment: TimelineSegment): Promise<string | null> => {
      // 1. Prefer local IndexedDB AudioCache (instant offline + downloaded online playback)
      try {
        const audioCache = getAudioCache();
        const fromRaw = await audioCache.getCachedAudioUrl(segment.rawAudioUrl);
        if (fromRaw) return fromRaw;
        if (segment.audioUrl !== segment.rawAudioUrl) {
          const fromResolved = await audioCache.getCachedAudioUrl(
            segment.audioUrl,
          );
          if (fromResolved) return fromResolved;
        }
      } catch {
        // IndexedDB unavailable — continue to CacheStorage / network
      }

      const isOffline =
        typeof navigator !== "undefined" &&
        typeof navigator.onLine === "boolean" &&
        !navigator.onLine;

      // 2. When offline, check Service Worker CacheStorage (`audio-v7`)
      if (isOffline) {
        if (typeof caches !== "undefined") {
          try {
            const matched =
              (await caches.match(segment.audioUrl)) ??
              (await caches.match(segment.rawAudioUrl));
            if (matched && matched.ok) {
              const blob = await matched.blob();
              if (blob.size > 0) {
                const blobUrl = URL.createObjectURL(blob);
                tempBlobUrlsRef.current.add(blobUrl);
                return blobUrl;
              }
            }
          } catch {
            // CacheStorage lookup failed
          }
        }
        return null;
      }

      // 3. Online direct playback by track URL (never hits missing stitched-audio)
      return segment.audioUrl;
    },
    [],
  );

  const playSegment = React.useCallback(
    async (targetIndex: number, initialRatio = 0) => {
      const segments = timelineSegmentsRef.current;
      if (!segments.length) return;
      const clampedIndex = Math.max(
        0,
        Math.min(targetIndex, segments.length - 1),
      );
      const clampedRatio = Math.max(0, Math.min(initialRatio, 0.99));
      const segment = segments[clampedIndex];
      if (!segment) return;

      const requestId = ++playRequestRef.current;
      pendingMetadataCleanupRef.current?.();
      pendingMetadataCleanupRef.current = null;

      currentSegmentIndexRef.current = clampedIndex;
      setCurrentSegmentIndex(clampedIndex);
      setSegmentProgress(clampedRatio);
      setActiveAudioRange(99999);
      setIsFinished(false);
      setErrorMessage(null);
      setLoadState("loading");

      const src = await resolveSegmentPlaybackSrc(segment);
      if (requestId !== playRequestRef.current || !mountedRef.current) {
        return;
      }

      if (!src) {
        setLoadState("error");
        setIsPlaying(false);
        setErrorMessage(
          "Offline audio is not cached for this story yet. Download the story while online first.",
        );
        return;
      }

      const audio = audioRef.current;
      if (!audio) return;

      const unregisterStopper = registerStoryAudioStopper(stopAndResetAudio);

      try {
        audio.pause();
        if (
          loadedSrcRef.current !== src ||
          loadedSegmentIndexRef.current !== clampedIndex
        ) {
          loadedSrcRef.current = src;
          loadedSegmentIndexRef.current = clampedIndex;
          audio.src = src;
          audio.load();
        }

        if (clampedRatio > 0) {
          if (Number.isFinite(audio.duration) && audio.duration > 0) {
            audio.currentTime = clampedRatio * audio.duration;
          } else {
            const onLoadedMeta = () => {
              if (
                requestId === playRequestRef.current &&
                Number.isFinite(audio.duration) &&
                audio.duration > 0
              ) {
                audio.currentTime = clampedRatio * audio.duration;
              }
              pendingMetadataCleanupRef.current = null;
            };
            audio.addEventListener("loadedmetadata", onLoadedMeta, {
              once: true,
            });
            pendingMetadataCleanupRef.current = () => {
              audio.removeEventListener("loadedmetadata", onLoadedMeta);
            };
          }
        } else {
          try {
            audio.currentTime = 0;
          } catch {
            // Metadata not loaded yet; playback will start from 0 automatically
          }
        }

        setLoadState("ready");
        await audio.play();

        if (requestId !== playRequestRef.current || !mountedRef.current) {
          stopHTMLAudioElement(audio);
          unregisterStopper();
          return;
        }

        setIsPlaying(true);
      } catch (error) {
        unregisterStopper();
        if (requestId !== playRequestRef.current || !mountedRef.current) {
          return;
        }
        // Unmuted autoplay prior to user gesture or rapid cancellation is normal;
        // keep the high-contrast Play button ready without logging errors.
        if (
          error instanceof DOMException &&
          (error.name === "NotAllowedError" || error.name === "AbortError")
        ) {
          setIsPlaying(false);
          setLoadState("ready");
          return;
        }
        setIsPlaying(false);
        setLoadState("error");
        setErrorMessage("Could not play audio track.");
      }
    },
    [resolveSegmentPlaybackSrc, stopAndResetAudio],
  );

  const togglePlayPause = React.useCallback(async () => {
    if (!timelineSegments.length) return;

    if (isPlaying) {
      pause();
      return;
    }

    if (isFinished) {
      await playSegment(0, 0);
      return;
    }

    const audio = audioRef.current;
    if (
      audio &&
      loadedSrcRef.current &&
      loadedSegmentIndexRef.current === currentSegmentIndexRef.current
    ) {
      const requestId = ++playRequestRef.current;
      registerStoryAudioStopper(stopAndResetAudio);
      try {
        setErrorMessage(null);
        setLoadState("ready");
        await audio.play();
        if (requestId !== playRequestRef.current || !mountedRef.current) {
          stopHTMLAudioElement(audio);
          return;
        }
        setIsPlaying(true);
        return;
      } catch (error) {
        if (
          error instanceof DOMException &&
          (error.name === "NotAllowedError" || error.name === "AbortError")
        ) {
          setIsPlaying(false);
          return;
        }
        // Fall through to re-resolve and reload segment source
      }
    }

    await playSegment(currentSegmentIndexRef.current, segmentProgress);
  }, [
    isFinished,
    isPlaying,
    pause,
    playSegment,
    segmentProgress,
    stopAndResetAudio,
    timelineSegments.length,
  ]);

  const onSeek = React.useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      if (!timelineSegments.length) return;
      const rawValue = Number(event.target.value);
      if (!Number.isFinite(rawValue)) return;

      const total = timelineSegments.length;
      const clamped = Math.max(0, Math.min(rawValue, total));

      if (clamped >= total) {
        pause();
        setCurrentSegmentIndex(total - 1);
        setSegmentProgress(1);
        setIsFinished(true);
        setActiveAudioRange(99999);
        return;
      }

      const nextIndex = Math.min(total - 1, Math.floor(clamped));
      const nextRatio = Math.max(0, Math.min(clamped - nextIndex, 0.99));

      setIsFinished(false);
      setCurrentSegmentIndex(nextIndex);
      setSegmentProgress(nextRatio);
      setActiveAudioRange(99999);

      const audio = audioRef.current;
      if (
        !isPlaying &&
        audio &&
        loadedSrcRef.current &&
        loadedSegmentIndexRef.current === nextIndex &&
        Number.isFinite(audio.duration) &&
        audio.duration > 0
      ) {
        audio.currentTime = nextRatio * audio.duration;
        return;
      }

      if (isPlaying) {
        void playSegment(nextIndex, nextRatio);
      } else {
        loadedSegmentIndexRef.current = null;
        loadedSrcRef.current = null;
      }
    },
    [isPlaying, pause, playSegment, timelineSegments.length],
  );

  // Attach `<audio>` event listeners for sequential progression & word keypoints
  React.useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    const onTimeUpdate = () => {
      const segments = timelineSegmentsRef.current;
      const idx = currentSegmentIndexRef.current;
      const segment = segments[idx];
      const dur = audio.duration;
      const cur = audio.currentTime;

      if (Number.isFinite(dur) && dur > 0) {
        setSegmentProgress(Math.min(1, Math.max(0, cur / dur)));
      }

      const playableKeypoints = getPlayableKeypoints(segment?.keypoints, dur);
      if (!playableKeypoints.length) {
        setActiveAudioRange(99999);
        return;
      }

      const segmentMs = Math.max(0, cur * 1000);
      let nextRange = 99999;
      for (const kp of playableKeypoints) {
        if (segmentMs >= kp.audioStart) nextRange = kp.rangeEnd;
        else break;
      }
      setActiveAudioRange(nextRange);
    };

    const onEnded = () => {
      const segments = timelineSegmentsRef.current;
      const idx = currentSegmentIndexRef.current;
      if (idx + 1 < segments.length) {
        void playSegment(idx + 1, 0);
        return;
      }

      setSegmentProgress(1);
      setIsPlaying(false);
      setIsFinished(true);
      setActiveAudioRange(99999);
      playSoundEffect("done");
    };

    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("timeupdate", onTimeUpdate);
    audio.addEventListener("ended", onEnded);

    return () => {
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("timeupdate", onTimeUpdate);
      audio.removeEventListener("ended", onEnded);
    };
  }, [playSegment]);

  // Start playback once per storyId without restarting when liveStory/cachedStory
  // re-hydrates identical story elements after initialStory SSR paint.
  const hasPlayableSegments = timelineSegments.length > 0;
  React.useEffect(() => {
    if (!hasPlayableSegments) {
      if (initializedStoryIdRef.current !== storyId) {
        setCurrentSegmentIndex(0);
        setSegmentProgress(0);
        setIsFinished(true);
        setActiveAudioRange(99999);
        setErrorMessage(null);
        setLoadState("idle");
      }
      return;
    }

    if (initializedStoryIdRef.current === storyId) {
      return;
    }
    initializedStoryIdRef.current = storyId;
    setCurrentSegmentIndex(0);
    setSegmentProgress(0);
    setIsFinished(false);
    setActiveAudioRange(99999);
    setErrorMessage(null);
    void playSegment(0, 0);
  }, [hasPlayableSegments, playSegment, storyId]);

  // Always stop and reset active audio on unmount or Next.js <Activity> hide.
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      initializedStoryIdRef.current = null;
      stopAndResetAudio();
    };
  }, [stopAndResetAudio]);

  // Stop audio immediately on browser Back/Forward, tab unload, or route transition
  React.useEffect(() => {
    const handleExit = () => {
      stopAndResetAudio();
    };
    window.addEventListener("popstate", handleExit);
    window.addEventListener("pagehide", handleExit);
    return () => {
      window.removeEventListener("popstate", handleExit);
      window.removeEventListener("pagehide", handleExit);
    };
  }, [stopAndResetAudio]);

  React.useEffect(() => {
    if (pathname && !pathname.startsWith(`/story/${storyId}/auto_play`)) {
      stopAndResetAudio();
    }
  }, [pathname, stopAndResetAudio, storyId]);

  // Keyboard shortcut: Space toggles Play/Pause when not typing or focused on a button
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== " " ||
        event.repeat ||
        event.defaultPrevented ||
        isTypingTarget(event.target, { includeButtons: true })
      ) {
        return;
      }
      event.preventDefault();
      void togglePlayPause();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [togglePlayPause]);

  const fallbackCompleteAndLeave = React.useCallback(async () => {
    stopAndResetAudio();
    stopAllStoryAudio();
    const setHash = (story.set_id ?? 0) > 0 ? `#${story.set_id}` : "";
    const targetHref = course ? `/${course}${setHash}` : "/";
    try {
      const db = getStoryCacheDB();
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        await db.enqueue({
          type: "completion",
          payload: { storyId, time: Date.now() },
        });
      }
      if (course) {
        await db.markOfflineDone(course, storyId);
      }
    } catch {
      // Ignore storage errors
    }
    router.push(targetHref);
  }, [course, router, stopAndResetAudio, story.set_id, storyId]);

  const handleFinishClick = React.useCallback(async () => {
    if (isSubmittingFinish) return;
    setIsSubmittingFinish(true);
    stopAndResetAudio();
    stopAllStoryAudio();
    try {
      if (onFinish) {
        await onFinish();
      } else {
        await fallbackCompleteAndLeave();
      }
    } finally {
      setIsSubmittingFinish(false);
    }
  }, [
    fallbackCompleteAndLeave,
    isSubmittingFinish,
    onFinish,
    stopAndResetAudio,
  ]);

  const handleBackToOverviewClick = React.useCallback(async () => {
    if (isSubmittingFinish) return;
    setIsSubmittingFinish(true);
    stopAndResetAudio();
    stopAllStoryAudio();
    try {
      if (onBackToOverview) {
        await onBackToOverview();
      } else if (onFinish) {
        await onFinish();
      } else {
        await fallbackCompleteAndLeave();
      }
    } finally {
      setIsSubmittingFinish(false);
    }
  }, [
    fallbackCompleteAndLeave,
    isSubmittingFinish,
    onBackToOverview,
    onFinish,
    stopAndResetAudio,
  ]);

  const activeLineIndex = React.useMemo(() => {
    if (isFinished) return Math.max(0, parts.length - 1);
    return timelineSegments[currentSegmentIndex]?.lineIndex ?? 0;
  }, [currentSegmentIndex, isFinished, parts.length, timelineSegments]);

  React.useEffect(() => {
    if (isFinished || activeLineIndex === undefined) return;
    const node = lineRefs.current[activeLineIndex];
    if (!node || typeof window === "undefined") return;

    const rect = node.getBoundingClientRect();
    const desiredTop = window.innerHeight / 3;
    const targetY = window.scrollY + rect.top - desiredTop;
    window.scrollTo({ top: Math.max(0, targetY), behavior: "smooth" });
  }, [activeLineIndex, isFinished]);

  React.useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) {
      return;
    }

    const mediaSession = navigator.mediaSession;
    mediaSession.playbackState = isPlaying ? "playing" : "paused";
    if (typeof MediaMetadata !== "undefined") {
      mediaSession.metadata = new MediaMetadata({
        title: storyTitle,
        artist: `Duostories ${story.learning_language ?? ""}`.trim(),
        album: "Duostories",
      });
    }

    mediaSession.setActionHandler("play", () => {
      void togglePlayPause();
    });
    mediaSession.setActionHandler("pause", () => {
      pause();
    });

    return () => {
      mediaSession.setActionHandler("play", null);
      mediaSession.setActionHandler("pause", null);
    };
  }, [isPlaying, pause, story.learning_language, storyTitle, togglePlayPause]);

  const totalSegments = timelineSegments.length;
  const overallProgress =
    totalSegments === 0
      ? 1
      : isFinished
        ? totalSegments
        : Math.min(totalSegments, currentSegmentIndex + segmentProgress);
  const displayedStep =
    totalSegments === 0
      ? 0
      : isFinished
        ? totalSegments
        : Math.min(totalSegments, currentSegmentIndex + 1);

  const buttonLabel =
    loadState === "loading" && !isPlaying
      ? "Loading…"
      : isPlaying
        ? "Pause"
        : isFinished
          ? "Replay"
          : "Play";

  const buttonAriaLabel =
    loadState === "loading" && !isPlaying
      ? "Loading story audio"
      : isPlaying
        ? "Pause story audio"
        : isFinished
          ? "Replay story audio from the beginning"
          : "Play story audio";

  return (
    <div className="min-h-screen pt-[104px] pb-[180px] max-[500px]:pt-[64px] max-[500px]:pb-[150px]">
      <StoryHeaderProgress
        course={course}
        setId={story.set_id}
        progress={overallProgress}
        length={Math.max(totalSegments, 1)}
        showOfflineIndicator
        onQuit={stopAndResetAudio}
      />
      <audio
        ref={audioRef}
        className="pointer-events-none fixed top-[-1000px] left-[-1000px] h-px w-px opacity-0"
        playsInline
      />
      <div className="mx-auto max-w-[520px] px-4">
        <div
          data-cy="autoplay-controls"
          className="sticky top-[98px] z-[15] rounded-2xl border-2 border-[var(--overview-hr)] bg-[var(--body-background)] px-4 py-3 shadow-sm max-[500px]:top-[58px]"
        >
          <div className="grid grid-cols-[auto_1fr_auto] items-center gap-3 max-[420px]:grid-cols-[auto_1fr]">
            <button
              type="button"
              data-cy="autoplay-play-pause"
              aria-label={buttonAriaLabel}
              title={`${buttonAriaLabel} (Space)`}
              onClick={() => {
                void togglePlayPause();
              }}
              disabled={totalSegments === 0}
              className={cn(
                "inline-flex min-h-10 min-w-[104px] cursor-pointer items-center justify-center gap-2 rounded-xl border-2 px-4 py-2 text-[15px] font-extrabold tracking-wide text-white transition-all duration-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1cb0f6] active:translate-y-[2px] disabled:cursor-not-allowed disabled:border-[var(--button-inactive-background)] disabled:bg-[var(--button-inactive-background)] disabled:text-[var(--button-inactive-color)] disabled:shadow-none",
                isPlaying
                  ? "border-[#117eb3] bg-[#1cb0f6] shadow-[0_3px_0_#117eb3] hover:bg-[#149ee0] active:shadow-[0_1px_0_#117eb3]"
                  : "border-[#46a302] bg-[#58cc02] shadow-[0_3px_0_#46a302] hover:bg-[#4eb800] active:shadow-[0_1px_0_#46a302]",
              )}
            >
              {isPlaying ? (
                <PauseIcon />
              ) : isFinished ? (
                <ReplayIcon />
              ) : (
                <PlayIcon />
              )}
              <span>{buttonLabel}</span>
            </button>

            <input
              aria-label="Story listening progress"
              className="autoplay-slider w-full cursor-pointer"
              type="range"
              min={0}
              max={Math.max(totalSegments, 1)}
              step={0.01}
              value={overallProgress}
              onChange={onSeek}
              disabled={totalSegments === 0}
            />

            <div
              aria-live="off"
              className="min-w-[54px] text-right text-[13px] font-bold tabular-nums text-[var(--text-color-dim)] max-[420px]:col-span-full max-[420px]:text-right"
            >
              {displayedStep} / {totalSegments}
            </div>
          </div>

          <div className="mt-1.5 flex items-center justify-between text-[12px] text-[var(--text-color-dim)]">
            <span>
              {isFinished
                ? "Finished listening — press FINISHED below to save progress"
                : isPlaying
                  ? "Listening mode — playing dialogue"
                  : "Paused — press Play or Space to listen"}
            </span>
          </div>

          {totalSegments === 0 && (
            <div className="mt-2 text-[13px] text-[var(--text-color-dim)]">
              This story has no audio tracks yet, so autoplay is unavailable.{" "}
              <Link
                href={`/story/${story.id}`}
                onClick={stopAndResetAudio}
                className="font-semibold text-[var(--link-blue)] underline underline-offset-2"
              >
                Open in reading mode
              </Link>
            </div>
          )}

          {loadState === "error" && errorMessage && (
            <div
              role="alert"
              className="mt-2 rounded-lg border border-red-400/50 bg-red-500/10 px-3 py-1.5 text-[12px] font-semibold text-[var(--error-red)]"
            >
              {errorMessage}
            </div>
          )}
        </div>

        <div
          className={cn(
            "select-none pt-6",
            story.learning_language_rtl && "[direction:rtl]",
          )}
        >
          <Legal />
          {parts.map((part, partIndex) => (
            <AutoPlayPart
              key={partIndex}
              partIndex={partIndex}
              part={part}
              settings={settings}
              activeLineIndex={activeLineIndex}
              isFinished={isFinished}
              lineRefs={lineRefs}
              activeAudioRange={activeAudioRange}
            />
          ))}

          {isFinished && (
            <div
              id="finishedPage"
              data-cy="finished"
              className="mt-10 rounded-2xl border-2 border-[var(--overview-hr)] bg-[var(--body-background-faint)] px-6 py-8 text-center"
            >
              {story.illustrations?.active ? (
                <div className="relative mx-auto mb-4 h-28 w-28">
                  <img
                    src={
                      story.illustrations.gilded || story.illustrations.active
                    }
                    alt=""
                    className="mx-auto h-full w-full object-contain"
                  />
                </div>
              ) : null}
              <h2 className="m-0 text-xl font-extrabold text-[var(--text-color)]">
                {localisation("story_finished") || "Story complete!"}
              </h2>
              <p className="mt-1 text-[15px] text-[var(--text-color-dim)]">
                {localisation("story_finished_subtitle", {
                  $story_title: storyTitle,
                }) || `You finished ${storyTitle}`}
              </p>
            </div>
          )}
        </div>
      </div>

      {isFinished && (
        <div
          data-story-footer
          className="fixed bottom-0 left-0 z-20 flex h-[124px] w-full items-center border-t-2 border-[var(--header-border)] bg-[var(--body-background)] px-6 py-4 max-[800px]:h-auto max-[500px]:px-4 max-[500px]:py-3"
        >
          <div className="mx-auto flex w-full max-w-[921px] items-center justify-between gap-4 max-[600px]:flex-col-reverse max-[600px]:items-stretch">
            <Button
              type="button"
              variant="secondary"
              disabled={isSubmittingFinish}
              className="min-h-12 min-w-[190px] max-[600px]:w-full"
              onClick={() => {
                void handleBackToOverviewClick();
              }}
            >
              Back to overview
            </Button>
            <Button
              type="button"
              data-cy="autoplay-finished"
              disabled={isSubmittingFinish}
              className="min-h-12 min-w-[190px] max-[600px]:w-full"
              onClick={() => {
                void handleFinishClick();
              }}
            >
              {isSubmittingFinish
                ? "..."
                : (localisation("button_finished") ?? "FINISHED")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

interface AutoPlayPartProps {
  partIndex: number;
  part: StoryElement[];
  settings: typeof autoPlaySettings & { rtl: boolean };
  activeLineIndex?: number;
  isFinished: boolean;
  lineRefs: React.MutableRefObject<Record<number, HTMLDivElement | null>>;
  activeAudioRange: number;
}

function AutoPlayPart({
  partIndex,
  part,
  settings,
  activeLineIndex,
  isFinished,
  lineRefs,
  activeAudioRange,
}: AutoPlayPartProps) {
  return (
    <div className="part">
      {part.map((element, i) => (
        <AutoPlayElement
          key={i}
          partIndex={partIndex}
          element={element}
          settings={settings}
          activeLineIndex={activeLineIndex}
          isFinished={isFinished}
          lineRefs={lineRefs}
          activeAudioRange={activeAudioRange}
        />
      ))}
    </div>
  );
}

interface AutoPlayElementProps {
  partIndex: number;
  element: StoryElement;
  settings: typeof autoPlaySettings & { rtl: boolean };
  activeLineIndex?: number;
  isFinished: boolean;
  lineRefs: React.MutableRefObject<Record<number, HTMLDivElement | null>>;
  activeAudioRange: number;
}

function AutoPlayElement({
  partIndex,
  element,
  settings,
  activeLineIndex,
  isFinished,
  lineRefs,
  activeAudioRange,
}: AutoPlayElementProps) {
  const processedElement = stripElementAudioForAutoPlay(element);
  const lineIndex = partIndex;
  const visibleUntil = isFinished
    ? Number.MAX_SAFE_INTEGER
    : (activeLineIndex ?? 0);

  if (lineIndex > visibleUntil) {
    return null;
  }

  const isActive = !isFinished && activeLineIndex === lineIndex;
  const className = cn(
    "rounded-xl transition-colors duration-150 ease-in-out",
    isActive && "bg-[rgba(120,200,0,0.12)]",
  );

  if (processedElement.type === "HEADER") {
    return (
      <div
        className={className}
        ref={(node) => {
          lineRefs.current[lineIndex] = node;
        }}
      >
        <StoryHeader
          active={false}
          element={processedElement as StoryElementHeader}
          settings={settings}
          hideAudioButton={true}
          audioRangeOverride={isActive ? activeAudioRange : undefined}
        />
      </div>
    );
  }

  if (processedElement.type === "LINE") {
    return (
      <div
        className={className}
        ref={(node) => {
          lineRefs.current[lineIndex] = node;
        }}
      >
        <StoryTextLine
          active={false}
          element={processedElement as StoryElementLine}
          settings={settings}
          hideAudioButton={true}
          audioRangeOverride={isActive ? activeAudioRange : undefined}
        />
      </div>
    );
  }

  return null;
}
