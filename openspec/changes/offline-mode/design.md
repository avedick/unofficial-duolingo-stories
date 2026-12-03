# Design: Offline Mode Architecture

**Status:** Draft  
**Version:** 1.0  

---

## 1. Overview

The system is split into two independent but architecturally aligned tracks:

1. **Web track** (`src/`, `public/`): IndexedDB for structured cache + Service Worker for network strategies + Next.js ISR cache integration.
2. **Mobile track** (`app-mobile/`): `expo-file-system` disk cache + AsyncStorage progress + existing `useNetworkStatus()`.

Both tracks share:
- Same Convex backend queries/mutations (already exist, no changes needed)
- Same offline queue semantics (enqueue → persist → flush on online)
- Same conflict resolution rule: **server is authoritative**; `operationKey` deduplication already in `recordStoryDone`

---

## 2. Web Cache Layer (IndexedDB)

### 2.1 Database Schema

**Database name:** `duostories-offline`  
**Version:** 1  

| Object Store | Key | Data | Indexes |
|-------------|-----|------|---------|
| `stories` | `storyId` (number) | `{ storyId, data: StoryData, lastFetched: number, lastModified: string, size_bytes: number }` | `by_course` → `course_short` |
| `audio` | `url` (string, hash) | `{ url, blob: ArrayBuffer, contentType: string, size_bytes: number, cachedAt: number }` | None |
| `illustrations` | `url` (string) | `{ url, blob: ArrayBuffer, contentType: string, size_bytes: number, cachedAt: number }` | None |
| `progress` | `courseShort` (string) | `{ courseShort, doneMap: Record<string, number>, lastSynced: number }` | None |
| `pendingQueue` | auto-increment | `{ id, type: "completion" | "feedback", payload: unknown, createdAt: number, retries: number }` | `by_created` → `createdAt` |
| `courses` | `courseShort` (string) | `{ courseShort, downloadedAt: number, storyCount: number, totalSizeBytes: number }` | None |

### 2.2 Key Decisions

- **Audio as ArrayBuffer**, not blob URL: avoids memory leaks, survives page reload, SW can serve it via Cache API for offline playback.
- **Progress indexed by courseShort**: mirrors mobile `AsyncStorage` structure — simplifies sync logic.
- **`lastModified` from `story_public_content`**: enables lightweight freshness checks without re-downloading entire story.
- **`pendingQueue` with retries**: exponential backoff (1s, 2s, 4s, 8s, max 5 retries), then marked as failed for user review.

### 2.3 Cache Manager API (web)

```typescript
// src/lib/offline/db.ts — IndexedDB setup via `idb` wrapper
class StoryCacheDB {
  // Stories
  saveStory(storyId: number, data: StoryData, lastModified: string): Promise<void>
  getStory(storyId: number): Promise<CachedStory | undefined>
  deleteStory(storyId: number): Promise<void>
  listCachedStories(courseShort?: string): Promise<CachedStory[]>
  getCacheSize(): Promise<number>
  pruneOldEntries(maxAgeMs: number): Promise<number>

  // Audio
  cacheAudio(url: string, blob: ArrayBuffer): Promise<void>
  getCachedAudio(url: string): Promise<ArrayBuffer | undefined>
  deleteAudio(url: string): Promise<void>
  clearAllAudio(): Promise<void>

  // Progress
  getProgress(courseShort: string): Promise<Record<string, number>>
  saveProgress(courseShort: string, doneMap: Record<string, number>): Promise<void>
  markOfflineDone(courseShort: string, storyId: number): Promise<void>

  // Pending queue
  enqueue(op: PendingOperation): Promise<number>
  dequeue(): Promise<PendingOperation | undefined>
  peekAll(): Promise<PendingOperation[]>
  flushAll(): Promise<void>
  getPendingCount(): Promise<number>

  // Courses
  markCourseDownloaded(courseShort: string, storyCount: number, totalSize: number): Promise<void>
  removeCourse(courseShort: string): Promise<void>
}
```

---

## 3. Service Worker (Web)

### 3.1 Strategy

