"use client";
import Link from "next/link";
import React from "react";
import { OfflineIndicator } from "@/lib/offline/OfflineIndicator";
import { stopAllStoryAudio } from "@/lib/story-audio-lifecycle";
import ProgressBar from "../ProgressBar";
import VisuallyHidden from "../VisuallyHidden";

interface StoryHeaderProgressProps {
  course: string;
  setId?: number;
  progress?: number;
  length?: number;
  editHref?: string;
  showOfflineIndicator?: boolean;
  onQuit?: () => void;
}

function PencilIcon() {
  return (
    <svg
      aria-hidden="true"
      className="h-6 w-6"
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path
        d="M4 20L8.5 18.9L18.4 9C19.2 8.2 19.2 6.9 18.4 6.1L17.9 5.6C17.1 4.8 15.8 4.8 15 5.6L5.1 15.5L4 20Z"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M13.5 7L17 10.5"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function StoryHeaderProgress({
  course,
  setId,
  progress,
  length,
  editHref,
  showOfflineIndicator = false,
  onQuit,
}: StoryHeaderProgressProps) {
  const courseHref = course
    ? (setId ?? 0) > 0
      ? `/${course}#${setId}`
      : `/${course}`
    : "/";
  const hasProgressBar = progress !== undefined && length !== undefined;

  return (
    <div
      className="fixed top-0 right-0 left-0 z-20 bg-[var(--body-background)] print:static"
      data-story-header-progress
    >
      <div className="mx-auto flex max-w-[1000px] items-center gap-4 px-10 py-10 max-[500px]:px-5 max-[500px]:py-[17px]">
        <Link
          className="inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center align-middle text-[var(--title-color-dim)] transition-colors hover:text-[var(--text-color)]"
          data-cy="quit"
          href={courseHref}
          onClick={() => {
            stopAllStoryAudio();
            onQuit?.();
          }}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 18 18"
            fill="none"
            className="h-[18px] w-[18px]"
          >
            <path
              d="M2.5 2.5L15.5 15.5M15.5 2.5L2.5 15.5"
              stroke="currentColor"
              strokeWidth="2.8"
              strokeLinecap="round"
            />
          </svg>
          <VisuallyHidden>Back to Course Page</VisuallyHidden>
        </Link>
        {hasProgressBar && <ProgressBar progress={progress} length={length} />}
        {showOfflineIndicator ? (
          <React.Suspense fallback={null}>
            <OfflineIndicator
              className={
                hasProgressBar
                  ? "shrink-0 print:hidden"
                  : "ml-auto shrink-0 print:hidden"
              }
            />
          </React.Suspense>
        ) : null}
        {editHref ? (
          <Link
            href={editHref}
            onClick={() => {
              stopAllStoryAudio();
            }}
            className="ml-2 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[var(--header-border)] bg-[var(--body-background)] text-[var(--text-color-dim)] transition-colors duration-100 hover:border-[color:color-mix(in_srgb,var(--link-blue)_22%,var(--header-border))] hover:bg-[color:color-mix(in_srgb,var(--overview-hr)_35%,var(--body-background))] hover:text-[var(--text-color)] active:bg-[color:color-mix(in_srgb,var(--overview-hr)_55%,var(--body-background))] max-[500px]:h-10 max-[500px]:w-10"
          >
            <PencilIcon />
            <VisuallyHidden>Edit story</VisuallyHidden>
          </Link>
        ) : null}
      </div>
    </div>
  );
}

export default StoryHeaderProgress;
