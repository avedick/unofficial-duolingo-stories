"use client";

import { api } from "@convex/_generated/api";
import { useConvex, useMutation } from "convex/react";
import { usePathname } from "next/navigation";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { authClient } from "@/lib/auth-client";
import { cn } from "@/lib/utils";
import {
  type CachedStoryData,
  getStoryCacheDB,
  type PendingOperation,
} from "./db";
import {
  getDeviceUserAgent,
  getOrCreateDeviceId,
  OFFLINE_STORAGE_VERSION,
} from "./deviceId";
import {
  readLocalDeviceSyncVersion,
  reportDeviceOfflineSnapshot,
  writeLocalDeviceSyncVersion,
} from "./deviceSync";
import {
  flushPendingQueue,
  OFFLINE_QUEUE_CHANNEL,
  OFFLINE_QUEUE_EVENT,
} from "./pendingQueue";

const LAST_SYNC_STORAGE_KEY = "duostories_offline_last_sync_at";

function subscribeOnlineStatus(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  window.addEventListener("online", onStoreChange);
  window.addEventListener("offline", onStoreChange);
  window.addEventListener("pageshow", onStoreChange);
  window.addEventListener("focus", onStoreChange);
  document.addEventListener("visibilitychange", onStoreChange);
  return () => {
    window.removeEventListener("online", onStoreChange);
    window.removeEventListener("offline", onStoreChange);
    window.removeEventListener("pageshow", onStoreChange);
    window.removeEventListener("focus", onStoreChange);
    document.removeEventListener("visibilitychange", onStoreChange);
  };
}

function getClientOnlineSnapshot(): boolean {
  if (
    typeof navigator === "undefined" ||
    typeof navigator.onLine !== "boolean"
  ) {
    return true;
  }
  return navigator.onLine;
}

function getServerOnlineSnapshot(): boolean {
  return true;
}

type SyncStatus = "idle" | "syncing" | "synced" | "error";

