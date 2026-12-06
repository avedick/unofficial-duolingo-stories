# Tasks: Offline Mode Implementation

**Status:** Draft  
**Version:** 1.0  

---

## Phase 1: Web Foundations — IndexedDB Cache Layer

Duration: ~3 days

---

### T1.1 Create IndexedDB database module

**File to create:** `src/lib/offline/db.ts`

- Implement `StoryCacheDB` class wrapping IndexedDB via `idb` library.
- Object stores: `stories`, `audio`, `illustrations`, `progress`, `pendingQueue`, `courses`.
- All CRUD operations as detailed in Design §2.3.
- Handle `QuotaExceededError` gracefully — return error, not throw.
- Version migration support (currently v1).

**Acceptance criteria:**
- [x] `idb` package installed (or `npm install idb` if not already present).
- [x] All CRUD operations work in Chrome, Firefox, Safari.
- [x] `saveStory` writes and `getStory` reads back correctly.
- [x] `audio` store accepts ArrayBuffer and returns it unchanged.
- [x] `pendingQueue` supports enqueue/dequeue/peek/clear with correct ordering.
- [x] `QuotaExceededError` is caught and returns a typed error.
- [x] Unit tests cover all store operations (use `fake-indexeddb` or browser-like test env).
- [x] `CachedStoryData` type matches Convex `storyReadResultValidator` fields.
- [x] `removeCourse()` deletes associated audio and illustrations.
- [x] `lastModified` handling works with both `string` and `undefined` values.
- [x] Race conditions in React hooks prevented (cancellation flags).
- [x] All 37 unit tests pass (`pnpm exec tsx --test src/lib/offline/*.test.ts`).

---

### T1.2 Create IndexedDB cache hooks (React)

**File to create:** `src/lib/offline/useOfflineCache.ts`

- `useStoryCache(storyId)` — on mount, if online, save `useQuery` result to IndexedDB; if offline, load from IndexedDB.
- `useProgressCache(courseShort)` — merge local IndexedDB progress with server progress (union).
- `usePendingQueue()` — expose queue count, flush trigger.

**Acceptance criteria:**
- [x] Hook integrates with existing `useQuery(api.storyRead.getStoryByLegacyId)`.
- [x] When `useQuery` returns `undefined` and `navigator.onLine === false`, hook falls back to IndexedDB.
- [x] When `useQuery` returns data, hook saves to IndexedDB asynchronously.
- [x] Progress is merged: `localDoneIds ∪ serverDoneIds`.

---

### T1.3 Create audio cache module (web)

**File to create:** `src/lib/offline/audioCache.ts`

- `prefetchStoryAudio(elements: StoryElement[])` — download all audio URLs as ArrayBuffer, store in IndexedDB `audio` store.
- `getCachedAudioUrl(url: string)` — return a blob URL from IndexedDB data, or `null` to fall back to network.
- Parallel download limiter (max 3 concurrent).

**Acceptance criteria:**
- [x] Downloads audio files from Vercel Blob as ArrayBuffer.
- [x] Stores successfully in IndexedDB `audio` store.
- [x] Returns blob URL for playback.
- [x] Cleans up blob URLs on component unmount to prevent memory leaks.

---

## Phase 2: Web — Service Worker Enhancement

Duration: ~2 days

---

### T2.1 Audit and update Service Worker

**File to modify:** `public/sw.js`

Current state: `NetworkFirst` for `/`, `NetworkOnly` for `/.*`.

New strategies:
- `/_next/static/*` → `CacheFirst` (versioned assets).
- `/story/*` → `NetworkFirst` → fallback to cached HTML (via `StaleWhileRevalidate`).
- `*.vercel-storage.com/*` → `StaleWhileRevalidate` (audio).
- `stories-cdn.duolingo.com/*` → `StaleWhileRevalidate` (illustrations).
- Add offline fallback page for navigation requests.

**Implementation details:**
- Rewritten as native Service Worker (no Workbox runtime dependency).
- `workbox-8817a5e5.js` not available — using standard Cache Storage API instead.
- Route matching: most specific first, catch-all is implicit network-only.
- Offline fallback: inline HTML served for navigation requests via `Accept: text/html` check.
- TTL managed by re-fetch behaviour, not by explicit expiration (Cache Storage API).
- Audio/illustration caching uses `StaleWhileRevalidate`: always serve cached, re-fetch in background.

