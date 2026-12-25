import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import {
  internalMutation,
  type MutationCtx,
  mutation,
  type QueryCtx,
  query,
} from "./_generated/server";
import { upsertPublicStoryContent } from "./lib/publicStoryContent";

const DEFAULT_DELTA_SCAN_LIMIT = 500;
const MAX_DELTA_SCAN_LIMIT = 1_000;
const MAX_TRACKED_STORY_IDS = 500;
const MAX_TRACKED_COURSES = 200;
const MAX_USER_DEVICES_RETURNED = 20;

function assertValidDeviceId(deviceId: string): void {
  if (deviceId.trim().length === 0) {
    throw new Error("Invalid deviceId: must not be empty");
  }
}

function assertValidStorageVersion(storageVersion: number): void {
  if (!Number.isInteger(storageVersion) || storageVersion < 1) {
    throw new Error(
      `Invalid storageVersion: expected positive integer, received ${storageVersion}`,
    );
  }
}

function assertValidExpectedSyncVersion(expectedSyncVersion: number): void {
  if (!Number.isInteger(expectedSyncVersion) || expectedSyncVersion < 0) {
    throw new Error(
      `Invalid expectedSyncVersion: expected non-negative integer, received ${expectedSyncVersion}`,
    );
  }
}

function assertValidCachedTotalBytes(cachedTotalBytes: number): void {
  if (!Number.isFinite(cachedTotalBytes) || cachedTotalBytes < 0) {
    throw new Error(
      `Invalid cachedTotalBytes: expected non-negative number, received ${cachedTotalBytes}`,
    );
  }
}

function normalizeStoryIds(ids: Array<number>): Array<number> {
  return Array.from(
    new Set(
      ids.map((n) => Math.trunc(n)).filter((n) => Number.isFinite(n) && n > 0),
    ),
  )
    .sort((a, b) => a - b)
    .slice(0, MAX_TRACKED_STORY_IDS);
}

function normalizeCourseShorts(courses: Array<string>): Array<string> {
  return Array.from(
    new Set(courses.map((c) => c.trim()).filter((c) => c.length > 0)),
  )
    .sort((a, b) => a.localeCompare(b))
    .slice(0, MAX_TRACKED_COURSES);
}

async function resolveAuthenticatedUserId(
  ctx: QueryCtx | MutationCtx,
): Promise<string | undefined> {
  const identity = (await ctx.auth.getUserIdentity()) as {
    subject?: string | null;
    userId?: string | number | null;
    tokenIdentifier?: string | null;
  } | null;
  if (!identity) return undefined;
  if (typeof identity.subject === "string" && identity.subject.length > 0) {
    return identity.subject;
  }
  if (identity.userId !== undefined && identity.userId !== null) {
    return String(identity.userId);
  }
  if (
    typeof identity.tokenIdentifier === "string" &&
    identity.tokenIdentifier.length > 0
  ) {
    return identity.tokenIdentifier;
  }
  return undefined;
}

/**
 * Registers or updates a client device used for offline story caching and sync.
 * Upserts a record in `user_devices` keyed by `deviceId`, preserves or updates
 * tracked offline content, and initializes or increments `syncVersion`.
 */
