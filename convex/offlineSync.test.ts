/// <reference types="vite/client" />
import { describe, expect, test } from "vitest";
import { createConvexTest } from "../test/convexTestHarness";
import { api, internal } from "./_generated/api";

describe("offlineSync: registerDevice", () => {
  test("creates a new device record with syncVersion 1 and tracked offline content", async () => {
    const t = createConvexTest();

    const deviceId = await t.mutation(api.offlineSync.registerDevice, {
      deviceId: "device-1",
      userId: "user-abc",
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      storageVersion: 1,
      cachedStoryIds: [102, 101, 101],
      cachedCourseShorts: ["es-en"],
      cachedTotalBytes: 24_576,
    });

    expect(deviceId).toBeTruthy();

    const device = await t.run(async (ctx) => {
      return await ctx.db
        .query("user_devices")
        .withIndex("by_device_id", (q) => q.eq("deviceId", "device-1"))
        .unique();
    });

    expect(device).toBeTruthy();
    expect(device!.deviceId).toBe("device-1");
    expect(device!.userId).toBe("user-abc");
    expect(device!.storageVersion).toBe(1);
    expect(device!.syncVersion).toBe(1);
    expect(device!.cachedStoryIds).toEqual([101, 102]);
    expect(device!.cachedCourseShorts).toEqual(["es-en"]);
    expect(device!.cachedTotalBytes).toBe(24_576);
    expect(device!.createdAt).toBeGreaterThan(0);
    expect(device!.lastSyncAt).toBeGreaterThan(0);
  });

  test("upserts an existing device record and increments syncVersion", async () => {
    const t = createConvexTest();

    await t.mutation(api.offlineSync.registerDevice, {
      deviceId: "device-1",
      userId: "user-abc",
      userAgent: "initial-agent",
      storageVersion: 1,
      cachedStoryIds: [101],
    });

    await t.mutation(api.offlineSync.registerDevice, {
      deviceId: "device-1",
      userId: "user-xyz",
      userAgent: "updated-agent",
      storageVersion: 2,
    });

    const device = await t.run(async (ctx) => {
      return await ctx.db
        .query("user_devices")
        .withIndex("by_device_id", (q) => q.eq("deviceId", "device-1"))
        .unique();
    });

    expect(device).toBeTruthy();
    expect(device!.userId).toBe("user-xyz");
    expect(device!.userAgent).toBe("updated-agent");
    expect(device!.storageVersion).toBe(2);
    expect(device!.syncVersion).toBe(2);
    expect(device!.cachedStoryIds).toEqual([101]);
  });

  test("creates device without userId for anonymous users", async () => {
    const t = createConvexTest();

    await t.mutation(api.offlineSync.registerDevice, {
      deviceId: "device-anon",
      userId: undefined,
      userAgent: "agent",
      storageVersion: 1,
    });

    const device = await t.run(async (ctx) => {
      return await ctx.db
        .query("user_devices")
        .withIndex("by_device_id", (q) => q.eq("deviceId", "device-anon"))
        .unique();
    });

    expect(device).toBeTruthy();
    expect(device!.userId).toBeUndefined();
    expect(device!.syncVersion).toBe(1);
  });
});

