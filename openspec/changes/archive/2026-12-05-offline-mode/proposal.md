# Proposal: Offline Mode with Story Caching and Progress Sync

**Status:** Archived (Web Phases 1-4 completed; remaining web gaps closed in `2026-12-06-offline-mode-complete`; Mobile Phases 5-7 deferred as out of scope for the web assignment)  
**Version:** 1.0  
**Date:** 2026-12-03  

---

## Goal

Enable learners to read Duolingo Stories, listen to audio, and track completions **without an internet connection**, across both **web** (duostories.org) and **mobile** (Expo/iOS/Android) platforms. When connectivity returns, progress and feedback queued offline sync automatically with the server.

---

## Scope

### In scope

1. **Story caching (web):** IndexedDB — story JSON, audio MP3 data, metadata (completions, timestamps).
2. **Story caching (mobile):** `expo-file-system` disk cache — story JSON, audio MP3 files, illustrations (SVG/PNG).
3. **Service Worker (web):** Cache-first for static assets, NetworkFirst for story API with fallback to IndexedDB, background audio update, offline page fallback.
4. **Offline operations queue (both):** Pending completions (`recordStoryDone`) and feedback submissions queued locally in AsyncStorage (mobile) or IndexedDB (web); automatic flush on connectivity restore.
5. **Download manager UI (both):** "Download story" / "Download course" buttons, progress indicators, downloads management screen, error handling for storage limits and interrupted downloads.
6. **StoryReader integration (both):** Read from cache when offline, write to cache when online, seamless fallback.
7. **Convex-aware delta sync:** Version-aware story cache invalidation, scheduled delta queries for lightweight re-validation.
8. **Conflict resolution:** Last-write-wins with server authority; offline completions carry client timestamps; server rejects duplicates via `operationKey` (already exists).

### Out of scope

- Editor / admin offline access (contributor tools remain online-only).
- Collaborative editing or real-time sync (Convex live queries already handle this when online).
- Offline authentication flows (Better Auth requires network for token refresh; anonymous sessions work fully offline).
- iOS/Android widgets beyond what already exists (widget disk cache is read-only for now).
- PWA install prompt or push notifications.
- Full offline mode for Convex dashboard or admin panel.

---

## Constraints

- **Web** must use **IndexedDB** for structured data (story JSON, audio blobs, progress metadata). Not AsyncStorage, not localStorage, not `expo-file-system`.
- **Mobile** continues using `AsyncStorage` (progress/preferences) and `expo-file-system` (disk cache for JSON, audio, images).
- The existing **Service Worker** (`public/sw.js`) is a **hand-written Workbox file** — not auto-generated, not managed by `next-pwa`/`@serwist`. It can be modified directly.
- No new Convex deployment, tables, or breaking schema changes. Existing tables (`stories`, `story_public_content`, `story_done`, `story_content`) are sufficient.
- Convex already has `story_public_content` with `lastModified` timestamps — use for cache freshness checks.
- Audit all audio URLs — they are plain MP3 paths resolved against `BLOB_BASE` (Vercel Blob). The stitched listening audio has a separate root URL (`EXPO_PUBLIC_STITCHED_AUDIO_ROOT_URL`).
- **No new npm packages for caching** — IndexedDB via raw `idb` wrapper or native browser APIs; mobile via already-installed `expo-file-system`.

---

## Risks

| Risk | Likelihood | Impact | Mitigation |
|------|-----------|--------|------------|
| IndexedDB storage quota exceeded (mobile Safari ~50MB, desktop varies) | Medium | High | Catch `QuotaExceededError`, show "Storage full" UI, allow per-course cache management, prune old entries |
| Audio files are large — ~100-500KB each, ~5-20 MB for stitched | Medium | Medium | Show download size before confirming; limit concurrent downloads to 3; progressive download indicator |
| Convex story content changes while cached | Low (edits are rare) | Medium | Cache `lastModified` from `story_public_content`; re-fetch on connectivity and compare; invalidate stale entries |
| iOS clears `expo-file-system` cache directory under memory pressure | Low (reported in docs) | Low | Treat missing file as "not cached" gracefully (no crash) |
| Web service worker (`public/sw.js`) — manual modifications lost during Workbox regeneration | Low | Confirmed safe | `sw.js` is hand-written, not regenerated. No `next-pwa`, no `InjectManifest`, no service worker plugin in `next.config.js` |
| Concurrent `flushAll()` and regular `recordStoryDone` racing | Low | Medium | Lock flag in pending queue; `recordStoryDone` checks `isOffline` first |

---

## Dependencies

- `convex/storyPublicContent.ts` — already exports `getPublicStoryJson()` with `lastModified`
- `convex/storyRead.ts:getStoryByLegacyId` — main query to cache
- `convex/storyDone.ts:recordStoryDone` — mutation for sync
- `convex/storyDone.ts:getDoneStoryIdsForCurrentUserInCourse` — server progress (when online)
- `app-mobile/src/storage.ts` — existing AsyncStorage progress (mobile)
- `app-mobile/src/network.ts` — `useNetworkStatus()` with `isOffline`
- `app-mobile/src/story/audio.ts` — `resolveAudioUrl()`, `playAudio()`
- `app-mobile/src/widgets/syncNextStoryWidget.ts` — existing disk cache pattern
- `public/sw.js` — hand-written Workbox SW
- `convex/lib/publicStoryContent.ts` — story content compaction/filtering