export const registerDevice = mutation({
  args: {
    deviceId: v.string(),
    userId: v.optional(v.string()),
    userAgent: v.string(),
    storageVersion: v.number(),
    cachedStoryIds: v.optional(v.array(v.number())),
    cachedCourseShorts: v.optional(v.array(v.string())),
    cachedTotalBytes: v.optional(v.number()),
  },
  returns: v.string(),
  handler: async (ctx, args) => {
    assertValidDeviceId(args.deviceId);
    assertValidStorageVersion(args.storageVersion);
    if (args.cachedTotalBytes !== undefined) {
      assertValidCachedTotalBytes(args.cachedTotalBytes);
    }

    const existing = await ctx.db
      .query("user_devices")
      .withIndex("by_device_id", (q) => q.eq("deviceId", args.deviceId))
      .unique();

    const authUserId = await resolveAuthenticatedUserId(ctx);
    const effectiveUserId = authUserId ?? args.userId;
    const now = Date.now();

    if (existing) {
      const nextSyncVersion = (existing.syncVersion ?? 1) + 1;
      await ctx.db.patch(existing._id, {
        userId: effectiveUserId ?? existing.userId,
        userAgent: args.userAgent,
        lastSyncAt: now,
        storageVersion: args.storageVersion,
        syncVersion: nextSyncVersion,
        cachedStoryIds:
          args.cachedStoryIds !== undefined
            ? normalizeStoryIds(args.cachedStoryIds)
            : (existing.cachedStoryIds ?? []),
        cachedCourseShorts:
          args.cachedCourseShorts !== undefined
            ? normalizeCourseShorts(args.cachedCourseShorts)
            : (existing.cachedCourseShorts ?? []),
        cachedTotalBytes:
          args.cachedTotalBytes !== undefined
            ? Math.max(0, Math.trunc(args.cachedTotalBytes))
            : (existing.cachedTotalBytes ?? 0),
      });
      return existing._id;
    }

    const id = await ctx.db.insert("user_devices", {
      deviceId: args.deviceId,
      userId: effectiveUserId,
      userAgent: args.userAgent,
      lastSyncAt: now,
      createdAt: now,
      storageVersion: args.storageVersion,
      syncVersion: 1,
      cachedStoryIds:
        args.cachedStoryIds !== undefined
          ? normalizeStoryIds(args.cachedStoryIds)
          : [],
      cachedCourseShorts:
        args.cachedCourseShorts !== undefined
          ? normalizeCourseShorts(args.cachedCourseShorts)
          : [],
      cachedTotalBytes:
        args.cachedTotalBytes !== undefined
          ? Math.max(0, Math.trunc(args.cachedTotalBytes))
          : 0,
    });
    return id;
  },
});

/**
 * Updates `lastSyncAt` and increments `syncVersion` on an existing
 * `user_devices` record after a successful offline pending-queue flush.
 * When `expectedSyncVersion` is provided and differs from the stored version,
 * returns `{ syncVersion: currentVersion, conflict: true }` without throwing
 * an uncaught server error so the client can adopt the authoritative version
 * and reconcile via retry or merge.
 */
export const recordSyncCheckpoint = mutation({
  args: {
    deviceId: v.string(),
    expectedSyncVersion: v.optional(v.number()),
  },
  returns: v.object({
    syncVersion: v.number(),
    conflict: v.boolean(),
  }),
  handler: async (ctx, args) => {
    assertValidDeviceId(args.deviceId);
    if (args.expectedSyncVersion !== undefined) {
      assertValidExpectedSyncVersion(args.expectedSyncVersion);
    }

    const existing = await ctx.db
      .query("user_devices")
      .withIndex("by_device_id", (q) => q.eq("deviceId", args.deviceId))
      .unique();

    if (!existing) {
      throw new Error(`Device not found: ${args.deviceId}`);
    }

    const currentVersion = existing.syncVersion ?? 1;
    if (
      args.expectedSyncVersion !== undefined &&
      args.expectedSyncVersion !== currentVersion
    ) {
      return {
        syncVersion: currentVersion,
        conflict: true,
      };
    }

    const nextVersion = currentVersion + 1;
    await ctx.db.patch(existing._id, {
      lastSyncAt: Date.now(),
      syncVersion: nextVersion,
    });
    return {
      syncVersion: nextVersion,
      conflict: false,
    };
  },
});

const syncedDeviceContentResultValidator = v.object({
  deviceId: v.string(),
  syncVersion: v.number(),
  conflictResolved: v.boolean(),
  cachedStoryIds: v.array(v.number()),
  cachedCourseShorts: v.array(v.string()),
  cachedTotalBytes: v.number(),
});

