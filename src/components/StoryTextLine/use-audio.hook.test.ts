import assert from "node:assert/strict";
import test from "node:test";
import {
  registerStoryAudioStopper,
  stopAllStoryAudio,
  stopHTMLAudioElement,
} from "@/lib/story-audio-lifecycle";
import { getPlayableKeypoints } from "./use-audio.hook";

test("getPlayableKeypoints removes markers after the audio duration", () => {
  assert.deepEqual(
    getPlayableKeypoints(
      [
        { rangeEnd: 2, audioStart: 80 },
        { rangeEnd: 7, audioStart: 596 },
        { rangeEnd: 30, audioStart: 15312 },
      ],
      1.7,
    ),
    [
      { rangeEnd: 2, audioStart: 80 },
      { rangeEnd: 7, audioStart: 596 },
    ],
  );
});

test("getPlayableKeypoints preserves markers when duration is unavailable", () => {
  const keypoints = [
    { rangeEnd: 2, audioStart: 80 },
    { rangeEnd: 30, audioStart: 15312 },
  ];

  assert.deepEqual(getPlayableKeypoints(keypoints, Number.NaN), keypoints);
});

test("stopAllStoryAudio pauses active audio, resets currentTime to 0, and clears registered stoppers", () => {
  let pausedCount = 0;
  const fakeAudio = {
    currentTime: 4.2,
    pause() {
      pausedCount += 1;
    },
  } as unknown as HTMLAudioElement;

  let stopperInvocations = 0;
  registerStoryAudioStopper(() => {
    stopperInvocations += 1;
    stopHTMLAudioElement(fakeAudio);
  });

  stopAllStoryAudio();

  assert.equal(stopperInvocations, 1);
  assert.equal(pausedCount, 1);
  assert.equal(fakeAudio.currentTime, 0);

  // Subsequent call must not re-invoke cleared stoppers
  stopAllStoryAudio();
  assert.equal(stopperInvocations, 1);
});
