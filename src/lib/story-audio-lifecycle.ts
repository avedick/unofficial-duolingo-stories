import { stopAllSoundEffects } from "./sound-effects";

const activeStoryAudioStoppers = new Set<() => void>();

/**
 * Registers a cleanup/stop callback for an active story audio player and
 * returns an unregister function.
 */
export function registerStoryAudioStopper(stopFn: () => void): () => void {
  activeStoryAudioStoppers.add(stopFn);
  return () => {
    activeStoryAudioStoppers.delete(stopFn);
  };
}

/**
 * Safely pauses an HTMLAudioElement and rewinds `currentTime` to `0`.
 */
export function stopHTMLAudioElement(
  audio: HTMLAudioElement | null | undefined,
): void {
  if (!audio) return;
  try {
    audio.pause();
  } catch {
    // Ignore pause errors in non-DOM test environments
  }
  try {
    audio.currentTime = 0;
  } catch {
    // Ignore currentTime errors before metadata is loaded
  }
}

/**
 * Immediately stops all active story voice playback (both normal reader lines
 * and Listening mode), clears registered timers/listeners, stops sound effects,
 * and pauses/rewinds any mounted `<audio>` elements.
 */
export function stopAllStoryAudio(): void {
  const stoppers = Array.from(activeStoryAudioStoppers);
  activeStoryAudioStoppers.clear();
  for (const stop of stoppers) {
    try {
      stop();
    } catch {
      // Ensure remaining stoppers still run
    }
  }

  if (typeof window !== "undefined" && Array.isArray(window.playing_audio)) {
    const legacyPlaying = [...window.playing_audio];
    window.playing_audio = [];
    for (const cancel of legacyPlaying) {
      try {
        cancel();
      } catch {
        // Ignore individual cancel errors
      }
    }
  }

  stopAllSoundEffects();

  if (
    typeof document !== "undefined" &&
    typeof document.querySelectorAll === "function"
  ) {
    const elements = document.querySelectorAll("audio");
    for (const el of elements) {
      stopHTMLAudioElement(el);
    }
  }
}