/**
 * Synchronizes a device's downloaded offline content inventory (`cachedStoryIds`,
 * `cachedCourseShorts`, `cachedTotalBytes`) and increments `syncVersion`.
 * If `expectedSyncVersion` does not match the stored `syncVersion`, flags
 * `conflictResolved: true` (merging inventories when `mode === "merge"` or
 * applying the authoritative local device inventory when `mode === "replace"`).
 */
export const syncDeviceOfflineContent = mutation({
  args: {
    deviceId: v.string(),
    userAgent: v.optional(v.string()),
    storageVersion: v.optional(v.number()),
    cachedStoryIds: v.array(v.number()),
    cachedCourseShorts: v.array(v.string()),
    cachedTotalBytes: v.number(),
    expectedSyncVersion: v.optional(v.number()),
    mode: v.optional(v.union(v.literal("replace"), v.literal("merge"))),
  },
  returns: syncedDeviceContentResultValidator,
  handler: async (ctx, args) => {
    assertValidDeviceId(args.deviceId);
    assertValidCachedTotalBytes(args.cachedTotalBytes);
    if (args.storageVersion !== undefined) {
      assertValidStorageVersion(args.storageVersion);
    }
    if (args.expectedSyncVersion !== undefined) {
      assertValidExpectedSyncVersion(args.expectedSyncVersion);
    }

    const existing = await ctx.db
      .query("user_devices")
      .withIndex("by_device_id", (q) => q.eq("deviceId", args.deviceId))
      .unique();

    const authUserId = await resolveAuthenticatedUserId(ctx);
    const now = Date.now();
    const normalizedStories = normalizeStoryIds(args.cachedStoryIds);
    const normalizedCourses = normalizeCourseShorts(args.cachedCourseShorts);
    const normalizedBytes = Math.max(0, Math.trunc(args.cachedTotalBytes));

    if (!existing) {
      const conflictResolved =
        args.expectedSyncVersion !== undefined &&
        args.expectedSyncVersion !== 0;
      await ctx.db.insert("user_devices", {
        deviceId: args.deviceId,
        userId: authUserId,
        userAgent: args.userAgent ?? "unknown",
        lastSyncAt: now,
        createdAt: now,
        storageVersion: args.storageVersion ?? 1,
        syncVersion: 1,
        cachedStoryIds: normalizedStories,
        cachedCourseShorts: normalizedCourses,
        cachedTotalBytes: normalizedBytes,
      });
      return {
        deviceId: args.deviceId,
        syncVersion: 1,
        conflictResolved,
        cachedStoryIds: normalizedStories,
        cachedCourseShorts: normalizedCourses,
        cachedTotalBytes: normalizedBytes,
      };
    }

    const currentVersion = existing.syncVersion ?? 1;
    const hasVersionConflict =
      args.expectedSyncVersion !== undefined &&
      args.expectedSyncVersion !== currentVersion;

    const shouldMerge =
      args.mode === "merge" || (hasVersionConflict && args.mode !== "replace");

    const finalStories = shouldMerge
      ? normalizeStoryIds([
          ...(existing.cachedStoryIds ?? []),
          ...normalizedStories,
        ])
      : normalizedStories;
    const finalCourses = shouldMerge
      ? normalizeCourseShorts([
          ...(existing.cachedCourseShorts ?? []),
          ...normalizedCourses,
        ])
      : normalizedCourses;
    const finalBytes = shouldMerge
      ? Math.max(existing.cachedTotalBytes ?? 0, normalizedBytes)
      : normalizedBytes;
    const nextVersion = currentVersion + 1;

    await ctx.db.patch(existing._id, {
      userId: authUserId ?? existing.userId,
      ...(args.userAgent !== undefined ? { userAgent: args.userAgent } : {}),
      ...(args.storageVersion !== undefined
        ? { storageVersion: args.storageVersion }
        : {}),
      lastSyncAt: now,
      syncVersion: nextVersion,
      cachedStoryIds: finalStories,
      cachedCourseShorts: finalCourses,
      cachedTotalBytes: finalBytes,
    });

    return {
      deviceId: args.deviceId,
      syncVersion: nextVersion,
      conflictResolved: hasVersionConflict,
      cachedStoryIds: finalStories,
      cachedCourseShorts: finalCourses,
      cachedTotalBytes: finalBytes,
    };
  },
});

