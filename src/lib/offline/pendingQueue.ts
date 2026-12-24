import type { PendingOperation } from "./db";
import { getStoryCacheDB } from "./db";

const MAX_RETRIES = 5;
const INITIAL_BACKOFF_MS = 1_000;
const BACKOFF_MULTIPLIER = 2;

export const OFFLINE_QUEUE_EVENT = "duostories:offline-queue-updated";
export const OFFLINE_QUEUE_CHANNEL = "duostories-offline-queue";

/**
 * Notify same-tab listeners and sibling tabs that the offline pending queue
 * or local sync state has changed.
 */
export function notifyOfflineQueueUpdated(): void {
  if (typeof window !== "undefined") {
    try {
      window.dispatchEvent(new CustomEvent(OFFLINE_QUEUE_EVENT));
    } catch {
      // Ignore in restricted environments
    }
  }
  if (typeof BroadcastChannel !== "undefined") {
    try {
      const channel = new BroadcastChannel(OFFLINE_QUEUE_CHANNEL);
      channel.postMessage({ type: OFFLINE_QUEUE_EVENT });
      channel.close();
    } catch {
      // Ignore if BroadcastChannel is unavailable
    }
  }
}

/**
 * Process a single pending operation: call the Convex mutation and remove
 * it from the queue on success, or increment retry count on failure.
 */
async function processOperation(
  db: ReturnType<typeof getStoryCacheDB>,
  op: PendingOperation,
  onFlushItem: (
    op: PendingOperation,
  ) => Promise<{ ok: boolean; error?: string }>,
): Promise<boolean> {
  const result = await onFlushItem(op);

  if (result.ok) {
    await db.dequeueById(op.id!);
    return true; // successfully flushed
  }

  const nextRetries = (op.retries ?? 0) + 1;
  if (nextRetries >= MAX_RETRIES) {
    await db.markFailed(op.id!);
    return false; // permanently failed
  }

  await db.updateRetries(op.id!, nextRetries);
  throw new Error(result.error ?? "flush failed"); // will be retried
}

let activeFlushPromise: Promise<{ flushed: number; failed: number }> | null =
  null;

async function runFlushPendingQueue(
  onFlushItem: (
    op: PendingOperation,
  ) => Promise<{ ok: boolean; error?: string }>,
): Promise<{ flushed: number; failed: number }> {
  const db = getStoryCacheDB();
  const pending = await db.peekAll();
  if (pending.length === 0) return { flushed: 0, failed: 0 };

  // Deduplicate: for operations of the same type targeting the same story,
  // keep only the latest one (last write wins).
  const latestByStory = new Map<string, PendingOperation>();
  const seenOrder: string[] = [];

  for (const op of pending) {
    if (op.type !== "completion") {
      const fbKey = `feedback:${op.id}`;
      seenOrder.push(fbKey);
      latestByStory.set(fbKey, op);
      continue;
    }
    const payload = op.payload as { storyId?: number };
    const key = `completion:${payload.storyId ?? "?"}`;
    if (!latestByStory.has(key)) {
      seenOrder.push(key);
    }
    latestByStory.set(key, op);
  }

  const deduped = seenOrder
    .map((key) => latestByStory.get(key)!)
    .filter(Boolean);

  let flushed = 0;
  let failed = 0;

  for (const op of deduped) {
    const retries = op.retries ?? 0;
    if (retries >= MAX_RETRIES) {
      failed++;
      continue;
    }

    if (retries > 0) {
      const delayMs =
        INITIAL_BACKOFF_MS * Math.pow(BACKOFF_MULTIPLIER, retries - 1);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }

    try {
      const success = await processOperation(db, op, onFlushItem);
      if (success) {
        flushed++;
      } else {
        failed++;
      }
    } catch {
      failed++;
    }
  }

  // Clean up any duplicates that were not in the deduped list
  const dedupedIds = new Set(deduped.map((op) => op.id));
  for (const op of pending) {
    if (op.id !== undefined && !dedupedIds.has(op.id)) {
      await db.dequeueById(op.id).catch(() => {});
    }
  }

  notifyOfflineQueueUpdated();
  return { flushed, failed };
}

export async function flushPendingQueue(
  onFlushItem: (
    op: PendingOperation,
  ) => Promise<{ ok: boolean; error?: string }>,
): Promise<{ flushed: number; failed: number }> {
  if (activeFlushPromise) {
    return activeFlushPromise;
  }
  activeFlushPromise = runFlushPendingQueue(onFlushItem).finally(() => {
    activeFlushPromise = null;
  });
  return activeFlushPromise;
}

export function getBackoffDelay(retryCount: number): number {
  if (retryCount <= 0) return 0;
  return INITIAL_BACKOFF_MS * Math.pow(BACKOFF_MULTIPLIER, retryCount - 1);
}

export { INITIAL_BACKOFF_MS, MAX_RETRIES };

export function isPermanentlyFailed(op: PendingOperation): boolean {
  return (op.retries ?? 0) >= MAX_RETRIES;
}