describe("offlineSync: recordSyncCheckpoint & version conflict control", () => {
  test("updates lastSyncAt and increments syncVersion monotonically", async () => {
    const t = createConvexTest();

    await t.mutation(api.offlineSync.registerDevice, {
      deviceId: "device-1",
      userId: "user-abc",
      userAgent: "agent",
      storageVersion: 1,
    });

    const before = await t.run(async (ctx) => {
      const device = await ctx.db
        .query("user_devices")
        .withIndex("by_device_id", (q) => q.eq("deviceId", "device-1"))
        .unique();
      return device!.lastSyncAt;
    });

    await new Promise((r) => setTimeout(r, 10));
    const cp1 = await t.mutation(api.offlineSync.recordSyncCheckpoint, {
      deviceId: "device-1",
      expectedSyncVersion: 1,
    });
    expect(cp1.syncVersion).toBe(2);

    const cp2 = await t.mutation(api.offlineSync.recordSyncCheckpoint, {
      deviceId: "device-1",
      expectedSyncVersion: 2,
    });
    expect(cp2.syncVersion).toBe(3);

    const after = await t.run(async (ctx) => {
      const device = await ctx.db
        .query("user_devices")
        .withIndex("by_device_id", (q) => q.eq("deviceId", "device-1"))
        .unique();
      return device!;
    });

    expect(after.lastSyncAt).toBeGreaterThan(before);
    expect(after.syncVersion).toBe(3);
  });

  test("returns conflict flag and authoritative syncVersion on stale expectedSyncVersion without throwing", async () => {
    const t = createConvexTest();

    await t.mutation(api.offlineSync.registerDevice, {
      deviceId: "device-1",
      userAgent: "agent",
      storageVersion: 1,
    });
    const advanced = await t.mutation(api.offlineSync.recordSyncCheckpoint, {
      deviceId: "device-1",
      expectedSyncVersion: 1,
    });
    expect(advanced).toEqual({ syncVersion: 2, conflict: false });

    const conflicted = await t.mutation(api.offlineSync.recordSyncCheckpoint, {
      deviceId: "device-1",
      expectedSyncVersion: 1,
    });
    expect(conflicted).toEqual({ syncVersion: 2, conflict: true });

    // Retry with authoritative version succeeds cleanly
    const retried = await t.mutation(api.offlineSync.recordSyncCheckpoint, {
      deviceId: "device-1",
      expectedSyncVersion: conflicted.syncVersion,
    });
    expect(retried).toEqual({ syncVersion: 3, conflict: false });
  });

  test("rejects invalid deviceId, storageVersion, cachedTotalBytes, and expectedSyncVersion", async () => {
    const t = createConvexTest();

    await expect(
      t.mutation(api.offlineSync.registerDevice, {
        deviceId: "   ",
        userAgent: "agent",
        storageVersion: 1,
      }),
    ).rejects.toThrow(/Invalid deviceId/i);

    await expect(
      t.mutation(api.offlineSync.registerDevice, {
        deviceId: "device-valid",
        userAgent: "agent",
        storageVersion: 0,
      }),
    ).rejects.toThrow(/Invalid storageVersion/i);

    await t.mutation(api.offlineSync.registerDevice, {
      deviceId: "device-valid",
      userAgent: "agent",
      storageVersion: 1,
    });

    await expect(
      t.mutation(api.offlineSync.recordSyncCheckpoint, {
        deviceId: "device-valid",
        expectedSyncVersion: -1,
      }),
    ).rejects.toThrow(/Invalid expectedSyncVersion/i);

    await expect(
      t.mutation(api.offlineSync.syncDeviceOfflineContent, {
        deviceId: "device-valid",
        cachedStoryIds: [99999],
        cachedCourseShorts: ["test-es-test-en"],
        cachedTotalBytes: -50,
      }),
    ).rejects.toThrow(/Invalid cachedTotalBytes/i);
  });

  test("throws for non-existent device", async () => {
    const t = createConvexTest();

    await expect(
      t.mutation(api.offlineSync.recordSyncCheckpoint, {
        deviceId: "non-existent",
      }),
    ).rejects.toThrow("Device not found");
  });
});

