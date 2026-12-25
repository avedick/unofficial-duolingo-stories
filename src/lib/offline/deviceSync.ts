import type { StoryCacheDB } from "./db";
import {
  getDeviceUserAgent,
  getOrCreateDeviceId,
  OFFLINE_STORAGE_VERSION,
} from "./deviceId";

const DEVICE_SYNC_VERSION_KEY = "duostories_offline_device_sync_version";

export interface SyncDeviceContentArgs {
  deviceId: string;
  userAgent?: string;
  storageVersion?: number;
  cachedStoryIds: number[];
  cachedCourseShorts: string[];
  cachedTotalBytes: number;
  expectedSyncVersion?: number;
  mode?: "replace" | "merge";
}

export interface SyncDeviceContentResult {
  deviceId: string;
  syncVersion: number;
  conflictResolved: boolean;
  cachedStoryIds: number[];
  cachedCourseShorts: string[];
  cachedTotalBytes: number;
}

export interface RecordSyncCheckpointArgs {
  deviceId: string;
  expectedSyncVersion?: number;
}

export interface RecordSyncCheckpointResult {
  syncVersion: number;
  conflict?: boolean;
}

export interface ReconcileSyncCheckpointResult {
  syncVersion: number;
  conflictResolved: boolean;
}

export function readLocalDeviceSyncVersion(): number | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const raw = window.localStorage.getItem(DEVICE_SYNC_VERSION_KEY);
    if (!raw) return undefined;
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function writeLocalDeviceSyncVersion(version: number): void {
  if (typeof window === "undefined") return;
  if (!Number.isInteger(version) || version <= 0) return;
  try {
    window.localStorage.setItem(DEVICE_SYNC_VERSION_KEY, String(version));
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

function parseCurrentVersionFromError(error: unknown): number | undefined {
  const text = error instanceof Error ? error.message : String(error ?? "");
  const match = text.match(/current v(\d+)/i);
  if (!match) return undefined;
  const parsed = Number(match[1]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Reports the device's current IndexedDB offline content inventory to Convex
 * (`offlineSync.syncDeviceOfflineContent`) using optimistic version tracking.
 * Safe no-op when offline or when the backend is temporarily unreachable.
 */
export async function reportDeviceOfflineSnapshot(
  db: StoryCacheDB,
  syncMutation: (
    args: SyncDeviceContentArgs,
  ) => Promise<SyncDeviceContentResult>,
  mode: "replace" | "merge" = "replace",
): Promise<SyncDeviceContentResult | null> {
  if (
    typeof navigator !== "undefined" &&
    typeof navigator.onLine === "boolean" &&
    !navigator.onLine
  ) {
    return null;
  }

  try {
    const [cachedStories, cachedTotalBytes] = await Promise.all([
      db.listCachedStories(),
      db.getCacheSize(),
    ]);

    const cachedStoryIds = cachedStories.map((s) => s.storyId);
    const cachedCourseShorts = Array.from(
      new Set(cachedStories.map((s) => s.course_short).filter(Boolean)),
    );

    const result = await syncMutation({
      deviceId: getOrCreateDeviceId(),
      userAgent: getDeviceUserAgent(),
      storageVersion: OFFLINE_STORAGE_VERSION,
      cachedStoryIds,
      cachedCourseShorts,
      cachedTotalBytes,
      expectedSyncVersion: readLocalDeviceSyncVersion(),
      mode,
    });

    writeLocalDeviceSyncVersion(result.syncVersion);
    return result;
  } catch {
    return null;
  }
}

/**
 * Records a sync checkpoint after flushing offline operations and reconciles
 * version mismatches (e.g. `expected v47, current v50`) cleanly without
 * throwing uncaught errors:
 * - Adopts the server's authoritative `syncVersion` on conflict.
 * - Merges the device's offline content inventory (`mode: "merge"`) or retries
 *   `recordSyncCheckpoint` with the refreshed version.
 */
export async function syncCheckpointWithReconciliation(options: {
  db: StoryCacheDB;
  deviceId?: string;
  recordSyncCheckpoint: (
    args: RecordSyncCheckpointArgs,
  ) => Promise<RecordSyncCheckpointResult>;
  syncDeviceContent?: (
    args: SyncDeviceContentArgs,
  ) => Promise<SyncDeviceContentResult>;
  registerFallback?: () => Promise<unknown>;
}): Promise<ReconcileSyncCheckpointResult | null> {
  if (
    typeof navigator !== "undefined" &&
    typeof navigator.onLine === "boolean" &&
    !navigator.onLine
  ) {
    return null;
  }

  const deviceId = options.deviceId ?? getOrCreateDeviceId();
  const expectedSyncVersion = readLocalDeviceSyncVersion();

  if (expectedSyncVersion === undefined && options.syncDeviceContent) {
    const initialSnapshot = await reportDeviceOfflineSnapshot(
      options.db,
      options.syncDeviceContent,
      "merge",
    );
    if (initialSnapshot) {
      return {
        syncVersion: initialSnapshot.syncVersion,
        conflictResolved: initialSnapshot.conflictResolved,
      };
    }
  }

  try {
    const checkpoint = await options.recordSyncCheckpoint({
      deviceId,
      expectedSyncVersion,
    });

    if (!checkpoint.conflict) {
      writeLocalDeviceSyncVersion(checkpoint.syncVersion);
      return {
        syncVersion: checkpoint.syncVersion,
        conflictResolved: false,
      };
    }

    // Adopt the authoritative server checkpoint version before reconciling.
    writeLocalDeviceSyncVersion(checkpoint.syncVersion);

    if (options.syncDeviceContent) {
      const merged = await reportDeviceOfflineSnapshot(
        options.db,
        options.syncDeviceContent,
        "merge",
      );
      if (merged) {
        return {
          syncVersion: merged.syncVersion,
          conflictResolved: true,
        };
      }
    }

    const retried = await options.recordSyncCheckpoint({
      deviceId,
      expectedSyncVersion: checkpoint.syncVersion,
    });
    if (!retried.conflict) {
      writeLocalDeviceSyncVersion(retried.syncVersion);
      return {
        syncVersion: retried.syncVersion,
        conflictResolved: true,
      };
    }

    writeLocalDeviceSyncVersion(retried.syncVersion);
    return {
      syncVersion: retried.syncVersion,
      conflictResolved: true,
    };
  } catch (error) {
    const parsedVersion = parseCurrentVersionFromError(error);
    if (parsedVersion !== undefined) {
      writeLocalDeviceSyncVersion(parsedVersion);
    }

    if (options.syncDeviceContent) {
      const merged = await reportDeviceOfflineSnapshot(
        options.db,
        options.syncDeviceContent,
        "merge",
      );
      if (merged) {
        return {
          syncVersion: merged.syncVersion,
          conflictResolved: true,
        };
      }
    }

    await options.registerFallback?.().catch(() => {});
    return null;
  }
}
