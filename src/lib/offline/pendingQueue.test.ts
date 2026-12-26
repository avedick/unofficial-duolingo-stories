import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import "fake-indexeddb/auto";
import { getStoryCacheDB, resetStoryCacheDB } from "./db";
import { flushPendingQueue, getBackoffDelay } from "./pendingQueue";

afterEach(async () => {
  const db = getStoryCacheDB();
  try {
    const stores: ("pendingQueue" | "stories" | "audio" | "progress")[] = [
      "pendingQueue",
      "stories",
      "audio",
      "progress",
    ];
    for (const store of stores) {
      try {
        await db.getDb().then((d) => d.clear(store));
      } catch {
        // ignore
      }
    }
    await db.close();
  } catch {
    // ignore
  }
  resetStoryCacheDB();
});

// ── Backoff ──────────────────────────────────────────────────────────────

test("getBackoffDelay returns 0 for retryCount <= 0", () => {
  assert.equal(getBackoffDelay(0), 0);
  assert.equal(getBackoffDelay(-1), 0);
});

test("getBackoffDelay doubles each retry: 1s, 2s, 4s, 8s", () => {
  assert.equal(getBackoffDelay(1), 1000);
  assert.equal(getBackoffDelay(2), 2000);
  assert.equal(getBackoffDelay(3), 4000);
  assert.equal(getBackoffDelay(4), 8000);
});

// ── Flush with deduplication ────────────────────────────────────────────

test("flushPendingQueue processes completion operations", async () => {
  const db = getStoryCacheDB();

  await db.enqueue({ type: "completion", payload: { storyId: 101 } });
  await db.enqueue({ type: "completion", payload: { storyId: 102 } });

  const processed: number[] = [];
  const result = await flushPendingQueue(async (op) => {
    const payload = op.payload as { storyId?: number };
    processed.push(payload.storyId!);
    return { ok: true };
  });

  assert.equal(result.flushed, 2);
  assert.equal(result.failed, 0);
  assert.deepEqual(processed.sort(), [101, 102]);
  assert.equal(await db.getPendingCount(), 0);
});

test("flushPendingQueue deduplicates multiple completions for the same story", async () => {
  const db = getStoryCacheDB();

  // Enqueue two completions for story 101 — should only keep the latest
  await db.enqueue({
    type: "completion",
    payload: { storyId: 101, time: 1000 },
  });
  await db.enqueue({
    type: "completion",
    payload: { storyId: 101, time: 2000 },
  });

  const processed: number[] = [];
  const result = await flushPendingQueue(async (op) => {
    const payload = op.payload as { storyId?: number; time?: number };
    processed.push(payload.storyId!);
    return { ok: true };
  });

  // Only one flush should happen for story 101 (deduplicated)
  assert.equal(result.flushed, 1);
  assert.equal(processed.length, 1);
  assert.equal(processed[0], 101);
});

test("flushPendingQueue retries on failure and gives up after max retries", async () => {
  const db = getStoryCacheDB();

  await db.enqueue({ type: "completion", payload: { storyId: 201 } });
  // Pre-set retries to 4 so the next attempt will exceed MAX_RETRIES
  const all = await db.peekAll();
  await db.updateRetries(all[0].id!, 4);

  const result = await flushPendingQueue(async () => {
    return { ok: false, error: "server error" };
  });

  assert.equal(result.flushed, 0);
  assert.equal(result.failed, 1);

  // Operation should now be permanently failed
  const remaining = await db.peekAll();
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].retries, 99); // sentinel for permanent failure
});

test("flushPendingQueue handles empty queue", async () => {
  const result = await flushPendingQueue(async () => ({ ok: true }));
  assert.equal(result.flushed, 0);
  assert.equal(result.failed, 0);
});

test("flushPendingQueue skips already-failed operations (retries >= MAX_RETRIES)", async () => {
  const db = getStoryCacheDB();
  // Insert directly to bypass the enqueue retries override
  const dbInstance = await db.getDb();
  await dbInstance.add("pendingQueue", {
    type: "completion" as const,
    payload: { storyId: 301 },
    createdAt: Date.now(),
    retries: 99,
  });

  let called = false;
  const result = await flushPendingQueue(async () => {
    called = true;
    return { ok: true };
  });

  assert.equal(result.flushed, 0);
  assert.equal(result.failed, 1);
  assert.equal(called, false);
});

// ── Queue CRUD via db ───────────────────────────────────────────────────

test("enqueue and dequeueById round-trip", async () => {
  const db = getStoryCacheDB();
  const id = await db.enqueue({ type: "completion", payload: { storyId: 1 } });
  assert.ok(id > 0);

  const all = await db.peekAll();
  assert.equal(all.length, 1);

  await db.dequeueById(id);
  assert.equal(await db.getPendingCount(), 0);
});

test("markFailed and getFailedCount", async () => {
  const db = getStoryCacheDB();
  const id = await db.enqueue({ type: "completion", payload: { storyId: 2 } });
  await db.markFailed(id);
  assert.equal(await db.getFailedCount(), 1);
  assert.equal(await db.getPendingCount(), 1); // Still counted as pending but retries=99
});