describe("offlineSync: syncDeviceOfflineContent & getUserDevices (by_user_id)", () => {
  test("tracks downloaded stories/courses, increments syncVersion, and resolves version conflicts", async () => {
    const t = createConvexTest();
    const asLearner = t.withIdentity({ subject: "learner-42" });

    const first = await asLearner.mutation(
      api.offlineSync.syncDeviceOfflineContent,
      {
        deviceId: "laptop-1",
        userAgent: "Chrome Desktop",
        storageVersion: 1,
        cachedStoryIds: [99999],
        cachedCourseShorts: ["test-es-test-en"],
        cachedTotalBytes: 30_000,
      },
    );
    expect(first.syncVersion).toBe(1);
    expect(first.conflictResolved).toBe(false);
    expect(first.cachedStoryIds).toEqual([99999]);

    // Matching expectedSyncVersion replaces inventory cleanly (e.g. second story downloaded)
    const second = await asLearner.mutation(
      api.offlineSync.syncDeviceOfflineContent,
      {
        deviceId: "laptop-1",
        cachedStoryIds: [99999, 100000],
        cachedCourseShorts: ["test-es-test-en"],
        cachedTotalBytes: 68_000,
        expectedSyncVersion: 1,
        mode: "replace",
      },
    );
    expect(second.syncVersion).toBe(2);
    expect(second.conflictResolved).toBe(false);
    expect(second.cachedStoryIds).toEqual([99999, 100000]);

    // Stale expectedSyncVersion flags conflictResolved: true and increments syncVersion
    const conflicted = await asLearner.mutation(
      api.offlineSync.syncDeviceOfflineContent,
      {
        deviceId: "laptop-1",
        cachedStoryIds: [100001],
        cachedCourseShorts: ["fr-en"],
        cachedTotalBytes: 25_000,
        expectedSyncVersion: 1, // stale (actual is 2)
      },
    );
    expect(conflicted.syncVersion).toBe(3);
    expect(conflicted.conflictResolved).toBe(true);
    expect(conflicted.cachedStoryIds).toEqual([99999, 100000, 100001]);
    expect(conflicted.cachedCourseShorts).toEqual(["fr-en", "test-es-test-en"]);
  });

  test("getUserDevices queries by_user_id for authenticated user and isolates other users", async () => {
    const t = createConvexTest();
    const asAlice = t.withIdentity({ subject: "user-alice" });
    const asBob = t.withIdentity({ subject: "user-bob" });

    await asAlice.mutation(api.offlineSync.syncDeviceOfflineContent, {
      deviceId: "alice-laptop",
      userAgent: "Chrome Windows",
      cachedStoryIds: [99999, 100000],
      cachedCourseShorts: ["test-es-test-en"],
      cachedTotalBytes: 64_000,
    });
    await asAlice.mutation(api.offlineSync.syncDeviceOfflineContent, {
      deviceId: "alice-phone",
      userAgent: "Mobile Safari",
      cachedStoryIds: [99999],
      cachedCourseShorts: ["test-es-test-en"],
      cachedTotalBytes: 32_000,
    });
    await asBob.mutation(api.offlineSync.syncDeviceOfflineContent, {
      deviceId: "bob-tablet",
      userAgent: "Firefox Android",
      cachedStoryIds: [555],
      cachedCourseShorts: ["de-en"],
      cachedTotalBytes: 12_000,
    });

    const aliceDevices = await asAlice.query(api.offlineSync.getUserDevices, {
      currentDeviceId: "alice-phone",
    });

    expect(aliceDevices).toHaveLength(2);
    expect(aliceDevices.map((d) => d.deviceId).sort()).toEqual([
      "alice-laptop",
      "alice-phone",
    ]);
    const current = aliceDevices.find((d) => d.deviceId === "alice-phone");
    expect(current?.isCurrentDevice).toBe(true);
    expect(current?.cachedStoryIds).toEqual([99999]);

    // Anonymous caller only sees their own unlinked device, never Alice's
    const anonAttempt = await t.query(api.offlineSync.getUserDevices, {
      currentDeviceId: "alice-laptop",
    });
    expect(anonAttempt).toHaveLength(0);
  });
});

