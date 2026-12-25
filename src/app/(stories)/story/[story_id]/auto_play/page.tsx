import { notFound, permanentRedirect } from "next/navigation";
import React, { Suspense } from "react";
import LocalisationProvider from "@/components/LocalisationProvider";
import { get_story, get_story_meta } from "../getStory";
import StoryWrapper from "./story_wrapper";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

function parseStoryId(slug: string): number {
  if (!/^\d+$/.test(slug)) notFound();
  const story_id = Number(slug);
  if (!Number.isSafeInteger(story_id)) notFound();
  return story_id;
}

async function resolveStoryMetaOrRedirect(story_id: number) {
  const storyMeta = await get_story_meta(story_id);
  if (storyMeta && "deleted" in storyMeta) {
    if (storyMeta.coursePublic && storyMeta.courseShort) {
      permanentRedirect(`/${storyMeta.courseShort}`);
    }
    notFound();
  }
  if (!storyMeta) notFound();
  return storyMeta;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ story_id: string }>;
}) {
  const story_id = parseStoryId((await params).story_id);
  const story = await resolveStoryMetaOrRedirect(story_id);

  return {
    title: `${story.from_language_name} - Duostories ${story.learning_language_long} from ${story.from_language_long}`,
    alternates: {
      canonical: `https://duostories.org/story/${story_id}/auto_play`,
    },
    keywords: [story.learning_language_long],
    openGraph: {
      images: [
        `/api/og-story?title=${story.from_language_name}&image=${story.image}&name=${story.learning_language_long}`,
      ],
      url: `https://duostories.org/story/${story_id}/auto_play`,
      type: "website",
    },
  };
}

export default async function Page({
  params,
}: {
  params: Promise<{ story_id: string }>;
}) {
  const story_id = parseStoryId((await params).story_id);
  const story = await get_story(story_id);
  if (!story) {
    await resolveStoryMetaOrRedirect(story_id);
    notFound();
  }

  return (
    <LocalisationProvider lang={story.from_language_id}>
      <Suspense fallback={null}>
        <StoryWrapper storyId={story_id} initialStory={story} />
      </Suspense>
    </LocalisationProvider>
  );
}
