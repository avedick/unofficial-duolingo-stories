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