| Pattern | Strategy | Rationale |
|---------|----------|-----------|
| `/` (start URL) | `NetworkFirst` (existing) | Always fresh, fallback to cache if offline. Keep existing. |
| `/_next/static/*` | `CacheFirst` | Built JS/CSS — versioned by hash, never changes. |
| `/story/*` (HTML pages) | `NetworkFirst` → fallback to cached HTML | SSR story pages; ISR cache covers online; offline shows cached version. |
| `/api/*` (Next.js API routes) | `NetworkOnly` | Auth, revalidate, OG images — no offline usefulness. |
| Convex WebSocket | `NetworkOnly` | Real-time SQL cannot work offline. |
| `*.vercel-storage.com/*` (audio) | `CacheFirst` (background fetch + cache) | Audio files are immutable — once cached, never change. |
| `stories-cdn.duolingo.com/*` (illustrations) | `StaleWhileRevalidate` | SVGs can be updated; show old version, fetch new in background. |
| `workbox-*.js` | `CacheFirst` (existing) | Workbox runtime — keep existing. |

### 3.2 SW Lifecycle

- **Install:** Pre-cache minimal shell (offline fallback page).
- **Activate:** `skipWaiting()` + `clientsClaim()` (already in sw.js) + clean old caches.
- **Message passing:** Receive messages from client (`{ type: "CACHE_STORY", storyId }`, `{ type: "CACHE_AUDIO", url }`).
- **Background sync:** Register `sync` event for pending queue when browser supports it.

---

## 4. Mobile Cache Layer (expo-file-system)

### 4.1 Directory Structure

```
{cacheDirectory}/
  duostories-cache/
    stories/
      {courseShort}/
        {storyId}.json          — serialized StoryData (JSON)
    audio/
      {hash}.mp3               — audio file, hash of URL
    images/
      {hash}.svg|png           — illustration, hash of URL
    downloads-manifest.json    — metadata: which courses/stories downloaded, timestamps, sizes
```

### 4.2 API (mobile)

```typescript
// app-mobile/src/cache/storyCache.ts
class StoryDiskCache {
  saveStory(storyId: number, courseShort: string, data: StoryData): Promise<void>
  getStory(storyId: number, courseShort: string): Promise<StoryData | null>
  deleteStory(storyId: number, courseShort: string): Promise<void>
  listCachedStories(courseShort?: string): Promise<number[]>
  getCacheSize(courseShort?: string): Promise<number>
}

// app-mobile/src/cache/audioCache.ts
class AudioDiskCache {
  cacheAudio(url: string, fileName?: string): Promise<string>     // returns local file:// URI
  getCachedUri(url: string): Promise<string | null>
  prefetchAll(audioUrls: string[], onProgress?: (done: number, total: number) => void): Promise<void>
  clearAllAudio(): Promise<void>
}

// app-mobile/src/cache/imageCache.ts
class ImageDiskCache {
  cacheImage(url: string): Promise<string>   // returns local file:// URI
  getCachedUri(url: string): Promise<string | null>
}

// app-mobile/src/cache/pendingQueue.ts
class PendingQueue {
  enqueue(op: { type: "completion" | "feedback", payload: unknown }): Promise<void>
  flushAll(): Promise<void>
  getPendingCount(): Promise<number>
}
```

### 4.3 Pending Queue Storage

- **Storage backend:** AsyncStorage (same as existing `storage.ts`).
- **Key:** `pendingQueue`
- **Value:** `JSON.stringify(PendingOperation[])`
- **Retry logic:** Same as web — exponential backoff, max 5 retries.

### 4.4 Audio Prefetch

- When StoryReader opens a story:
  1. Collect all `audio.url` from all elements (per-line + header).
  2. Dispatch parallel downloads (max 3 concurrent) via `File.downloadFileAsync`.
  3. `resolveAudioUrl()` in `audio.ts` checks `AudioDiskCache.getCachedUri()` first; returns local URI if present.
  4. Stitched audio (listening mode): cache as single big MP3; download on demand when listening mode is toggled on.

---

## 5. Download Manager UI

### 5.1 Web

- **"Download" button** appears on each story card (in the story list) and as "Download course" header action.
- **Downloads page** at `/downloads` (new route): lists all cached courses, per-story status, total size.
- **Progress indicator**: per-story download progress bar (if downloading now) + "cached" badge.
- **Error handling**: "Storage full" toast with link to Downloads page for cache management.

### 5.2 Mobile

