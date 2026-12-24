/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

describe("offlineSync: registerDevice", () => {
  test("creates a new device record", async () => {
    const t = convexTest(schema, modules);

    const deviceId = await t.mutation(api.offlineSync.registerDevice, {
      deviceId: "device-1",
      userId: "user-abc",
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      storageVersion: 1,
    });

    expect(deviceId).toBeTruthy();

    const devices = await t.run(async (ctx) => {
      return await ctx.db
        .query("user_devices")
        .withIndex("by_device_id", (q) => q.eq("deviceId", "device-1"))
        .unique();
    });

    expect(devices).toBeTruthy();
    expect(devices!.deviceId).toBe("device-1");
    expect(devices!.userId).toBe("user-abc");
    expect(devices!.storageVersion).toBe(1);
    expect(devices!.createdAt).toBeGreaterThan(0);
    expect(devices!.lastSyncAt).toBeGreaterThan(0);
  });

  test("upserts an existing device record", async () => {
    const t = convexTest(schema, modules);

    await t.mutation(api.offlineSync.registerDevice, {
      deviceId: "device-1",
      userId: "user-abc",
      userAgent: "initial-agent",
      storageVersion: 1,
    });

    await t.mutation(api.offlineSync.registerDevice, {
      deviceId: "device-1",
      userId: "user-xyz",
      userAgent: "updated-agent",
      storageVersion: 2,
    });

    const devices = await t.run(async (ctx) => {
      return await ctx.db
        .query("user_devices")
        .withIndex("by_device_id", (q) => q.eq("deviceId", "device-1"))
        .unique();
    });

    expect(devices).toBeTruthy();
    expect(devices!.userId).toBe("user-xyz");
    expect(devices!.userAgent).toBe("updated-agent");
    expect(devices!.storageVersion).toBe(2);
  });

  test("creates device without userId for anonymous users", async () => {
    const t = convexTest(schema, modules);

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
  });
});

describe("offlineSync: recordSyncCheckpoint", () => {
  test("updates lastSyncAt for existing device", async () => {
    const t = convexTest(schema, modules);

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
    await t.mutation(api.offlineSync.recordSyncCheckpoint, {
      deviceId: "device-1",
    });

    const after = await t.run(async (ctx) => {
      const device = await ctx.db
        .query("user_devices")
        .withIndex("by_device_id", (q) => q.eq("deviceId", "device-1"))
        .unique();
      return device!.lastSyncAt;
    });

    expect(after).toBeGreaterThan(before);
  });

  test("throws for non-existent device", async () => {
    const t = convexTest(schema, modules);

    await expect(
      t.mutation(api.offlineSync.recordSyncCheckpoint, {
        deviceId: "non-existent",
      }),
    ).rejects.toThrow("Device not found");
  });
});

describe("offlineSync: getDeltaSince", () => {
  async function seedTestStory(
    t: ReturnType<typeof convexTest>,
    storyId: number,
    opts: {
      public?: boolean;
      deleted?: boolean;
      changeDate?: number;
    } = {},
  ) {
    await t.run(async (ctx) => {
      const learningLanguageId = await ctx.db.insert("languages", {
        legacyId: 1,
        name: "Spanish",
        short: "es",
        public: true,
        rtl: false,
      });
      const fromLanguageId = await ctx.db.insert("languages", {
        legacyId: 2,
        name: "English",
        short: "en",
        public: true,
        rtl: false,
      });
      const courseId = await ctx.db.insert("courses", {
        legacyId: 100,
        short: "es-en",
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
    const t = convexTest(schema, modules);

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
    const t = convexTest(schema, modules);

    await seedTestStory(t, 101);
    const farFuture = Date.now() + 1_000_000;

    const deltas = await t.query(api.offlineSync.getDeltaSince, {
      since: farFuture,
    });

    expect(deltas.length).toBe(0);
  });

  test("marks deleted stories with isDeleted flag", async () => {
    const t = convexTest(schema, modules);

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
    const t = convexTest(schema, modules);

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
    const t = convexTest(schema, modules);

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
});
