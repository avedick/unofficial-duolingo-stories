import React from "react";
import type {
  Audio,
  StoryElementHeader,
  StoryElementLine,
} from "@/components/editor/story/syntax_parser_types";
import { getAudioCache } from "@/lib/offline/audioCache";
import {
  registerStoryAudioStopper,
  stopHTMLAudioElement,
} from "@/lib/story-audio-lifecycle";

declare global {
  interface Window {
    playing_audio?: Array<() => void>;
  }
}

type UseAudioElement = StoryElementLine | StoryElementHeader;

export function getPlayableKeypoints(
  keypoints: Audio["keypoints"],
  durationSeconds: number,
) {
  if (!keypoints?.length) return [];
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return keypoints;
  }

  const durationMs = durationSeconds * 1000;
  return keypoints.filter(
    (keypoint) =>
      Number.isFinite(keypoint.audioStart) &&
      keypoint.audioStart >= 0 &&
      keypoint.audioStart <= durationMs,
  );
}

export default function useAudio(
  element: UseAudioElement,
  active: boolean,
  enabled = true,
) {
  const [audioRange, setAudioRange] = React.useState(99999);
  const audio: Audio | undefined =
    element.type === "LINE"
      ? element.line?.content?.audio
      : element.learningLanguageTitleContent?.audio;
  const ref = React.useRef<HTMLAudioElement>(null);
  const cancelPlaybackRef = React.useRef<(() => void) | null>(null);
  const playbackGenerationRef = React.useRef(0);
  // Autoplay request timestamp. Kept until playback actually starts (or the
  // request expires), so an effect cleanup that aborts the pending play()
  // (StrictMode, hidden Activity) can retry.
  const autoplayRequestRef = React.useRef<number | null>(null);

  const playAudio = React.useCallback(async () => {
    if (!enabled || !audio?.url || !ref.current) return;

    const audioObject = ref.current;
    const generation = ++playbackGenerationRef.current;

    // Stop any currently playing audio across lines
    if (typeof window !== "undefined" && window.playing_audio?.length) {
      const activeCancels = [...window.playing_audio];
      window.playing_audio = [];
      for (const cancelFn of activeCancels) {
        cancelFn();
      }
    }
    if (typeof window !== "undefined") {
      window.playing_audio = [];
    }

    const timeouts: number[] = [];
    let completionTimeout: number | undefined;
    let cancelled = false;
    let unregisterLifecycle: (() => void) | null = null;

    const clearScheduledUpdates = () => {
      timeouts.forEach(clearTimeout);
      timeouts.length = 0;
      if (completionTimeout !== undefined) {
        clearTimeout(completionTimeout);
        completionTimeout = undefined;
      }
    };

    const completePlayback = () => {
      clearScheduledUpdates();
      unregisterLifecycle?.();
      unregisterLifecycle = null;
      if (typeof window !== "undefined" && window.playing_audio) {
        window.playing_audio = window.playing_audio.filter(
          (entry) => entry !== cancel,
        );
      }
      if (cancelPlaybackRef.current === cancel) {
        cancelPlaybackRef.current = null;
      }
      setAudioRange(9999);
    };

    const cancel = () => {
      if (cancelled) return;
      cancelled = true;
      if (playbackGenerationRef.current === generation) {
        playbackGenerationRef.current += 1;
      }
      clearScheduledUpdates();
      unregisterLifecycle?.();
      unregisterLifecycle = null;
      audioObject.removeEventListener("ended", completePlayback);
      stopHTMLAudioElement(audioObject);
      if (typeof window !== "undefined" && window.playing_audio) {
        window.playing_audio = window.playing_audio.filter(
          (entry) => entry !== cancel,
        );
      }
      if (cancelPlaybackRef.current === cancel) {
        cancelPlaybackRef.current = null;
      }
      setAudioRange(99999);
    };

    // Register cancel BEFORE async cache lookup & play() so closing or
    // navigating away mid-load immediately aborts playback.
    unregisterLifecycle = registerStoryAudioStopper(cancel);
    if (typeof window !== "undefined") {
      window.playing_audio?.push(cancel);
    }
    cancelPlaybackRef.current = cancel;

    try {
      let playUrl = audio.url;
      if (
        typeof navigator !== "undefined" &&
        typeof navigator.onLine === "boolean" &&
        !navigator.onLine
      ) {
        const cachedUrl = await getAudioCache().getCachedAudioUrl(audio.url);
        if (cachedUrl) {
          playUrl = cachedUrl;
        }
      }

      if (cancelled || generation !== playbackGenerationRef.current) {
        stopHTMLAudioElement(audioObject);
        return;
      }

      const audioUrl =
        playUrl.startsWith("blob") ||
        playUrl.startsWith("http") ||
        playUrl.startsWith("/")
          ? playUrl
          : `https://ptoqrnbx8ghuucmt.public.blob.vercel-storage.com/${playUrl}`;

      audioObject.src = audioUrl;
      audioObject.pause();
      audioObject.load();
      audioObject.currentTime = 0;
      await audioObject.play();

      if (cancelled || generation !== playbackGenerationRef.current) {
        stopHTMLAudioElement(audioObject);
        return;
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") {
        cancel();
        return;
      }
      autoplayRequestRef.current = null;
      cancel();
      console.error("Failed to play audio:", e);
      return;
    }
    autoplayRequestRef.current = null;

    // Set up keypoint timeouts (if available for word highlighting)
    getPlayableKeypoints(audio.keypoints, audioObject.duration).forEach(
      (keypoint) => {
        const timeout = window.setTimeout(() => {
          if (!cancelled && generation === playbackGenerationRef.current) {
            setAudioRange(keypoint.rangeEnd);
          }
        }, keypoint.audioStart);
        timeouts.push(timeout);
      },
    );

    // Set up completion timeout
    if (Number.isFinite(audioObject.duration) && audioObject.duration > 0) {
      completionTimeout = window.setTimeout(
        completePlayback,
        Math.max(0, audioObject.duration * 1000 - 150),
      );
    }

    audioObject.addEventListener("ended", completePlayback, { once: true });

    return cancel;
  }, [audio, enabled]);

  React.useEffect(() => {
    if (!enabled) return;
    if (!active) return;
    if (typeof window === "undefined") return;

    if (element.type !== "HEADER" && element.type !== "LINE") return;

    const raw = window.sessionStorage.getItem("story_autoplay_ts");
    if (raw) {
      window.sessionStorage.removeItem("story_autoplay_ts");
      const ts = Number(raw);
      if (Number.isFinite(ts)) autoplayRequestRef.current = ts;
    }
    const requestedAt = autoplayRequestRef.current;
    if (requestedAt === null) return;
    if (Date.now() - requestedAt > 10_000) {
      autoplayRequestRef.current = null;
      return;
    }

    void playAudio();

    return () => {
      cancelPlaybackRef.current?.();
    };
  }, [active, element.type, enabled, playAudio]);

  // Navigating away keeps the page mounted but hidden (Cache Components
  // Activity), so stop playback and rewind explicitly when effects clean up.
  React.useEffect(() => {
    const mountedAudio = ref.current;
    return () => {
      playbackGenerationRef.current += 1;
      cancelPlaybackRef.current?.();
      stopHTMLAudioElement(ref.current ?? mountedAudio);
    };
  }, []);

  if (!audio?.url) {
    return [audioRange, undefined, ref, undefined] as const;
  }

  const audioUrl =
    audio.url.startsWith("blob") ||
    audio.url.startsWith("http") ||
    audio.url.startsWith("/")
      ? audio.url
      : `https://ptoqrnbx8ghuucmt.public.blob.vercel-storage.com/${audio.url}`;

  return [audioRange, playAudio, ref, audioUrl] as const;
}
