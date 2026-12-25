import assert from "node:assert/strict";
import test from "node:test";
import "fake-indexeddb/auto";
import { getStoryCacheDB, resetStoryCacheDB } from "./db";
import {
  getDeviceUserAgent,
  getOrCreateDeviceId,
  OFFLINE_STORAGE_VERSION,
} from "./deviceId";
import {
  readLocalDeviceSyncVersion,
  syncCheckpointWithReconciliation,
  writeLocalDeviceSyncVersion,
} from "./deviceSync";

test("OFFLINE_STORAGE_VERSION is a positive integer", () => {
  assert.equal(Number.isInteger(OFFLINE_STORAGE_VERSION), true);
  assert.ok(OFFLINE_STORAGE_VERSION >= 1);
});

test("getOrCreateDeviceId returns a non-empty string when window is undefined", () => {
  const id = getOrCreateDeviceId();
  assert.equal(typeof id, "string");
  assert.ok(id.length > 0);
});

test("getOrCreateDeviceId persists ID in localStorage", () => {
  const store = new Map<string, string>();
  const prevWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
      },
    },
  });

  try {
    const first = getOrCreateDeviceId();
    const second = getOrCreateDeviceId();
    assert.equal(first, second);
    assert.ok(store.size === 1);
  } finally {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: prevWindow,
    });
  }
});

test("getDeviceUserAgent returns a non-empty string", () => {
  assert.ok(getDeviceUserAgent().length > 0);
});

test("syncCheckpointWithReconciliation resolves version conflict (expected v47, current v50) via merge without throwing", async () => {
  const store = new Map<string, string>();
  const prevWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
      },
    },
  });

  const db = getStoryCacheDB();
  try {
    writeLocalDeviceSyncVersion(47);
    assert.equal(readLocalDeviceSyncVersion(), 47);

    const checkpointCalls: Array<number | undefined> = [];
    let mergeExpectedVersion: number | undefined;

    const reconciled = await syncCheckpointWithReconciliation({
      db,
      deviceId: "device-conflict-1",
      recordSyncCheckpoint: async ({ expectedSyncVersion }) => {
        checkpointCalls.push(expectedSyncVersion);
        if (expectedSyncVersion !== 50) {
          return { syncVersion: 50, conflict: true };
        }
        return { syncVersion: 51, conflict: false };
      },
      syncDeviceContent: async (args) => {
        mergeExpectedVersion = args.expectedSyncVersion;
        assert.equal(args.mode, "merge");
        return {
          deviceId: args.deviceId,
          syncVersion: 51,
          conflictResolved: false,
          cachedStoryIds: args.cachedStoryIds,
          cachedCourseShorts: args.cachedCourseShorts,
          cachedTotalBytes: args.cachedTotalBytes,
        };
      },
    });

    assert.deepEqual(checkpointCalls, [47]);
    assert.equal(mergeExpectedVersion, 50);
    assert.deepEqual(reconciled, {
      syncVersion: 51,
      conflictResolved: true,
    });
    assert.equal(readLocalDeviceSyncVersion(), 51);
  } finally {
    await db.close();
    resetStoryCacheDB();
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: prevWindow,
    });
  }
});

test("syncCheckpointWithReconciliation retries checkpoint with authoritative version when merge callback is omitted", async () => {
  const store = new Map<string, string>();
  const prevWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
      },
    },
  });

  const db = getStoryCacheDB();
  try {
    writeLocalDeviceSyncVersion(47);
    const checkpointCalls: Array<number | undefined> = [];

    const reconciled = await syncCheckpointWithReconciliation({
      db,
      deviceId: "device-conflict-2",
      recordSyncCheckpoint: async ({ expectedSyncVersion }) => {
        checkpointCalls.push(expectedSyncVersion);
        if (expectedSyncVersion === 47) {
          return { syncVersion: 50, conflict: true };
        }
        return { syncVersion: 51, conflict: false };
      },
    });

    assert.deepEqual(checkpointCalls, [47, 50]);
    assert.deepEqual(reconciled, {
      syncVersion: 51,
      conflictResolved: true,
    });
    assert.equal(readLocalDeviceSyncVersion(), 51);
  } finally {
    await db.close();
    resetStoryCacheDB();
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: prevWindow,
    });
  }
});
