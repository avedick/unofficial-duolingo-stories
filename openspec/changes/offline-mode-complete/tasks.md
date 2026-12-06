# Tasks: Offline Mode — Complete the Gaps

**Depends on:** `offline-mode` (must be applied first)  
**Status:** Draft  
**Version:** 1.0

---

## Stage 1: Cache Integration into StoryReader and Audio Player

*Commits:* 1 commit — `feat: wire StoryCache and AudioCache into story reader`
*Tests:* `pnpm test + pnpm typecheck`

- [x] 1.1 Integrate useStoryCache into story_wrapper.tsx — import `useStoryCache`, call with query result, fall back to cache when offline. Verify: `pnpm typecheck` passes, manual test of online→offline story rendering
- [x] 1.2 Wire AudioCache resolver into use-audio.hook.ts — add `resolveOfflineAudioUrl()` helper, check cache before network URL in offline mode, cleanup blob URLs on unmount. Verify: `pnpm typecheck` passes, manual test of offline audio playback
- [x] 1.3 Update tests for integrated paths — add tests for `useStoryCache` saving on online load, loading from cache on offline, `isFromCache` flag, and `resolveOfflineAudioUrl` returning blob URL vs null. Verify: `pnpm test` — all new tests pass

## Stage 2: Convex user_devices Table and offlineSync.ts

*Commits:* 1 commit — `feat: add user_devices table and offlineSync queries`
*Tests:* `pnpm test:convex`

- [x] 2.1 Add user_devices table to convex/schema.ts — define with fields: deviceId, userId, userAgent, lastSyncAt, createdAt, storageVersion. Add indexes by_device_id and by_user_id. Verify: `pnpm typecheck` passes, `pnpm convex dev --once` exits successfully
- [x] 2.2 Create convex/offlineSync.ts — export `registerDevice` (mutation, upsert), `recordSyncCheckpoint` (mutation, update lastSyncAt), `getDeltaSince` (query, return stories modified after timestamp). Verify: `pnpm typecheck` passes, `pnpm convex dev --once` compiles
- [x] 2.3 Write Convex tests for offlineSync.ts — test device registration (create + update), sync checkpoint update, delta query with modified/empty/deleted stories. Verify: `pnpm test:convex` — all new tests pass

## Stage 3: Compression, Timeouts, and Resume

*Commits:* 1 commit — `feat: add compression, timeouts, and download resume`
*Tests:* `pnpm test`

- [x] 3.1 Add gzip compression to StoryCacheDB — add `compressed` field to `CachedStory`, `compress()`/`decompress()` methods with `CompressionStream` gzip, safe fallback when unavailable. Skip compression for audio. Verify: `pnpm test` — compression round-trip tests pass
- [x] 3.2 Add AbortSignal.timeout to DownloadButton — add `timeoutMs` prop (default 30s), wrap fetch with `AbortSignal.timeout()` or manual fallback. Surface timeout error message. Verify: `pnpm typecheck` passes, manual test with slow network
- [x] 3.3 Implement download resume (skip already-cached) — check audio cache before each download in both `DownloadButton` and `DownloadCourseButton`, skip cached URLs, adjust progress. Verify: `pnpm test` — resume logic tests pass
- [x] 3.4 Add tests for compression, timeout, and resume — test compressed round-trip, size reduction, fallback, audio skip, timeout abort, retry skip. Verify: `pnpm test` — all new tests pass

## Stage 4: Playwright E2E Tests

*Commits:* 1 commit — `test: add Playwright E2E tests for offline lifecycle`
*Tests:* `pnpm test:e2e`

- [ ] 4.1 Set up Playwright infrastructure — create `e2e/playwright.config.ts`, `e2e/fixtures/sw-test-helper.ts`, add `pnpm test:e2e` script to package.json, add playwright to devDependencies. Verify: `pnpm exec playwright install chromium` succeeds, `pnpm test:e2e` starts server
- [ ] 4.2 Write SW registration tests — `"SW registers on page load"`, `"No console errors during SW registration"`. Verify: `pnpm test:e2e` — both tests pass
- [ ] 4.3 Write download tests — `"Download course completes"`, `"Download story completes individually"`, `"Download progress updates"`. Verify: `pnpm test:e2e` — all three tests pass
- [ ] 4.4 Write offline reading and audio tests — `"Story renders from cache offline"`, `"Uncached story shows offline message"`, `"Audio plays from cached data offline"`. Verify: `pnpm test:e2e` — all three tests pass
- [ ] 4.5 Write sync and lifecycle tests — `"Offline completion syncs on reconnect"`, `"No duplicate entries after sync"`, `"Zero console errors in full lifecycle"`. Verify: `pnpm test:e2e` — all three tests pass

---

### Stage dependencies

Each stage is a standalone git commit. Stages can be implemented in order (1→2→3→4) or in parallel where they touch different parts of the codebase:

| Stage | Touches | Can run in parallel with |
|-------|---------|--------------------------|
| 1 | `story_wrapper.tsx`, `use-audio.hook.ts`, tests | — |
| 2 | `convex/schema.ts`, `convex/offlineSync.ts`, tests | 3 |
| 3 | `db.ts`, `DownloadButton.tsx`, tests | 2 |
| 4 | `e2e/` (new), `package.json`, tests | 1, 2, 3 |