- **New tab** "Downloads" (in `(tabs)/_layout.tsx`).
- **New screen** `app-mobile/src/screens/DownloadsScreen.tsx` — lists cached courses with expandable story list.
- **Download button** per course on `courses.tsx` and per story detail.
- **Indicators** on story cards in `index.tsx`: "cached" icon, size, download progress.
- **"Clear cache"** action per course and globally.

---

## 6. Integration Points

### 6.1 StoryReader Integration

**Web (`src/app/(stories)/story/[story_id]/page.tsx`):**
1. Server component renders via SSR as before (no change).
2. Client hydration: after `useQuery(api.storyRead...)` returns, save to IndexedDB.
3. If `useQuery` returns `undefined` and `navigator.onLine === false` → load from IndexedDB via `StoryCacheDB.getStory()`.
4. Audio playback: SW intercepts requests, serves from Cache API or IndexedDB blob.

**Mobile (`app-mobile/app/story/[id].tsx`):**
1. `useQuery` returns — save to `StoryDiskCache.saveStory()`.
2. If `story === undefined && isOffline` → load from `StoryDiskCache.getStory()`.
3. Audio: `resolveAudioUrl()` in `audio.ts` checks `AudioDiskCache.getCachedUri()`.
4. Illustrations: `SmartImage.tsx` and `RemoteSvg.tsx` check `ImageDiskCache.getCachedUri()`.

### 6.2 Completion Integration

**Web (`story_wrapper.tsx`, `onFinishedReached`):**
- Add check: if offline → save completion to `pendingQueue` + mark in `progress` IndexedDB store.
- No mutation call when offline (prevents Convex WebSocket error).
- On online → `flushAll()` replays queued `recordStoryDone` mutations.

**Mobile (`story/[id].tsx`, `onFinishedReached`):**
- Add check: if `isOffline` → `pendingQueue.enqueue({ type: "completion", payload: { legacyStoryId: story.id } })` + `markStoryDone()` (local progress).
- Skip `recordStoryDone()` call when offline.
- `network.ts` online listener → `pendingQueue.flushAll()`.

### 6.3 Auth Integration

- Anonymous mode works fully offline (already does — progress saved locally).
- Signed-in mode: offline completions queued; on next online session, flush queue.
- `fetchAccessToken` returns `null` when offline — Convex mutations silently fail (already handled in `auth-client.ts`). Pending queue replaces fire-and-forget pattern.

---

## 7. Convex Delta Sync

### 7.1 Version-aware caching

- `story_public_content` already has a `lastModified` field.
- When online: after loading a story, compare cached `lastModified` with server value.
- If changed: re-fetch story, update cache.
- If unchanged: extend cache TTL (extend, not reset — prevents starvation on frequently-checked stories).

### 7.2 Potential new Convex queries (optional, nice-to-have)

```typescript
// convex/storyRead.ts — new query
export const getStoryLastModified = query({
  args: { storyId: v.number() },
  returns: v.union(v.object({ lastModified: v.string() }), v.null()),
  handler: async (ctx, { storyId }) => {
    const story = await ctx.db.query("stories").withIndex("by_legacy_id", q => q.eq("legacyId", storyId)).first();
    if (!story) return null;
    return { lastModified: (await getPublicStoryJson(ctx, story)).lastModified ?? "" };
  },
});
```

- Not strictly required (bulk story load already fetches full content) — but reduces bandwidth for cache validation.
- Add only if cache validation latency becomes measurable (>100ms per story).

---

## 8. Conflict Resolution

| Scenario | Resolution |
|----------|-----------|
| Story content changed server-side while story cached offline | On next online load: detect via `lastModified`, re-fetch, invalidate cache |
| User completes story offline → then online completes same story | `recordStoryDone` is idempotent (returns `{ inserted: false }` on duplicate) |
| User completes story offline → story is deleted server-side | `recordStoryDone` returns error → pending queue marks as failed, notifies user |
| Feedback submitted offline → story deleted server-side | Feedback mutation returns error → queue marks failed, silently drops |
| Multiple offline completions of same story enqueued | Deduplicate on `flushAll()`: keep only latest per `{ type, sessionKey }` |
| Offline user logs in on another device, completes stories there | On first sync: local completions may be duplicate → idempotent merge |