const userDeviceSummaryValidator = v.object({
  deviceId: v.string(),
  userAgent: v.string(),
  lastSyncAt: v.number(),
  createdAt: v.number(),
  storageVersion: v.number(),
  syncVersion: v.number(),
  cachedStoryIds: v.array(v.number()),
  cachedCourseShorts: v.array(v.string()),
  cachedTotalBytes: v.number(),
  isCurrentDevice: v.boolean(),
});

function formatDeviceSummary(
  row: Doc<"user_devices">,
  currentDeviceId?: string,
) {
  return {
    deviceId: row.deviceId,
    userAgent: row.userAgent,
    lastSyncAt: row.lastSyncAt,
    createdAt: row.createdAt,
    storageVersion: row.storageVersion,
    syncVersion: row.syncVersion ?? 1,
    cachedStoryIds: row.cachedStoryIds ?? [],
    cachedCourseShorts: row.cachedCourseShorts ?? [],
    cachedTotalBytes: row.cachedTotalBytes ?? 0,
    isCurrentDevice: row.deviceId === currentDeviceId,
  };
}

/**
 * Lists registered offline devices and their cached content inventory.
 * - For authenticated learners: queries `user_devices` via the `by_user_id`
 *   index (derived strictly from `ctx.auth.getUserIdentity()`).
 * - For anonymous learners: returns only the unlinked record matching
 *   `currentDeviceId` so anonymous sessions can inspect their own sync state
 *   without exposing any other user's devices.
 */
