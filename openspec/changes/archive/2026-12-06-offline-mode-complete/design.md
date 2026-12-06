# Design: Offline Mode — Complete the Gaps

**Depends on:** `offline-mode` design (IndexedDB schema, Service Worker strategies, DownloadButton UI, pending queue)  
**Status:** Draft  
**Version:** 1.0

---

## Context

The `offline-mode` change established:
- `StoryCacheDB` (IndexedDB) with 6 object stores (`stories`, `audio`, `illustrations`, `progress`, `pendingQueue`, `courses`)
- `AudioCache` with blob URL management and parallel download limiting
- React hooks (`useStoryCache`, `useProgressCache`, `usePendingQueue`)
- `DownloadButton` / `DownloadCourseButton` UI components
- Service Worker with `CacheFirst`, `NetworkFirst`, `StaleWhileRevalidate` strategies
- 37+ unit/integration tests

This design closes the remaining gaps that prevent the offline mode from being production-ready. See `proposal.md` for motivation.

---

## Goals / Non-Goals

**Goals:**
- Wire `useStoryCache` into the main story reader (`story_wrapper.tsx`) so cache is written on online loads and read on offline loads
- Wire `AudioCache.getCachedAudioUrl()` into `useAudio` hook so offline audio uses blob URLs from IndexedDB
- Register devices via a new Convex `user_devices` table and `offlineSync.ts`
- Compress cached story JSON with gzip; add download timeouts and resume
- Write Playwright E2E tests for the full offline lifecycle

**Non-Goals:**
- Rewrite or refactor existing `StoryCacheDB`, `AudioCache`, or `DownloadButton` — only add new capabilities
- Change the Service Worker strategies (already tested in `sw.test.ts`)
- Modify mobile (`app-mobile/`) code — offline-mode-complete is web-only; mobile gaps are tracked separately
- Create a full CI pipeline for Playwright — only the test files

---

## Decisions

### D1: useStoryCache integration — additive, non-breaking

**Approach:** In `story_wrapper.tsx`, after `useQuery(api.storyRead.getStoryByLegacyId)` returns data, call `useStoryCache(storyId, queryResult, isOnline)` in a fire-and-forget manner. The hook already handles the online→save and offline→load logic.

```
story_wrapper.tsx (existing)

  const queryResult = useQuery(...)
  ↓
  [NEW] const { data, isFromCache } = useStoryCache(
    story.id, queryResult, navigator.onLine
  )
  ↓
  [MODIFIED] Use `data` (joined: from queryResult or from cache)
            instead of raw `story` prop
```

**Why additive:** The existing `story_wrapper.tsx` already receives a server-rendered `story` prop. We keep SSR unchanged and only wrap the client-side data source. If the cache returns data, we use it; otherwise we fall through to the original `story` prop.

**Alternatives considered:**
- **Rewrite story_wrapper to use cache exclusively** — too risky for SSR pages; rejected.

### D2: Audio cache resolver — URL remapping, not replacement

**Approach:** In `use-audio.hook.ts`, add an async check before constructing the audio URL:

```
use-audio.hook.ts (existing)

  const audioUrl = audio.url.startsWith("blob") || audio.url.startsWith("http")
    ? audio.url
    : `https://.../${audio.url}`

  ↓

  const audioUrl = await resolveOfflineAudioUrl(audio.url)
    ?? (audio.url.startsWith("blob") || audio.url.startsWith("http")
      ? audio.url
      : `https://.../${audio.url}`)
```

Where `resolveOfflineAudioUrl(url)` checks `AudioCache.getCachedAudioUrl(url)` and returns a `blob:` URL if cached, else `null`.

**Why remapping:** The existing URL construction is a single expression; injecting an async call requires making the `playAudio` callback aware of the cache. We make the URL resolution itself async rather than changing the playback logic.

**Blob URL lifecycle:** Created on first offline access, cached in `AudioCache.blobUrls` map, revoked on component cleanup. The existing `AudioCache.cleanup()` + `useAudioCache().cleanup` pattern is reused.

### D3: Convex user_devices — new table in schema.ts, new file offlineSync.ts

**Table structure (added to `convex/schema.ts`):**

```typescript
user_devices: defineTable({
  deviceId: v.string(),
  userId: v.optional(v.union(v.string(), v.null())),
  userAgent: v.string(),
  lastSyncAt: v.number(),
  createdAt: v.number(),
  storageVersion: v.number(),
})
  .index("by_device_id", ["deviceId"])
  .index("by_user_id", ["userId"]),
