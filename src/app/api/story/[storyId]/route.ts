import { fetchQuery } from "convex/nextjs";
import { api } from "@convex/_generated/api";
import { NextResponse } from "next/server";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ storyId: string }> },
) {
  const { storyId } = await params;
  const id = Number(storyId);
  if (!Number.isFinite(id) || id <= 0) {
    return NextResponse.json({ error: "Invalid storyId" }, { status: 400 });
  }

  const story = await fetchQuery(api.storyRead.getStoryByLegacyId, {
    storyId: id,
  });

  if (!story) {
    return NextResponse.json({ error: "Story not found" }, { status: 404 });
  }

  return NextResponse.json(story);
}