export const getUserDevices = query({
  args: {
    currentDeviceId: v.optional(v.string()),
  },
  returns: v.array(userDeviceSummaryValidator),
  handler: async (ctx, args) => {
    const authUserId = await resolveAuthenticatedUserId(ctx);
    const devicesById = new Map<string, Doc<"user_devices">>();

    if (authUserId) {
      const userRows = await ctx.db
        .query("user_devices")
        .withIndex("by_user_id", (q) => q.eq("userId", authUserId))
        .order("desc")
        .take(MAX_USER_DEVICES_RETURNED);

      for (const row of userRows) {
        devicesById.set(row.deviceId, row);
      }
    }

    if (args.currentDeviceId && !devicesById.has(args.currentDeviceId)) {
      const currentRow = await ctx.db
        .query("user_devices")
        .withIndex("by_device_id", (q) =>
          q.eq("deviceId", args.currentDeviceId!),
        )
        .unique();

      if (
        currentRow &&
        (currentRow.userId === undefined ||
          (authUserId !== undefined && currentRow.userId === authUserId))
      ) {
        devicesById.set(currentRow.deviceId, currentRow);
      }
    }

    return Array.from(devicesById.values())
      .sort((a, b) => b.lastSyncAt - a.lastSyncAt)
      .slice(0, MAX_USER_DEVICES_RETURNED)
      .map((row) => formatDeviceSummary(row, args.currentDeviceId));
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

const DEMO_AVATAR_BEA =
  "https://stories-cdn.duolingo.com/image/f118359885a5dc9babe4808c746e1c15ea9cd6f4.svg";
const DEMO_AVATAR_EDDY = "/demo-avatars/daniel.svg";
const DEMO_ILLUSTRATION =
  "https://stories-cdn.duolingo.com/image/e1d2c08f443668d8f99ef3d26f1d04b70d187ab3.svg";

/**
 * Private CLI seed mutation (`pnpm exec convex run offlineSync:seedOfflineDemoStories`)
 * that enriches the dev `test-es-test-en` course (`99999` and `100000`) with
 * live Vercel Blob voice MP3s and interactive MULTIPLE_CHOICE challenges so
 * live offline defense demos have multi-step progress bars, real voice playback,
 * and visible per-story cache size changes on `/downloads`.
 */
export const seedOfflineDemoStories = internalMutation({
  args: {},
  returns: v.object({
    courseShort: v.string(),
    seededStoryIds: v.array(v.number()),
  }),
  handler: async (ctx) => {
    const course = await ctx.db
      .query("courses")
      .withIndex("by_short", (q) => q.eq("short", "test-es-test-en"))
      .unique();
    if (!course) {
      throw new Error("Dev course test-es-test-en not found");
    }

    const now = Date.now();

    const demoStories: Array<{
      legacyId: number;
      duoId: string;
      name: string;
      setIndex: number;
      json: Record<string, unknown>;
    }> = [
      {
        legacyId: 99999,
        duoId: "test-es-buenos-dias-99999",
        name: "Test Story",
        setIndex: 1,
        json: {
          illustrations: {
            active: DEMO_ILLUSTRATION,
            gilded: DEMO_ILLUSTRATION,
            locked: DEMO_ILLUSTRATION,
          },
          elements: [
            {
              type: "HEADER",
              title: "Test Story",
              lang: "test-es",
              illustrationUrl: DEMO_ILLUSTRATION,
              learningLanguageTitleContent: {
                text: "¡Buenos días! (Test Story)",
                hints: ["Good morning!", "Test Story"],
                hintMap: [
                  { hintIndex: 0, rangeFrom: 0, rangeTo: 12 },
                  { hintIndex: 1, rangeFrom: 14, rangeTo: 25 },
                ],
                audio: {
                  url: "/demo-audio/99999/0-header.mp3",
                  keypoints: [
                    { rangeEnd: 7, audioStart: 30 },
                    { rangeEnd: 13, audioStart: 815 },
                    { rangeEnd: 19, audioStart: 1726 },
                    { rangeEnd: 26, audioStart: 2162 },
                  ],
                },
              },
              audio: {
                url: "/demo-audio/99999/0-header.mp3",
                keypoints: [
                  { rangeEnd: 7, audioStart: 30 },
                  { rangeEnd: 13, audioStart: 815 },
                  { rangeEnd: 19, audioStart: 1726 },
                  { rangeEnd: 26, audioStart: 2162 },
                ],
              },
              trackingProperties: { line_index: 0 },
            },
            {
              type: "LINE",
              lang: "test-es",
              line: {
                type: "CHARACTER",
                characterId: 1,
                characterName: "Speaker1",
                avatarUrl: DEMO_AVATAR_BEA,
                content: {
                  text: "¡Hola! ¿Dónde están mis llaves?",
                  hints: ["Hello", "Where are", "my keys"],
                  hintMap: [
                    { hintIndex: 0, rangeFrom: 0, rangeTo: 5 },
                    { hintIndex: 1, rangeFrom: 7, rangeTo: 18 },
                    { hintIndex: 2, rangeFrom: 20, rangeTo: 29 },
                  ],
                  audio: {
                    url: "/demo-audio/99999/1-line1.mp3",
                    keypoints: [
                      { rangeEnd: 6, audioStart: 30 },
                      { rangeEnd: 13, audioStart: 807 },
                      { rangeEnd: 19, audioStart: 1298 },
                      { rangeEnd: 23, audioStart: 1789 },
                      { rangeEnd: 31, audioStart: 2049 },
                    ],
                  },
                },
              },
              trackingProperties: { line_index: 1 },
            },
            {
              type: "LINE",
              lang: "test-es",
              line: {
                type: "CHARACTER",
                characterId: 2,
                characterName: "Speaker2",
                avatarUrl: DEMO_AVATAR_EDDY,
                content: {
                  text: "Tus llaves están aquí en la mesa.",
                  hints: ["Your keys", "are here", "on the table"],
                  hintMap: [
                    { hintIndex: 0, rangeFrom: 0, rangeTo: 9 },
                    { hintIndex: 1, rangeFrom: 11, rangeTo: 20 },
                    { hintIndex: 2, rangeFrom: 22, rangeTo: 32 },
                  ],
                  audio: {
                    url: "/demo-audio/99999/2-line2.mp3",
                    keypoints: [
                      { rangeEnd: 3, audioStart: 30 },
                      { rangeEnd: 10, audioStart: 276 },
                      { rangeEnd: 16, audioStart: 767 },
                      { rangeEnd: 21, audioStart: 1231 },
                      { rangeEnd: 24, audioStart: 1669 },
                      { rangeEnd: 27, audioStart: 1888 },
                      { rangeEnd: 33, audioStart: 2106 },
                    ],
                  },
                },
              },
              trackingProperties: { line_index: 2 },
            },
            {
              type: "MULTIPLE_CHOICE",
              lang: "test-en",
              question: {
                text: "Where were the keys?",
                hintMap: [],
              },
              answers: [
                "On the table.",
                "Inside the car.",
                "At the supermarket.",
              ],
              correctAnswerIndex: 0,
              trackingProperties: {
                line_index: 3,
                challenge_type: "multiple-choice",
              },
            },
            {
              type: "LINE",
              lang: "test-es",
              line: {
                type: "CHARACTER",
                characterId: 1,
                characterName: "Speaker1",
                avatarUrl: DEMO_AVATAR_BEA,
                content: {
                  text: "¡Muchas gracias! Vamos al trabajo.",
                  hints: ["Thank you very much", "Let's go to work"],
                  hintMap: [
                    { hintIndex: 0, rangeFrom: 0, rangeTo: 15 },
                    { hintIndex: 1, rangeFrom: 17, rangeTo: 33 },
                  ],
                  audio: {
                    url: "/demo-audio/99999/4-line4.mp3",
                    keypoints: [
                      { rangeEnd: 7, audioStart: 30 },
                      { rangeEnd: 16, audioStart: 598 },
                      { rangeEnd: 22, audioStart: 1541 },
                      { rangeEnd: 25, audioStart: 2077 },
                      { rangeEnd: 34, audioStart: 2330 },
                    ],
                  },
                },
              },
              trackingProperties: { line_index: 4 },
            },
          ],
        },
      },
      {
        legacyId: 100000,
        duoId: "test-es-cafe-100000",
        name: "Morning Coffee",
        setIndex: 2,
        json: {
          illustrations: {
            active: DEMO_ILLUSTRATION,
            gilded: DEMO_ILLUSTRATION,
            locked: DEMO_ILLUSTRATION,
          },
          elements: [
            {
              type: "HEADER",
              title: "Morning Coffee",
              lang: "test-es",
              illustrationUrl: DEMO_ILLUSTRATION,
              learningLanguageTitleContent: {
                text: "Un café por la mañana",
                hints: ["A coffee", "in the morning"],
                hintMap: [
                  { hintIndex: 0, rangeFrom: 0, rangeTo: 6 },
                  { hintIndex: 1, rangeFrom: 8, rangeTo: 20 },
                ],
                audio: {
                  url: "/demo-audio/100000/0-header.mp3",
                  keypoints: [
                    { rangeEnd: 2, audioStart: 30 },
                    { rangeEnd: 7, audioStart: 280 },
                    { rangeEnd: 11, audioStart: 781 },
                    { rangeEnd: 14, audioStart: 1062 },
                    { rangeEnd: 21, audioStart: 1313 },
                  ],
                },
              },
              audio: {
                url: "/demo-audio/100000/0-header.mp3",
                keypoints: [
                  { rangeEnd: 2, audioStart: 30 },
                  { rangeEnd: 7, audioStart: 280 },
                  { rangeEnd: 11, audioStart: 781 },
                  { rangeEnd: 14, audioStart: 1062 },
                  { rangeEnd: 21, audioStart: 1313 },
                ],
              },
              trackingProperties: { line_index: 0 },
            },
            {
              type: "LINE",
              lang: "test-es",
              line: {
                type: "CHARACTER",
                characterId: 1,
                characterName: "Bea",
                avatarUrl: DEMO_AVATAR_BEA,
                content: {
                  text: "¿Quieres una taza de café caliente?",
                  hints: ["Do you want", "a cup of hot coffee"],
                  hintMap: [
                    { hintIndex: 0, rangeFrom: 0, rangeTo: 7 },
                    { hintIndex: 1, rangeFrom: 9, rangeTo: 34 },
                  ],
                  audio: {
                    url: "/demo-audio/100000/1-line1.mp3",
                    keypoints: [
                      { rangeEnd: 8, audioStart: 30 },
                      { rangeEnd: 12, audioStart: 557 },
                      { rangeEnd: 17, audioStart: 974 },
                      { rangeEnd: 20, audioStart: 1419 },
                      { rangeEnd: 25, audioStart: 1641 },
                      { rangeEnd: 35, audioStart: 2086 },
                    ],
                  },
                },
              },
              trackingProperties: { line_index: 1 },
            },
            {
              type: "LINE",
              lang: "test-es",
              line: {
                type: "CHARACTER",
                characterId: 2,
                characterName: "Daniel",
                avatarUrl: DEMO_AVATAR_EDDY,
                content: {
                  text: "Sí, por favor, con un poco de azúcar.",
                  hints: ["Yes, please", "with a little sugar"],
                  hintMap: [
                    { hintIndex: 0, rangeFrom: 0, rangeTo: 13 },
                    { hintIndex: 1, rangeFrom: 15, rangeTo: 36 },
                  ],
                  audio: {
                    url: "/demo-audio/100000/2-line2.mp3",
                    keypoints: [
                      { rangeEnd: 3, audioStart: 30 },
                      { rangeEnd: 7, audioStart: 496 },
                      { rangeEnd: 14, audioStart: 782 },
                      { rangeEnd: 18, audioStart: 1534 },
                      { rangeEnd: 21, audioStart: 1819 },
                      { rangeEnd: 26, audioStart: 2074 },
                      { rangeEnd: 29, audioStart: 2583 },
                      { rangeEnd: 37, audioStart: 2837 },
                    ],
                  },
                },
              },
              trackingProperties: { line_index: 2 },
            },
            {
              type: "LINE",
              lang: "test-es",
              line: {
                type: "CHARACTER",
                characterId: 2,
                characterName: "Daniel",
                avatarUrl: DEMO_AVATAR_EDDY,
                content: {
                  text: "¡Ay, no! ¡Esto no es azúcar, es sal!",
                  hints: ["Oh no!", "This is not sugar, it is salt!"],
                  hintMap: [
                    { hintIndex: 0, rangeFrom: 0, rangeTo: 7 },
                    { hintIndex: 1, rangeFrom: 9, rangeTo: 35 },
                  ],
                  audio: {
                    url: "/demo-audio/100000/3-line3.mp3",
                    keypoints: [
                      { rangeEnd: 4, audioStart: 30 },
                      { rangeEnd: 8, audioStart: 533 },
                      { rangeEnd: 14, audioStart: 1180 },
                      { rangeEnd: 17, audioStart: 1729 },
                      { rangeEnd: 20, audioStart: 2003 },
                      { rangeEnd: 28, audioStart: 2278 },
                      { rangeEnd: 31, audioStart: 3330 },
                      { rangeEnd: 36, audioStart: 3604 },
                    ],
                  },
                },
              },
              trackingProperties: { line_index: 3 },
            },
            {
              type: "MULTIPLE_CHOICE",
              lang: "test-en",
              question: {
                text: "What did Daniel accidentally put in his coffee?",
                hintMap: [],
              },
              answers: ["Salt instead of sugar.", "Milk and honey.", "Ice."],
              correctAnswerIndex: 0,
              trackingProperties: {
                line_index: 4,
                challenge_type: "multiple-choice",
              },
            },
            {
              type: "LINE",
              lang: "test-es",
              line: {
                type: "CHARACTER",
                characterId: 1,
                characterName: "Bea",
                avatarUrl: DEMO_AVATAR_BEA,
                content: {
                  text: "¡Lo siento! Prepararé otro café ahora mismo.",
                  hints: ["I'm sorry!", "I will make another coffee right now"],
                  hintMap: [
                    { hintIndex: 0, rangeFrom: 0, rangeTo: 10 },
                    { hintIndex: 1, rangeFrom: 12, rangeTo: 43 },
                  ],
                  audio: {
                    url: "/demo-audio/100000/5-line5.mp3",
                    keypoints: [
                      { rangeEnd: 3, audioStart: 30 },
                      { rangeEnd: 11, audioStart: 252 },
                      { rangeEnd: 21, audioStart: 1051 },
                      { rangeEnd: 26, audioStart: 1965 },
                      { rangeEnd: 31, audioStart: 2408 },
                      { rangeEnd: 37, audioStart: 2852 },
                      { rangeEnd: 44, audioStart: 3489 },
                    ],
                  },
                },
              },
              trackingProperties: { line_index: 5 },
            },
          ],
        },
      },
    ];

    const existingImage = await ctx.db.query("images").first();
    const seededStoryIds: Array<number> = [];

    for (const demo of demoStories) {
      let storyDoc = await ctx.db
        .query("stories")
        .withIndex("by_legacy_id", (q) => q.eq("legacyId", demo.legacyId))
        .unique();

      if (storyDoc) {
        await ctx.db.patch(storyDoc._id, {
          name: demo.name,
          set_id: 1,
          set_index: demo.setIndex,
          public: true,
          deleted: false,
          status: "finished",
          change_date: now,
          ...(storyDoc.imageId === undefined && existingImage
            ? { imageId: existingImage._id }
            : {}),
        });
      } else {
        const insertedId = await ctx.db.insert("stories", {
          legacyId: demo.legacyId,
          duo_id: demo.duoId,
          name: demo.name,
          set_id: 1,
          set_index: demo.setIndex,
          date: now,
          change_date: now,
          date_published: now,
          public: true,
          imageId: existingImage?._id,
          courseId: course._id,
          status: "finished",
          deleted: false,
          todo_count: 0,
        });
        storyDoc = await ctx.db.get(insertedId);
      }

      if (!storyDoc) continue;

      const existingContent = await ctx.db
        .query("story_content")
        .withIndex("by_story", (q) => q.eq("storyId", storyDoc._id))
        .unique();

      const textSummary = `[DATA]\nfromLanguageName=${demo.name}\nset=1|${demo.setIndex}\n`;
      if (existingContent) {
        await ctx.db.patch(existingContent._id, {
          text: textSummary,
          json: demo.json,
          lastUpdated: now,
        });
      } else {
        await ctx.db.insert("story_content", {
          storyId: storyDoc._id,
          text: textSummary,
          json: demo.json,
          lastUpdated: now,
        });
      }

      await upsertPublicStoryContent(ctx, storyDoc._id, demo.json, now);
      seededStoryIds.push(demo.legacyId);
    }

    const publicCourseStories = await ctx.db
      .query("stories")
      .withIndex("by_course_public_deleted_set", (q) =>
        q.eq("courseId", course._id).eq("public", true).eq("deleted", false),
      )
      .take(500);

    await ctx.db.patch(course._id, {
      count: publicCourseStories.length,
    });

    return {
      courseShort: "test-es-test-en",
      seededStoryIds,
    };
  },
});
