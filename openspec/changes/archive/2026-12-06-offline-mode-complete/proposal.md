# Proposal: Offline Mode — Complete the Gaps

**Depends on:** `offline-mode` (55/88 tasks completed)  
**Status:** Draft  
**Version:** 1.0  
**Date:** 2026-12-06

---

## Why

The `offline-mode` change established the foundational caching layer (IndexedDB, audio cache, pending queue, DownloadButton UI, Service Worker strategies, and extensive unit tests). However, four critical integration and resilience gaps remain that prevent the offline mode from being truly usable:

1. The native React story reader (`story_wrapper.tsx`) and audio player (`use-audio.hook.ts`) do not actually **use** the cache — they operate purely online.
2. There is no Convex-backed device registry or delta-sync mechanism to coordinate offline content across sessions.
3. Download and storage operations lack compression, network timeouts, and resume-after-interrupt logic.
4. There are no browser-level E2E tests that verify the full offline flow (register SW, download, go offline, read, play audio, sync back).

Closing these gaps turns offline mode from a "caching layer exists" into a "user can reliably use the app offline".

---

## What Changes

1. **Cache integration into StoryReader and audio player** — wire `useStoryCache` into `story_wrapper.tsx` so story data is saved to IndexedDB on each online load and served from cache when offline; wire `AudioCache` resolver into `use-audio.hook.ts` so audio playback creates blob URLs from cached ArrayBuffer data when offline.
2. **Convex `user_devices` table and `offlineSync.ts`** — new table in `convex/schema.ts` (`user_devices`), new file `convex/offlineSync.ts` with mutations for device registration and sync checkpoint recording, plus a `getDeltaSince` query that returns story content changed after a given timestamp.
3. **Compression, timeouts, and resume** — add gzip compression with `CompressionStream` (safe fallback) in `db.ts` for stored data; add `AbortSignal.timeout` in `DownloadButton.tsx` for slow networks; implement resume logic that skips already-downloaded audio/illustrations on retry.
4. **Playwright E2E tests** — new `e2e/` directory with `offline.spec.ts` covering SW registration, course/story download, offline reading + audio, automatic sync on reconnect, and absence of console errors.

---

## Capabilities

### New Capabilities

- **offline-reader**: Integration of the IndexedDB cache into the native React StoryReader and audio player for seamless online→offline→online transitions.
- **offline-sync**: Convex-backed device registration, sync checkpoint recording, and delta-invalidation queries for coordinating offline content across sessions.
- **offline-resilience**: Data compression (`CompressionStream` gzip), configurable network timeouts (`AbortSignal.timeout`), and download resume (skip already-cached assets on retry).
- **offline-e2e**: Playwright browser tests that verify the full offline lifecycle: SW registration, content download, offline reading and audio playback, automatic sync on reconnect, and console error checking.

### Modified Capabilities

None. No existing spec files exist in the project yet; the `offline-mode` change had a single `requirements.spec.md` in its own change directory, not at the project-wide `openspec/specs/` level. These four capabilities are the first durable specs.

---

## Impact

| Area | Impact |
|------|--------|
| `src/app/(stories)/story/[story_id]/story_wrapper.tsx` | Add `useStoryCache` hook call; no breaking changes |
| `src/components/StoryTextLine/use-audio.hook.ts` | Add audio cache resolver; existing URL construction is preserved as fallback |
| `convex/schema.ts` | Add `user_devices` table (non-breaking) |
| `convex/offlineSync.ts` | New file — no existing code affected |
| `src/lib/offline/db.ts` | Add `CompressionStream` gzip to storage methods; backward-compatible read path |
| `src/components/DownloadButton.tsx` | Add `AbortSignal.timeout` and resume logic; no API changes |
| `e2e/offline.spec.ts` | New file — no existing code affected |