```

**New `convex/offlineSync.ts`** exports:
- `registerDevice` (mutation) — upsert device record
- `recordSyncCheckpoint` (mutation) — update `lastSyncAt` for a device
- `getDeltaSince` (query) — returns `{ storyId, lastModified, isDeleted }[]` for stories changed after a timestamp

**Why a new file:** Keeps offline-sync concerns separate from existing `storyRead.ts` / `storyDone.ts`. The schema change is additive (new table, no existing table modified).

### D4: Compression — CompressionStream gzip with safe fallback

**Approach:** Add two private methods to `StoryCacheDB`:

```typescript
private async compress(data: string): Promise<ArrayBuffer> {
  if (typeof CompressionStream === "undefined") {
    logOnce("CompressionStream not available, storing uncompressed");
    return new TextEncoder().encode(data);
  }
  const stream = new CompressionStream("gzip");
  const writer = stream.writable.getWriter();
  writer.write(new TextEncoder().encode(data));
  writer.close();
  return await new Response(stream.readable).arrayBuffer();
}

private async decompress(data: ArrayBuffer, wasCompressed: boolean): Promise<string> {
  if (!wasCompressed) return new TextDecoder().decode(data);
  const stream = new DecompressionStream("gzip");
  const writer = stream.writable.getWriter();
  writer.write(data);
  writer.close();
  return new Response(stream.readable).text();
}
```

**Storage format flag:** Add a `compressed: boolean` field to `CachedStory` interface. On save, compress and set `compressed: true`. On read, check the flag before decompressing.

**Why gzip over alternatives:**
- **Gzip vs. Brotli:** Brotli offers better ratios but `CompressionStream` only guarantees gzip across browser runtimes. Brotli may be available in Chromium but not in Firefox.
- **Gzip vs. LZ4:** LZ4 is faster but not universally available in browser `CompressionStream`. Gzip is the standard.
- **Skip audio:** Already-compressed formats (MP3, PNG) get negligible benefit and waste CPU.

### D5: Timeouts — AbortSignal.timeout()

**Approach:** In `DownloadButton.tsx`, wrap the `fetch()` call with `AbortSignal.timeout(timeoutMs)`:

```typescript
const response = await fetch(url, {
  signal: AbortSignal.timeout(timeoutMs ?? 30_000),
});
```

**Why AbortSignal.timeout over manual setTimeout + controller.abort():**
- Native browser API (Chrome 122+, Firefox 130+) — cleaner, no race conditions
- Falls back to AbortController manually if `AbortSignal.timeout` is undefined
- The existing `AbortController` in `handleDownload` is kept for user-initiated cancellation

### D6: Download resume — skip already-cached assets

**Approach:** In `handleDownload` of `DownloadButton.tsx` and `DownloadCourseButton`, before downloading each audio URL, check `StoryCacheDB.getCachedAudio(url)`. If it exists, skip the fetch and increment progress.

For `DownloadCourseButton`, calculate the total work as `storyCount + totalAudioUrls`, then for each story's audio URLs, skip any already-present in IndexedDB.

**Why skip at the audio level instead of the story level:** A story may be cached but its audio may have been partially downloaded (interrupted mid-course). Checking at the URL level is more granular and avoids data loss.

### D7: Playwright tests — test structure

**Approach:** Create `e2e/offline.spec.ts` using Playwright's built-in `test` and `expect`:

```
e2e/
  playwright.config.ts       — base config (chromium, viewport, baseURL)
  offline.spec.ts            — the full lifecycle tests
  fixtures/
    sw-test-helper.ts        — shared helpers for SW registration
```

**Test isolation:** Each test runs in its own browser context with a clean IndexedDB and fresh SW registration.

**Offline mode:** Use `page.context().setOffline(true)` / `setOffline(false)`. Since this is a browser API, the Service Worker and client code must handle the `navigator.onLine` change.

---

## Risks / Trade-offs

| Risk | Likelihood | Impact | Mitigation |
|------|-----------|--------|------------|
| CompressionStream not available in older Node.js/browsers | Medium (decreasing) | Medium | Safe fallback to uncompressed with one-time warning |
| AbortSignal.timeout() not supported in Safari < 19 | Medium | Low | Manual AbortController fallback |
| Playwright tests are flaky due to timing | Medium | High | Use `waitFor` / `expect.poll` instead of fixed sleeps; retry flaky tests 2x |
| Adding async to useAudio URL resolution breaks a tight hot path | Low | Medium | `resolveOfflineAudioUrl` is called once per audio element on first play; result is cached in the `AudioCache.blobUrls` map |
| user_devices table stores PII-like device fingerprints | Low | Low | `deviceId` is a random UUID generated client-side, not a fingerprint hash; no IP or geolocation stored |

---

## Open Questions

1. Should `getDeltaSince` also return `course` changes (e.g., course metadata updates)? We think no — courses change rarely and the main cache target is story content. Can be added later without breaking the API shape.
2. Should the Playwright tests run as part of `pnpm test` or in a separate workflow? Separate workflow is preferred (`pnpm test:e2e`) since Playwright requires a running server.