import { mutation, query } from "./_generated/server";
import { v } from "convex/values";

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
  },
});

export const getDeltaSince = query({
  args: {
    since: v.number(),
  },
  returns: v.array(
    v.object({
      storyId: v.number(),
      lastModified: v.optional(v.number()),
      isDeleted: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    const stories = await ctx.db
      .query("stories")
      .withIndex("by_legacy_id")
      .collect();

    const deltas: {
      storyId: number;
      lastModified?: number;
      isDeleted: boolean;
    }[] = [];

    for (const story of stories) {
      if (typeof story.legacyId !== "number") continue;

      const changedAt = Math.max(
        story.change_date ?? 0,
        story.date ?? 0,
        story.date_published ?? 0,
        story._creationTime,
      );

      if (changedAt > args.since) {
        deltas.push({
          storyId: story.legacyId,
          lastModified: changedAt,
          isDeleted: story.deleted,
        });
      }
    }

    return deltas;
  },
});