test("updateRetries increments correctly", async () => {
  const db = getStoryCacheDB();
  const id = await db.enqueue({ type: "completion", payload: { storyId: 3 } });
  await db.updateRetries(id, 3);
  const all = await db.peekAll();
  assert.equal(all[0].retries, 3);
});

// ── Storage estimate ────────────────────────────────────────────────────

test("getStorageEstimate returns null when navigator.storage is unavailable", async () => {
  const db = getStoryCacheDB();
  const estimate = await db.getStorageEstimate();
  // In the test environment (fake-indexeddb), navigator.storage is not
  // available, so this should return null.
  assert.equal(estimate, null);
});

test("getStorageUsedPercent returns null when storage estimate unavailable", async () => {
  const db = getStoryCacheDB();
  const pct = await db.getStorageUsedPercent();
  assert.equal(pct, null);
});

test("autoPruneIfNeeded does nothing when estimate unavailable", async () => {
  const db = getStoryCacheDB();
  await db.saveStory(1, {
    id: 1,
    set_id: 1,
    course_id: 1,
    from_language: "en",
    from_language_id: 1,
    from_language_long: "English",
    from_language_rtl: false,
    from_language_name: "Test",
    image: "",
    learning_language: "es",
    learning_language_long: "Spanish",
    learning_language_rtl: false,
    public: true,
    course_short: "es-en",
    course_tags: [],
    elements: [],
    illustrations: { gilded: "", active: "", locked: "" },
  });
  const pruned = await db.autoPruneIfNeeded(0); // threshold 0% = always prune
  assert.equal(pruned, 0); // No estimate available, nothing pruned
});

// ── Retryable backoff & Web Locks fallback ──────────────────────────────

test("flushPendingQueue reports retryable failure with nextBackoffMs and drains on subsequent retry", async () => {
  const db = getStoryCacheDB();
  await db.enqueue({
    type: "completion",
    payload: { storyId: 501, time: 12345 },
  });

  // First attempt right after reconnect fails (e.g. WebSocket still connecting)
  const firstAttempt = await flushPendingQueue(async () => ({
    ok: false,
    error: "WebSocket reconnecting",
  }));

  assert.equal(firstAttempt.flushed, 0);
  assert.equal(firstAttempt.failed, 1);
  assert.equal(firstAttempt.retryable, 1);
  assert.equal(firstAttempt.permanentlyFailed, 0);
  assert.equal(firstAttempt.nextBackoffMs, 1000);

  const afterFirst = await db.peekAll();
  assert.equal(afterFirst.length, 1);
  assert.equal(afterFirst[0].retries, 1);

  // Second attempt throws an exception -> retries becomes 2, nextBackoffMs = 2000
  const secondAttempt = await flushPendingQueue(async () => {
    throw new Error("Network still unstable");
  });
  assert.equal(secondAttempt.retryable, 1);
  assert.equal(secondAttempt.permanentlyFailed, 0);
  assert.equal(secondAttempt.nextBackoffMs, 2000);

  // Third attempt succeeds cleanly
  const thirdAttempt = await flushPendingQueue(async () => ({ ok: true }));
  assert.equal(thirdAttempt.flushed, 1);
  assert.equal(thirdAttempt.failed, 0);
  assert.equal(thirdAttempt.retryable, 0);
  assert.equal(thirdAttempt.nextBackoffMs, null);
  assert.equal(await db.getPendingCount(), 0);
});

test("flushPendingQueue uses navigator.locks when available and gracefully falls back when locks API throws or is absent", async () => {
  const db = getStoryCacheDB();
  const prevNavigator = Object.getOwnPropertyDescriptor(
    globalThis,
    "navigator",
  );

  try {
    let lockCalls = 0;
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        onLine: true,
        locks: {
          async request(
            _name: string,
            _opts: unknown,
            cb: () => Promise<unknown>,
          ) {
            lockCalls += 1;
            return cb();
          },
        },
      },
    });

    await db.enqueue({ type: "completion", payload: { storyId: 601 } });
    const withLockRes = await flushPendingQueue(async () => ({ ok: true }));
    assert.equal(withLockRes.flushed, 1);
    assert.equal(lockCalls, 1);

    // Simulate restricted environment where navigator.locks.request rejects before callback
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        onLine: true,
        locks: {
          async request() {
            throw new Error("SecurityError: Locks disabled");
          },
        },
      },
    });

    await db.enqueue({ type: "completion", payload: { storyId: 602 } });
    const fallbackRes = await flushPendingQueue(async () => ({ ok: true }));
    assert.equal(fallbackRes.flushed, 1);
    assert.equal(await db.getPendingCount(), 0);
  } finally {
    if (prevNavigator) {
      Object.defineProperty(globalThis, "navigator", prevNavigator);
    } else {
      delete (globalThis as Record<string, unknown>).navigator;
    }
  }
});