**Acceptance criteria:**
- [x] All strategies registered correctly — native implementation, no Workbox dependency.
- [x] CacheFirst for /_next/static/* — caches on first access, never re-fetches.
- [x] NetworkFirst for /story/* — tries network, falls back to cache on failure.
- [x] CacheFirst for start URL (/) — same pattern.
- [x] StaleWhileRevalidate for audio — serves cached immediately, re-fetches in background.
- [x] StaleWhileRevalidate for illustrations — serves cached immediately, re-fetches in background.
- [x] Offline fallback page served for navigation failures when nothing cached.
- [ ] Manual test: load story, disable network, reload — story renders from cache (browser test needed).
- [ ] Manual test: audio plays from cache when offline (browser test needed).
- [ ] Manual test: static assets served from cache on repeat visits (browser test needed).

---

### T2.2 Add workbox-window registration

**File to modify:** `src/app/layout.tsx`

- Import `Workbox` from `workbox-window`.
- Register SW on client mount.
- Listen for `installed`, `updated`, `error` events.
- Show update notification to user (toast: "New version available — refresh to update").

**Acceptance criteria:**
- [x] SW registered successfully on page load.
- [x] Update notification appears when new SW detected (via `installed` event with `isUpdate`).
- [x] No duplicate registration on HMR.
- [x] Listens to `installed`, `activated`, `waiting`, `redundant` events.
- [x] Graceful fallback to native `navigator.serviceWorker.register()` if workbox-window unavailable.
- [ ] Update notification uses non-blocking toast (currently `confirm()` dialog — future improvement).

---

## Phase 3: Web — Download Manager UI

Duration: ~2 days

---

### T3.1 Create offline UI components

**File to create:** `src/lib/offline/OfflineIndicator.tsx`
- Badge showing pending queue count and online/offline status.
- Tooltip with "N pending operations — will sync when online."

**File to create:** `src/components/DownloadButton.tsx`
- "Download" / "Downloaded" toggle button for stories and courses.
- Progress bar during active download.
- Shows estimated size before download.

**File to modify:** various story list components to integrate `DownloadButton`.

**Acceptance criteria:**
- [x] Offline indicator visible in header/nav when there are pending operations.
- [x] Download buttons appear on story cards and course header.
- [x] Clicking "Download story" starts prefetch of story JSON + all audio + all illustrations.
- [x] Progress updates in real-time during download.
- [x] After download, button shows "Downloaded" (toggleable to remove).

---

### T3.2 Create Downloads management page

**File to create:** `src/app/(stories)/(main)/downloads/page.tsx`
- Lists all cached courses (from IndexedDB `courses` store).
- Expandable per-course story list with cached status.
- Total cache size for each course and globally.
- "Clear cache" button per course and "Clear all" button.
- Error states: storage full warning, failed downloads list.

**File to modify:** navigation/layout to add link to /downloads.

**Acceptance criteria:**
- [x] Page shows correct cached courses and stories.
- [x] Cache size displayed correctly (matches actual IndexedDB usage).
- [x] "Clear cache" removes data from IndexedDB and updates display.
- [x] Storage full warning displayed when approaching quota.
- [x] Navigation link accessible from profile or sidebar.

---

## Phase 4: Web — Pending Queue and Sync

Duration: ~2 days

---

### T4.1 Implement offline progress queue (web)

**File to create or modify:** `src/lib/offline/pendingQueue.ts`

- Integrate with IndexedDB `pendingQueue` store (created in T1.1).
- `enqueueCompletion(storyId)` — add to queue + update local progress.
- `flushAll()` — replay all operations, deduplicate, handle errors.
- `getPendingCount()` — for UI badge.
- Exponential backoff: 1s → 2s → 4s → 8s → fail.
- Failure handling: mark as failed, notify user via UI.

**Acceptance criteria:**
- [x] Completion of a story while offline adds to queue (no `recordStoryDone` call).
- [x] On connectivity restore, queue flushes automatically.
- [x] Duplicate operations (same story completed twice) deduplicated — only last runs.
- [x] Failed operations shown in UI (badge on offline indicator).
- [x] `operationKey` integration: each queued completion generates a deterministic key.

---

### T4.2 Integrate pending queue with StoryReader

**File to modify:** `src/app/(stories)/story/[story_id]/story_wrapper.tsx`

- In `onFinishedReached`: check `navigator.onLine`.
- If offline: enqueue completion to `PendingQueue` + save local progress.
- If online: call `recordStoryDone` as before (no change).
- Add online listener: on reconnect → `flushAll()`.

**Acceptance criteria:**
- [x] Offline completion does not call `recordStoryDone` mutation.
- [x] Offline completion saves to IndexedDB progress + pending queue.
- [x] When coming online, completion is replayed.
- [x] No duplicate completions after sync.

---

## Phase 5: Mobile — Disk Cache Layer

Duration: ~3 days

---

### T5.1 Create story disk cache (mobile)

**File to create:** `app-mobile/src/cache/storyCache.ts`
- `saveStory()` / `getStory()` / `deleteStory()` / `listCachedStories()` / `getCacheSize()`.
- JSON files stored in `{cacheDirectory}/duostories-cache/stories/{courseShort}/{storyId}.json`.
- Read/write via `expo-file-system` `File` API.
- Include `cachedAt` timestamp for cache validation.

**File to create:** `app-mobile/src/cache/audioCache.ts`
- `cacheAudio()` / `getCachedUri()` / `prefetchAll()` / `clearAllAudio()`.
- MP3 files stored in `{cacheDirectory}/duostories-cache/audio/{hash}.mp3`.
- `prefetchAll()` accepts array of URLs, downloads with max 3 concurrent.
- Returns `file://` URIs for playback.

**File to create:** `app-mobile/src/cache/imageCache.ts`
- `cacheImage()` / `getCachedUri()`.
- SVG/PNG files stored in `{cacheDirectory}/duostories-cache/images/{hash}.svg|png`.
- Pattern follows existing `syncNextStoryWidget.ts` (Directory/File API).

**Acceptance criteria:**
- [ ] Story JSON cached and retrieved successfully.
- [ ] Audio files cached and playable via `file://` URI.
- [ ] Images cached and rendered from disk.
- [ ] `prefetchAll()` downloads with progress callbacks.
- [ ] Cache size calculation correct.
- [ ] All operations handle missing files gracefully (return null, not crash).

---

### T5.2 Create mobile pending queue

**File to create:** `app-mobile/src/cache/pendingQueue.ts`
- `enqueue()` / `flushAll()` / `getPendingCount()`.
- Storage: AsyncStorage (key: `pendingQueue`).
- `flushAll()` iterates queue, calls `recordStoryDone` for completions, `submitFeedback` for feedback.
- On success: remove from queue. On failure: increment retry, leave in queue.
- Max 5 retries with exponential backoff.

**Acceptance criteria:**
- [ ] Operations queued correctly when offline.
- [ ] `flushAll()` replays operations on connectivity restore.
- [ ] Failed operations after 5 retries stay visible (not silently dropped).
- [ ] App restart preserves queue (AsyncStorage persistence verified).
- [ ] Deduplication: same story completion submitted twice → only one is sent.

---

## Phase 6: Mobile — Cache Integration

Duration: ~2 days

---

### T6.1 Integrate disk cache with StoryReader

**File to modify:** `app-mobile/app/story/[id].tsx`
- When `useQuery` returns story data: fire-and-forget `StoryDiskCache.saveStory()`.
- When `story === undefined && isOffline`: load from `StoryDiskCache.getStory()` — skip "You're offline" screen.
- When `onFinishedReached && isOffline`: `PendingQueue.enqueue()` instead of `recordStoryDone()`.

**File to modify:** `app-mobile/src/story/audio.ts`
- In `resolveAudioUrl()`: check `AudioDiskCache.getCachedUri(url)` first.
- If cached: return `file://` URI.
- If not: fall back to network URL (existing behavior).
- In `playAudio()`: wrap player creation to accept local URI.

**File to modify:** `app-mobile/src/components/SmartImage.tsx`
- Before rendering: check `ImageDiskCache.getCachedUri(uri)`.
- If found: render with `file://` URI.
- If not: render with network URI (existing behavior).
- On successful network load: fire-and-forget `ImageDiskCache.cacheImage(uri)`.

**File to modify:** `app-mobile/src/components/RemoteSvg.tsx`
- Same approach as SmartImage — disk cache before in-memory cache.

**File to modify:** `app-mobile/src/network.ts`
- Add effect: when `isOffline` transitions to `false` → call `PendingQueue.flushAll()`.
- Debounce (300ms) to avoid rapid flushes on flaky connections.

**Acceptance criteria:**
- [ ] Story loads from cache when offline (full content, all elements rendered).
- [ ] Audio plays from disk when cached (verified via airplane mode).
- [ ] Illustrations show from disk when cached.
- [ ] Story completion during offline → queued, synced on reconnect.
- [ ] Feedback during offline → queued.
- [ ] No functional regression for online-only flows.

---

## Phase 7: Mobile — Download Manager UI

Duration: ~2 days

---

### T7.1 Create Downloads screen (mobile)

**File to create:** `app-mobile/src/screens/DownloadsScreen.tsx`
- Lists courses with cached content.
- Expandable per course → shows story list with individual cache status.
- Total cache size (per course + global).
- "Clear cache" per course and "Clear all".
- "Download course" button (triggers batch download of all stories).
- Error states: storage full, download interrupted, individual file failure.
- Empty state: "No downloaded stories yet."

**File to modify:** `app-mobile/app/(tabs)/_layout.tsx`
- Add "Downloads" tab (icon: download arrow).

**File to modify:** `app-mobile/app/(tabs)/index.tsx`
- Story cards show "cached" icon (small download tick).
- "Download this story" button on individual story.

**File to modify:** `app-mobile/app/(tabs)/courses.tsx`
- Each course row gets a "Download" button.
- When downloading: show progress bar.
- When cached: show "Downloaded" badge.

**Acceptance criteria:**
- [ ] Downloads screen accessible from tab bar.
- [ ] Lists all cached courses with correct sizes.
- [ ] "Download course" downloads all stories sequentially with progress.
- [ ] Individual downloads survive app restart (resumable or restartable).
- [ ] "Clear cache" removes content and updates UI.
- [ ] Storage full error shown with actionable message.
- [ ] Course list shows download status for each course.

---

## Phase 8: Testing

Duration: ~2 days

---

### T8.1 Web unit tests

**Files to create:** `src/lib/offline/*.test.ts`

- `db.test.ts` — all IndexedDB CRUD operations, `QuotaExceededError`, version migration.
- `audioCache.test.ts` — prefetch logic, parallel download limit, blob URL cleanup.
- `pendingQueue.test.ts` — enqueue/dequeue/flush, deduplication, retry logic.
- `useOfflineCache.test.ts` — hook integration with mock `useQuery`.

**Acceptance criteria:**
- [x] All store operations covered.
- [x] `QuotaExceededError` caught and propagated correctly.
- [x] Pending queue deduplication verified.
- [x] Audio prefetch respects concurrency limit.

---

### T8.2 Mobile unit tests

**Files to create / modify:** `app-mobile/src/cache/*.test.ts`

- `storyCache.test.ts` — save/get/delete with mock `expo-file-system`.
- `audioCache.test.ts` — prefetch concurrency, cache hit/miss.
- `imageCache.test.ts` — cache SVG and PNG, fallback on miss.
- `pendingQueue.test.ts` — AsyncStorage persistence, flushAll ordering, retry.

**Acceptance criteria:**
- [ ] All cache operations work with mocked file system.
- [ ] Pending queue persists across "restarts" (viable via mock).
- [ ] Prefetch dispatches correct number of parallel downloads.

---

### T8.3 Integration tests

**Scenarios (manual test plan):**

1. **Slow network:** Throttle network to "Slow 3G" in DevTools. Load story — verify it loads, caches, and subsequent navigation is instant.
2. **Interrupted download:** Start "Download course" → kill network mid-download → verify partially downloaded files are cleaned up, cache is consistent.
3. **Storage full:** Fill IndexedDB/disk near quota → attempt download → verify error message and "Storage full" UI.
4. **Online → offline → online:** Start online, load 3 stories, go offline, read all 3, complete them, go back online — verify all 3 completions synced, no duplicates.
5. **Offline → background → foreground:** Complete story offline → background app → foreground → connectivity restore — verify flushAll triggers.
6. **Auth + offline:** Signed-in user, complete 5 stories offline, come online — verify completions sync under the user's identity.
7. **Course download + offline play:** Download full course (20 stories), disconnect, read 5 stories — verify all 5 work, audio plays, images render.
8. **Web PWA offline:** Load story in browser, disconnect, reload — verify SW serves cached version.
9. **Web PWA cache invalidation:** While offline, story content changes on server (simulate by changing IndexedDB). Come online — verify story re-fetched and cache updated.
10. **Conflict resolution:** Complete same story on two devices while offline on both. Both come online — verify no duplicate entries in `story_done`.

**Acceptance criteria:**
- [ ] All 10 scenarios pass.
- [ ] Test results documented.

---

## Summary: File Inventory

### New files (web)
| File | Phase |
|------|-------|
| `src/lib/offline/db.ts` | P1 |
| `src/lib/offline/useOfflineCache.ts` | P1 |
| `src/lib/offline/audioCache.ts` | P1 |
| `src/lib/offline/pendingQueue.ts` | P4 |
| `src/lib/offline/OfflineIndicator.tsx` | P3 |
| `src/components/DownloadButton.tsx` | P3 |
| `src/app/(stories)/(main)/downloads/page.tsx` | P3 |

### New files (mobile)
| File | Phase |
|------|-------|
| `app-mobile/src/cache/storyCache.ts` | P5 |
| `app-mobile/src/cache/audioCache.ts` | P5 |
| `app-mobile/src/cache/imageCache.ts` | P5 |
| `app-mobile/src/cache/pendingQueue.ts` | P5 |
| `app-mobile/src/screens/DownloadsScreen.tsx` | P7 |

### Modified files (web)
| File | Phase |
|------|-------|
| `public/sw.js` | P2 |
| `src/app/layout.tsx` | P2 |
| `src/lib/offline/db.ts` | P1 (added `getCourse` method) |
| `src/app/(stories)/(main)/layout.tsx` | P3 |
| `src/app/(stories)/story/[story_id]/story_wrapper.tsx` | P4 |

### Modified files (mobile)
| File | Phase |
|------|-------|
| `app-mobile/app/story/[id].tsx` | P6 |
| `app-mobile/src/story/audio.ts` | P6 |
| `app-mobile/src/story/useLineAudio.ts` | P6 |
| `app-mobile/src/story/useStitchedListeningAudio.ts` | P6 |
| `app-mobile/src/components/SmartImage.tsx` | P6 |
| `app-mobile/src/components/RemoteSvg.tsx` | P6 |
| `app-mobile/src/network.ts` | P6 |
| `app-mobile/app/(tabs)/_layout.tsx` | P7 |
| `app-mobile/app/(tabs)/index.tsx` | P7 |
| `app-mobile/app/(tabs)/courses.tsx` | P7 |

### New/modified test files
| File | Phase |
|------|-------|
| `src/lib/offline/db.test.ts` | P8 |
| `src/lib/offline/audioCache.test.ts` | P8 |
| `src/lib/offline/pendingQueue.test.ts` | P8 |
| `src/lib/offline/extras.test.ts` | P8 (new: getCourse, removeCourse, deleteAudioByUrls) |
| `src/lib/offline/sw.test.ts` | P8 (preexisting) |
| `app-mobile/src/cache/storyCache.test.ts` | P8 |
| `app-mobile/src/cache/audioCache.test.ts` | P8 |
| `app-mobile/src/cache/imageCache.test.ts` | P8 |
| `app-mobile/src/cache/pendingQueue.test.ts` | P8 |

**Total:** ~18 new files, ~16 modified files, ~8 new test files.