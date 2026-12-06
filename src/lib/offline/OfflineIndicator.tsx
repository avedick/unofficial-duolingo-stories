"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import { authClient } from "@/lib/auth-client";
import { getStoryCacheDB } from "./db";
import {
  getDeviceUserAgent,
  getOrCreateDeviceId,
  OFFLINE_STORAGE_VERSION,
} from "./deviceId";

export function OfflineIndicator() {
  const [isOnline, setIsOnline] = useState(true);
  const [pendingCount, setPendingCount] = useState(0);
  const [failedCount, setFailedCount] = useState(0);
  const [showTooltip, setShowTooltip] = useState(false);
  const registerDevice = useMutation(api.offlineSync.registerDevice);
  const { data: session, isPending: isSessionPending } = authClient.useSession();
  const registeredKeyRef = useRef<string | null>(null);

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
    }).catch(() => {
      registeredKeyRef.current = null;
    });
  }, [isOnline, isSessionPending, session?.user?.id, registerDevice]);

  const refreshCounts = useCallback(async () => {
    try {
      const db = getStoryCacheDB();
      const pending = await db.getPendingCount();
      const failed = await db.getFailedCount();
      setPendingCount(pending);
      setFailedCount(failed);
    } catch {
      // IndexedDB not available — silently skip
    }
  }, []);

  useEffect(() => {
    setIsOnline(navigator.onLine);

    const handleOnline = () => {
      setIsOnline(true);
      refreshCounts();
    };
    const handleOffline = () => {
      setIsOnline(false);
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    refreshCounts();

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [refreshCounts]);

  const totalIssues = pendingCount + failedCount;

  if (isOnline && totalIssues === 0) return null;

  return (
    <div
      className="relative flex items-center"
      onMouseEnter={() => setShowTooltip(true)}
      onMouseLeave={() => setShowTooltip(false)}
      onFocus={() => setShowTooltip(true)}
      onBlur={() => setShowTooltip(false)}
    >
      <button
        type="button"
        aria-label={
          isOnline
            ? `${pendingCount} pending sync operations`
            : "You are offline"
        }
        className={`flex items-center gap-1 rounded-full px-2 py-1 text-[calc(12/16*1rem)] font-semibold transition-colors ${
          isOnline ? "bg-yellow-100 text-yellow-800" : "bg-red-100 text-red-800"
        }`}
      >
        {isOnline ? (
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
        ) : (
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
          {isOnline && pendingCount > 0 && (
            <p className="mt-1 text-[calc(11/16*1rem)] text-[var(--text-color-dim)]">
              Will sync automatically when online.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
