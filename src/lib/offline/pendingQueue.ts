import {
  getStoryCacheDB,
  notifyOfflineQueueUpdated,
  OFFLINE_QUEUE_CHANNEL,
  OFFLINE_QUEUE_EVENT,
  type OfflineQueueUpdateReason,
  type PendingOperation,
} from "./db";

export {
  notifyOfflineQueueUpdated,
  OFFLINE_QUEUE_CHANNEL,
  OFFLINE_QUEUE_EVENT,
  type OfflineQueueUpdateReason,
};

const MAX_RETRIES = 5;
const INITIAL_BACKOFF_MS = 1_000;
const BACKOFF_MULTIPLIER = 2;
const CROSS_TAB_FLUSH_LOCK_NAME = "duostories-offline-queue-flush";

export interface FlushQueueResult {
  flushed: number;
  failed: number;
  retryable: number;
  permanentlyFailed: number;
  nextBackoffMs: number | null;
}

type OperationOutcome =
  | { status: "flushed" }
  | { status: "permanently_failed" }
  | { status: "retryable"; nextRetries: number };

/**
 * Process a single pending operation: invoke `onFlushItem` and dequeue on
 * success, mark permanently failed when retries reach `MAX_RETRIES`, or
 * persist the incremented retry count so an outer backoff timer can retry.
 */
async function processOperation(
  db: ReturnType<typeof getStoryCacheDB>,
  op: PendingOperation,
  onFlushItem: (
    op: PendingOperation,
  ) => Promise<{ ok: boolean; error?: string }>,
): Promise<OperationOutcome> {
  let result: { ok: boolean; error?: string };
  try {
    result = await onFlushItem(op);
  } catch (error) {
    result = { ok: false, error: String(error) };
  }

  if (result.ok) {
    await db.dequeueById(op.id!);
    return { status: "flushed" };
  }

  const nextRetries = (op.retries ?? 0) + 1;
  if (nextRetries >= MAX_RETRIES) {
    await db.markFailed(op.id!);
    return { status: "permanently_failed" };
  }

  await db.updateRetries(op.id!, nextRetries);
  return { status: "retryable", nextRetries };
}

/**
 * Acquires a browser-wide Web Lock when `navigator.locks` is available so two
 * tabs reconnecting simultaneously do not flush the same pending operation
 * twice. Gracefully falls back to direct execution in Node.js, unit tests, or
 * restricted browser contexts where Web Locks API is absent or blocked.
 */
async function withCrossTabFlushLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks =
    typeof navigator !== "undefined" &&
    navigator !== null &&
    "locks" in navigator &&
    navigator.locks &&
    typeof navigator.locks.request === "function"
      ? navigator.locks
      : null;

  if (!locks) {
    return fn();
  }

  let started = false;
  try {
    return await locks.request(
      CROSS_TAB_FLUSH_LOCK_NAME,
      { mode: "exclusive" },
      async () => {
        started = true;
        return await fn();
      },
    );
  } catch (error) {
    if (!started) {
      return fn();
    }
    throw error;
  }
}

let activeFlushPromise: Promise<FlushQueueResult> | null = null;

async function runFlushPendingQueue(
  onFlushItem: (
    op: PendingOperation,
  ) => Promise<{ ok: boolean; error?: string }>,
): Promise<FlushQueueResult> {
  const db = getStoryCacheDB();
  const pending = await db.peekAll();
  if (pending.length === 0) {
    return {
      flushed: 0,
      failed: 0,
      retryable: 0,
      permanentlyFailed: 0,
      nextBackoffMs: null,
    };
  }

  // Deduplicate: for completion operations targeting the same story, keep only
  // the latest one (last-write-wins while preserving first-seen story order).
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
  let retryable = 0;
  let permanentlyFailed = 0;
  let minRetryCount = Number.POSITIVE_INFINITY;

  for (const op of deduped) {
    const retries = op.retries ?? 0;
    if (retries >= MAX_RETRIES) {
      failed++;
      permanentlyFailed++;
      continue;
    }

    const outcome = await processOperation(db, op, onFlushItem);
    if (outcome.status === "flushed") {
      flushed++;
    } else if (outcome.status === "permanently_failed") {
      failed++;
      permanentlyFailed++;
    } else {
      failed++;
      retryable++;
      minRetryCount = Math.min(minRetryCount, outcome.nextRetries);
    }
  }

  // Clean up any older duplicate entries superseded by `deduped`
  const dedupedIds = new Set(deduped.map((op) => op.id));
  for (const op of pending) {
    if (op.id !== undefined && !dedupedIds.has(op.id)) {
      await db.dequeueById(op.id).catch(() => {});
    }
  }

  notifyOfflineQueueUpdated("flush");

  const nextBackoffMs =
    retryable > 0 && Number.isFinite(minRetryCount)
      ? getBackoffDelay(minRetryCount)
      : null;

  return {
    flushed,
    failed,
    retryable,
    permanentlyFailed,
    nextBackoffMs,
  };
}

export async function flushPendingQueue(
  onFlushItem: (
    op: PendingOperation,
  ) => Promise<{ ok: boolean; error?: string }>,
): Promise<FlushQueueResult> {
  if (activeFlushPromise) {
    return activeFlushPromise;
  }
  activeFlushPromise = withCrossTabFlushLock(() =>
    runFlushPendingQueue(onFlushItem),
  ).finally(() => {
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