describe("storyDone: stateVersion increment and conflict detection", () => {
  test("increments story_done_state.version and detects stale expectedVersion across devices", async () => {
    const t = createConvexTest();
    await t.run(async (ctx) => {
      const es = await ctx.db.insert("languages", {
        legacyId: 1,
        name: "Spanish",
        short: "es",
        public: true,
        rtl: false,
      });
      const en = await ctx.db.insert("languages", {
        legacyId: 2,
        name: "English",
        short: "en",
        public: true,
        rtl: false,
      });
      const courseId = await ctx.db.insert("courses", {
        legacyId: 10,
        short: "es-en",
        learningLanguageId: es,
        fromLanguageId: en,
        public: true,
        official: false,
      });
      await ctx.db.insert("stories", {
        legacyId: 501,
        name: "Versioned Story",
        set_id: 1,
        set_index: 1,
        public: true,
        courseId,
        status: "finished",
        deleted: false,
        todo_count: 0,
      });
    });

    const asLearner = t.withIdentity({ userId: "42" });

    const first = await asLearner.mutation(api.storyDone.recordStoryDone, {
      legacyStoryId: 501,
      time: 5_000,
    });
    expect(first.stateVersion).toBe(1);
    expect(first.conflictResolved).toBe(false);

    // Second device syncs an older offline completion with stale expectedVersion: 0
    const second = await asLearner.mutation(api.storyDone.recordStoryDone, {
      legacyStoryId: 501,
      time: 3_000,
      expectedVersion: 0,
    });
    expect(second.stateVersion).toBe(2);
    expect(second.conflictResolved).toBe(true);

    const stateRow = await t.run(async (ctx) => {
      return await ctx.db.query("story_done_state").first();
    });
    expect(stateRow?.version).toBe(2);
    expect(stateRow?.lastDoneAt).toBe(5_000); // monotonic Math.max preserved
  });
});

