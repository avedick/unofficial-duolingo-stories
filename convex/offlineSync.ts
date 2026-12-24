import { v } from "convex/values";
import { mutation, query } from "./_generated/server";

const DEFAULT_DELTA_SCAN_LIMIT = 500;
const MAX_DELTA_SCAN_LIMIT = 1_000;

/**
 * Registers or updates a client device used for offline story caching and sync.
 * Upserts a record in `user_devices` keyed by `deviceId` and updates `lastSyncAt`.
 */
export const registerDevice = mutation({
  args: {
    deviceId: v.string(),
    userId: v.optional(v.string()),
    userAgent: v.string(),
    storageVersion: v.number(),
  },
  returns: v.string(),
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("user_devices")
      .withIndex("by_device_id", (q) => q.eq("deviceId", args.deviceId))
      .unique();

    const now = Date.now();

    if (existing) {
      await ctx.db.patch(existing._id, {
        userId: args.userId,
        userAgent: args.userAgent,
        lastSyncAt: now,
        storageVersion: args.storageVersion,
      });
      return existing._id;
    }

    const id = await ctx.db.insert("user_devices", {
      deviceId: args.deviceId,
      userId: args.userId,
      userAgent: args.userAgent,
      lastSyncAt: now,
      createdAt: now,
      storageVersion: args.storageVersion,
    });
    return id;
  },
});

/**
 * Updates `lastSyncAt` on an existing `user_devices` record after a successful
 * offline pending-queue flush.
 */
export const recordSyncCheckpoint = mutation({
  args: {
    deviceId: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("user_devices")
      .withIndex("by_device_id", (q) => q.eq("deviceId", args.deviceId))
      .unique();

    if (!existing) {
      throw new Error(`Device not found: ${args.deviceId}`);
    }

    await ctx.db.patch(existing._id, {
      lastSyncAt: Date.now(),
    });
    return null;
  },
});

const deltaEntryValidator = v.object({
  storyId: v.number(),
  lastModified: v.optional(v.number()),
  isDeleted: v.boolean(),
});

/**
 * Returns story cache invalidation deltas modified after `since` (epoch ms).
 * - When `storyIds` is provided, performs bounded indexed lookups only for the
 *   client's cached stories and checks `story_public_content.lastUpdated`.
 * - Stories that were deleted or unpublished (`!story.public`) are flagged with
 *   `isDeleted: true` so the client evicts them from IndexedDB.
 */
export const getDeltaSince = query({
  args: {
    since: v.number(),
    storyIds: v.optional(v.array(v.number())),
    limit: v.optional(v.number()),
  },
  returns: v.array(deltaEntryValidator),
  handler: async (ctx, args) => {
    const maxItems = Math.min(
      Math.max(Math.trunc(args.limit ?? DEFAULT_DELTA_SCAN_LIMIT), 1),
      MAX_DELTA_SCAN_LIMIT,
    );

    const deltasByStoryId = new Map<
      number,
      { storyId: number; lastModified?: number; isDeleted: boolean }
    >();

    if (args.storyIds !== undefined) {
      const uniqueIds = Array.from(new Set(args.storyIds)).slice(0, maxItems);
      for (const legacyStoryId of uniqueIds) {
        const story = await ctx.db
          .query("stories")
          .withIndex("by_legacy_id", (q) => q.eq("legacyId", legacyStoryId))
          .unique();

        if (!story) {
          deltasByStoryId.set(legacyStoryId, {
            storyId: legacyStoryId,
            isDeleted: true,
          });
          continue;
        }

        const publicContent = await ctx.db
          .query("story_public_content")
          .withIndex("by_story", (q) => q.eq("storyId", story._id))
          .unique();

        const changedAt = Math.max(
          story.change_date ?? 0,
          story.date ?? 0,
          story.date_published ?? 0,
          publicContent?.lastUpdated ?? 0,
          story._creationTime,
        );
        const isDeleted = story.deleted || !story.public;

        if (isDeleted || changedAt > args.since) {
          deltasByStoryId.set(legacyStoryId, {
            storyId: legacyStoryId,
            lastModified: changedAt,
            isDeleted,
          });
        }
      }

      return Array.from(deltasByStoryId.values());
    }

    const stories = await ctx.db
      .query("stories")
      .withIndex("by_legacy_id")
      .order("desc")
      .take(maxItems);

    for (const story of stories) {
      if (typeof story.legacyId !== "number") continue;

      const changedAt = Math.max(
        story.change_date ?? 0,
        story.date ?? 0,
        story.date_published ?? 0,
        story._creationTime,
      );

      if (changedAt > args.since) {
        deltasByStoryId.set(story.legacyId, {
          storyId: story.legacyId,
          lastModified: changedAt,
          isDeleted: story.deleted || !story.public,
        });
      }
    }

    const updatedContents = await ctx.db
      .query("story_public_content")
      .withIndex("by_updated", (q) => q.gt("lastUpdated", args.since))
      .order("desc")
      .take(maxItems);

    for (const contentRow of updatedContents) {
      const story = await ctx.db.get(contentRow.storyId);
      if (!story || typeof story.legacyId !== "number") continue;

      const existing = deltasByStoryId.get(story.legacyId);
      const changedAt = Math.max(
        existing?.lastModified ?? 0,
        contentRow.lastUpdated,
        story.change_date ?? 0,
        story._creationTime,
      );
      deltasByStoryId.set(story.legacyId, {
        storyId: story.legacyId,
        lastModified: changedAt,
        isDeleted: story.deleted || !story.public,
      });
    }

    return Array.from(deltasByStoryId.values());
  },
});