export function OfflineIndicator({ className }: { className?: string } = {}) {
  const pathname = usePathname();
  const isOnline = useSyncExternalStore(
    subscribeOnlineStatus,
    getClientOnlineSnapshot,
    getServerOnlineSnapshot,
  );
  const [pendingCount, setPendingCount] = useState(0);
  const [failedCount, setFailedCount] = useState(0);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("idle");
  const [showTooltip, setShowTooltip] = useState(false);

  const convex = useConvex();
  const recordStoryDone = useMutation(api.storyDone.recordStoryDone);
  const registerDevice = useMutation(api.offlineSync.registerDevice);
  const recordSyncCheckpoint = useMutation(
    api.offlineSync.recordSyncCheckpoint,
  );
  const syncDeviceContent = useMutation(
    api.offlineSync.syncDeviceOfflineContent,
  );
  const { data: session, isPending: isSessionPending } =
    authClient.useSession();

  const registeredKeyRef = useRef<string | null>(null);
  const syncInFlightRef = useRef(false);
  const syncedResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );

  useEffect(() => {
    return () => {
      if (syncedResetTimerRef.current) {
        clearTimeout(syncedResetTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!isOnline || isSessionPending) return;
    const userId = session?.user?.id ? String(session.user.id) : undefined;
    const registrationKey = userId ?? "anonymous";
    if (registeredKeyRef.current === registrationKey) return;
    registeredKeyRef.current = registrationKey;

    void registerDevice({
      deviceId: getOrCreateDeviceId(),
      userId,
      userAgent: getDeviceUserAgent(),
      storageVersion: OFFLINE_STORAGE_VERSION,
    })
      .then(() => {
        void reportDeviceOfflineSnapshot(
          getStoryCacheDB(),
          syncDeviceContent,
          "replace",
        );
      })
      .catch(() => {
        registeredKeyRef.current = null;
      });
  }, [
    isOnline,
    isSessionPending,
    session?.user?.id,
    registerDevice,
    syncDeviceContent,
  ]);

  const refreshCounts = useCallback(async () => {
    try {
      const db = getStoryCacheDB();
      const [rawPending, failed] = await Promise.all([
        db.getPendingCount(),
        db.getFailedCount(),
      ]);
      setPendingCount(Math.max(0, rawPending - failed));
      setFailedCount(failed);
    } catch {
      // IndexedDB not available — silently skip
    }
  }, []);

  const syncCachedStoryDeltas = useCallback(async () => {
    if (typeof window === "undefined" || !getClientOnlineSnapshot()) return;
    try {
      const db = getStoryCacheDB();
      const cachedStories = await db.listCachedStories();
      if (cachedStories.length === 0) return;

      const storedSince = Number(
        window.localStorage.getItem(LAST_SYNC_STORAGE_KEY) || "0",
      );
      const oldestCachedAt = cachedStories.reduce(
        (min, s) => Math.min(min, s.lastFetched || Date.now()),
        Date.now(),
      );
      const since =
        Number.isFinite(storedSince) && storedSince > 0
          ? storedSince
          : oldestCachedAt;

      const deltas = await convex.query(api.offlineSync.getDeltaSince, {
        since,
        storyIds: cachedStories.map((s) => s.storyId),
      });

      const cachedById = new Map(cachedStories.map((s) => [s.storyId, s]));
      for (const delta of deltas) {
        if (delta.isDeleted) {
          await db.deleteStory(delta.storyId);
          continue;
        }
        const local = cachedById.get(delta.storyId);
        if (
          local &&
          delta.lastModified &&
          local.lastFetched < delta.lastModified
        ) {
          try {
            const res = await fetch(`/api/story/${delta.storyId}`);
            if (res.ok) {
              const fresh = (await res.json()) as CachedStoryData;
              if (fresh?.elements) {
                await db.saveStory(
                  delta.storyId,
                  fresh,
                  String(delta.lastModified),
                );
              }
            } else if (res.status === 404) {
              await db.deleteStory(delta.storyId);
            }
          } catch {
            // Keep existing cached version if background refresh fails
          }
        }
      }

      window.localStorage.setItem(LAST_SYNC_STORAGE_KEY, String(Date.now()));
    } catch {
      // Ignore delta check errors when backend is temporarily unreachable
    }
  }, [convex]);

  const flushAndSync = useCallback(async () => {
    if (!getClientOnlineSnapshot() || syncInFlightRef.current) return;
    syncInFlightRef.current = true;

    try {
      const db = getStoryCacheDB();
      const allOps = await db.peekAll();
      const actionableOps = allOps.filter((op) => (op.retries ?? 0) < 5);

      if (actionableOps.length > 0) {
        if (syncedResetTimerRef.current) {
          clearTimeout(syncedResetTimerRef.current);
          syncedResetTimerRef.current = null;
        }
        setSyncStatus("syncing");

        let syncedAny = false;
        const result = await flushPendingQueue(async (op: PendingOperation) => {
          if (op.type === "completion") {
            const payload = op.payload as {
              storyId?: number;
              time?: number;
            };
            if (payload.storyId) {
              try {
                await recordStoryDone({
                  legacyStoryId: payload.storyId,
                  time: payload.time ?? Date.now(),
                });
                syncedAny = true;
                return { ok: true };
              } catch (error) {
                return { ok: false, error: String(error) };
              }
            }
          }
          return { ok: true };
        });

        await refreshCounts();

        if (syncedAny || result.flushed > 0) {
          const deviceId = getOrCreateDeviceId();
          try {
            const checkpoint = await recordSyncCheckpoint({
              deviceId,
              expectedSyncVersion: readLocalDeviceSyncVersion(),
            });
            writeLocalDeviceSyncVersion(checkpoint.syncVersion);
          } catch {
            const snapshot = await reportDeviceOfflineSnapshot(
              db,
              syncDeviceContent,
              "replace",
            );
            if (!snapshot) {
              await registerDevice({
                deviceId,
                userId: session?.user?.id ? String(session.user.id) : undefined,
                userAgent: getDeviceUserAgent(),
                storageVersion: OFFLINE_STORAGE_VERSION,
              }).catch(() => {});
            }
          }
        }

        if (result.failed > 0) {
          setSyncStatus("error");
        } else if (result.flushed > 0) {
          setSyncStatus("synced");
          syncedResetTimerRef.current = setTimeout(() => {
            setSyncStatus("idle");
          }, 3_500);
        } else {
          setSyncStatus("idle");
        }
      }

      await syncCachedStoryDeltas();
    } catch {
      setSyncStatus("error");
    } finally {
      syncInFlightRef.current = false;
      await refreshCounts();
    }
  }, [
    recordStoryDone,
    recordSyncCheckpoint,
    refreshCounts,
    registerDevice,
    session?.user?.id,
    syncCachedStoryDeltas,
    syncDeviceContent,
  ]);

  // Refresh queue counts and close stale tooltip on route changes (e.g. /downloads) and online/offline transitions
  useEffect(() => {
    if (pathname !== undefined || !isOnline) {
      setShowTooltip(false);
    }
    void refreshCounts();
  }, [pathname, isOnline, refreshCounts]);

  // Subscribe to same-tab and cross-tab queue updates
  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleQueueUpdated = () => {
      void refreshCounts();
    };

    window.addEventListener(OFFLINE_QUEUE_EVENT, handleQueueUpdated);
    window.addEventListener("pageshow", handleQueueUpdated);

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== "undefined") {
      try {
        channel = new BroadcastChannel(OFFLINE_QUEUE_CHANNEL);
        channel.onmessage = () => {
          void refreshCounts();
        };
      } catch {
        channel = null;
      }
    }

    return () => {
      window.removeEventListener(OFFLINE_QUEUE_EVENT, handleQueueUpdated);
      window.removeEventListener("pageshow", handleQueueUpdated);
      try {
        channel?.close();
      } catch {
        // ignore
      }
    };
  }, [refreshCounts]);

  // Auto-sync pending queue whenever online
  useEffect(() => {
    if (!isOnline) {
      setSyncStatus((prev) =>
        prev === "syncing" || prev === "synced" ? "idle" : prev,
      );
      return;
    }
    void flushAndSync();
  }, [isOnline, flushAndSync]);

  const totalIssues = pendingCount + failedCount;
  const hasError = syncStatus === "error" || failedCount > 0;

  if (
    isOnline &&
    totalIssues === 0 &&
    syncStatus !== "syncing" &&
    syncStatus !== "synced" &&
    !hasError
  ) {
    return null;
  }

  const badgeTone = !isOnline
    ? "bg-red-100 text-red-800"
    : hasError
      ? "bg-red-100 text-red-800"
      : syncStatus === "synced" && totalIssues === 0
        ? "bg-green-100 text-green-800"
        : "bg-yellow-100 text-yellow-800";

  const ariaLabel = !isOnline
    ? "You are offline"
    : syncStatus === "syncing"
      ? "Syncing offline progress"
      : hasError
        ? "Offline sync error"
        : syncStatus === "synced" && totalIssues === 0
          ? "Offline progress synced"
          : `${totalIssues} pending sync operations`;

  return (
    <div
      className={cn("relative flex items-center", className)}
      data-cy="offline-indicator"
      onMouseEnter={() => setShowTooltip(true)}
      onMouseLeave={() => setShowTooltip(false)}
      onFocus={() => setShowTooltip(true)}
      onBlur={() => setShowTooltip(false)}
    >
      <button
        type="button"
        aria-label={ariaLabel}
        onClick={() => {
          if (isOnline && (pendingCount > 0 || syncStatus === "error")) {
            void flushAndSync();
          }
        }}
        className={`flex items-center gap-1 rounded-full px-2.5 py-1 text-[calc(12/16*1rem)] font-semibold transition-colors ${badgeTone}`}
      >
        {!isOnline ? (
          <>
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="2" y1="2" x2="22" y2="22" />
              <path d="M8.38 8.38A9.97 9.97 0 0 0 8 12" />
              <path d="M12 6a9.97 9.97 0 0 1 4 2.22" />
              <path d="M16 12a9.97 9.97 0 0 1-1.6 5.6" />
            </svg>
            <span>Offline</span>
          </>
        ) : hasError ? (
          <>
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
            <span>Sync error</span>
          </>
        ) : syncStatus === "synced" && totalIssues === 0 ? (
          <>
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <polyline points="20 6 9 17 4 12" />
            </svg>
            <span>Synced</span>
          </>
        ) : (
          <>
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M22 12h-4l-3 9L9 3l-3 9H2" />
            </svg>
            {syncStatus === "syncing" && <span>Syncing…</span>}
          </>
        )}
        {totalIssues > 0 && <span>{totalIssues}</span>}
      </button>

      {showTooltip && (
        <div className="absolute right-0 top-full z-50 mt-2 w-64 rounded-lg border border-[var(--overview-hr)] bg-[var(--body-background)] p-3 shadow-lg">
          {!isOnline && (
            <p className="mb-1 text-[calc(13/16*1rem)] font-semibold text-red-600">
              You are offline
            </p>
          )}
          {isOnline && syncStatus === "syncing" && (
            <p className="mb-1 text-[calc(13/16*1rem)] font-semibold text-yellow-700">
              Syncing offline progress…
            </p>
          )}
          {isOnline && hasError && (
            <p className="mb-1 text-[calc(13/16*1rem)] font-semibold text-red-600">
              {pendingCount > 0
                ? "Sync failed — click to retry."
                : "Offline sync failed."}
            </p>
          )}
          {isOnline &&
            syncStatus === "synced" &&
            !hasError &&
            totalIssues === 0 && (
              <p className="text-[calc(13/16*1rem)] font-semibold text-green-700">
                All offline progress synced
              </p>
            )}
          {pendingCount > 0 && (
            <p className="text-[calc(12/16*1rem)] text-[var(--text-color-dim)]">
              {pendingCount} operation{pendingCount !== 1 ? "s" : ""} pending
              sync
            </p>
          )}
          {failedCount > 0 && (
            <p className="text-[calc(12/16*1rem)] text-red-600">
              {failedCount} operation{failedCount !== 1 ? "s" : ""} failed
            </p>
          )}
          {!isOnline && pendingCount > 0 && (
            <p className="mt-1 text-[calc(11/16*1rem)] text-[var(--text-color-dim)]">
              Will sync automatically when online.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