describe("offlineSync: getDeltaSince & seedOfflineDemoStories", () => {
  async function seedTestStory(
    t: ReturnType<typeof createConvexTest>,
    storyId: number,
    opts: {
      public?: boolean;
      deleted?: boolean;
      changeDate?: number;
      courseShort?: string;
    } = {},
  ) {
    await t.run(async (ctx) => {
      const learningLanguageId = await ctx.db.insert("languages", {
        legacyId: 1,
        name: "Spanish",
        short: "test-es",
        public: true,
        rtl: false,
      });
      const fromLanguageId = await ctx.db.insert("languages", {
        legacyId: 2,
        name: "English",
        short: "test-en",
        public: true,
        rtl: false,
      });
      const courseId = await ctx.db.insert("courses", {
        legacyId: 100,
        short: opts.courseShort ?? "es-en",
        learningLanguageId,
        fromLanguageId,
        public: true,
        official: false,
      });
      await ctx.db.insert("stories", {
        legacyId: storyId,
        name: `Story ${storyId}`,
        set_id: 1,
        set_index: 1,
        public: opts.public ?? true,
        courseId,
        status: "finished",
        deleted: opts.deleted ?? false,
        todo_count: 0,
        change_date: opts.changeDate,
      });
    });
  }

  test("returns modified stories after timestamp", async () => {
    const t = createConvexTest();

    const beforeInsert = Date.now();
    await new Promise((r) => setTimeout(r, 10));
    await seedTestStory(t, 101, { changeDate: beforeInsert + 1000 });
    await seedTestStory(t, 102, { changeDate: beforeInsert + 2000 });

    const deltas = await t.query(api.offlineSync.getDeltaSince, {
      since: beforeInsert,
    });

    expect(deltas.length).toBeGreaterThanOrEqual(2);
    const storyIds = deltas.map((d) => d.storyId);
    expect(storyIds).toContain(101);
    expect(storyIds).toContain(102);
  });

  test("returns empty when no stories changed after timestamp", async () => {
    const t = createConvexTest();

    await seedTestStory(t, 101);
    const farFuture = Date.now() + 1_000_000;

    const deltas = await t.query(api.offlineSync.getDeltaSince, {
      since: farFuture,
    });

    expect(deltas.length).toBe(0);
  });

  test("marks deleted stories with isDeleted flag", async () => {
    const t = createConvexTest();

    const beforeInsert = Date.now();
    await new Promise((r) => setTimeout(r, 10));
    await seedTestStory(t, 201, {
      deleted: true,
      changeDate: beforeInsert + 1000,
    });

    const deltas = await t.query(api.offlineSync.getDeltaSince, {
      since: beforeInsert,
    });

    expect(deltas.length).toBeGreaterThanOrEqual(1);
    const deleted = deltas.find((d) => d.storyId === 201);
    expect(deleted).toBeTruthy();
    expect(deleted!.isDeleted).toBe(true);
  });

  test("marks unpublished (non-public) stories with isDeleted flag", async () => {
    const t = createConvexTest();

    const beforeInsert = Date.now();
    await new Promise((r) => setTimeout(r, 10));
    await seedTestStory(t, 202, {
      public: false,
      changeDate: beforeInsert + 1000,
    });

    const deltas = await t.query(api.offlineSync.getDeltaSince, {
      since: beforeInsert,
    });

    const unpublished = deltas.find((d) => d.storyId === 202);
    expect(unpublished).toBeTruthy();
    expect(unpublished!.isDeleted).toBe(true);
  });

  test("supports bounded storyIds lookup and flags missing story IDs as deleted", async () => {
    const t = createConvexTest();

    const beforeInsert = Date.now();
    await new Promise((r) => setTimeout(r, 10));
    await seedTestStory(t, 301, { changeDate: beforeInsert + 1000 });

    const deltas = await t.query(api.offlineSync.getDeltaSince, {
      since: beforeInsert,
      storyIds: [301, 999999],
    });

    const modified = deltas.find((d) => d.storyId === 301);
    const missing = deltas.find((d) => d.storyId === 999999);
    expect(modified).toBeTruthy();
    expect(modified!.isDeleted).toBe(false);
    expect(missing).toBeTruthy();
    expect(missing!.isDeleted).toBe(true);
  });

  test("seedOfflineDemoStories populates 99999 and 100000 with voice MP3s and interactive challenges", async () => {
    const t = createConvexTest();
    await seedTestStory(t, 99999, { courseShort: "test-es-test-en" });

    const seeded = await t.mutation(
      internal.offlineSync.seedOfflineDemoStories,
      {},
    );
    expect(seeded.courseShort).toBe("test-es-test-en");
    expect(seeded.seededStoryIds).toEqual([99999, 100000]);

    const story99999 = await t.query(api.storyRead.getStoryByLegacyId, {
      storyId: 99999,
    });
    const story100000 = await t.query(api.storyRead.getStoryByLegacyId, {
      storyId: 100000,
    });
    expect(story99999).toBeTruthy();
    expect(story100000).toBeTruthy();
    expect(
      story99999!.elements.some(
        (el: { type?: string }) => el.type === "MULTIPLE_CHOICE",
      ),
    ).toBe(true);
    expect(
      story100000!.elements.some(
        (el: { type?: string }) => el.type === "MULTIPLE_CHOICE",
      ),
    ).toBe(true);

    const header99999 = story99999!.elements[0] as {
      learningLanguageTitleContent?: {
        audio?: { url?: string; keypoints?: Array<{ rangeEnd: number }> };
      };
    };
    expect(header99999.learningLanguageTitleContent?.audio?.url).toBe(
      "/demo-audio/99999/0-header.mp3",
    );
    expect(
      header99999.learningLanguageTitleContent?.audio?.keypoints?.length,
    ).toBeGreaterThan(0);

    const header100000 = story100000!.elements[0] as {
      learningLanguageTitleContent?: {
        audio?: { url?: string; keypoints?: Array<{ rangeEnd: number }> };
      };
    };
    expect(header100000.learningLanguageTitleContent?.audio?.url).toBe(
      "/demo-audio/100000/0-header.mp3",
    );
    expect(
      header100000.learningLanguageTitleContent?.audio?.keypoints?.length,
    ).toBeGreaterThan(0);

    const danielLine = story100000!.elements.find(
      (el: { line?: { characterName?: string } }) =>
        el.line?.characterName === "Daniel",
    ) as { line?: { avatarUrl?: string } } | undefined;
    expect(danielLine?.line?.avatarUrl).toBe("/demo-avatars/daniel.svg");
  });
});
