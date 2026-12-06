const DEVICE_ID_STORAGE_KEY = "duostories_offline_device_id";

/** Matches DB_VERSION in src/lib/offline/db.ts. */
export const OFFLINE_STORAGE_VERSION = 1;

function generateDeviceId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Returns a persistent browser device identifier stored in localStorage.
 * Falls back to an ephemeral ID when localStorage is unavailable.
 */
export function getOrCreateDeviceId(): string {
  if (typeof window === "undefined") {
    return generateDeviceId();
  }
  try {
    const existing = window.localStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (existing) return existing;
    const created = generateDeviceId();
    window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, created);
    return created;
  } catch {
    return generateDeviceId();
  }
}

export function getDeviceUserAgent(): string {
  if (typeof navigator === "undefined") return "unknown";
  return navigator.userAgent || "unknown";
}
