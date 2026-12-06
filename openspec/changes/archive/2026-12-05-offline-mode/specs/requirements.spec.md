# Requirements Specification: Offline Mode

## Web Requirements

### WR1 — IndexedDB Story Cache
- Story JSON data (StoryData) must be cached in IndexedDB when loaded online.
- IndexedDB must store: story JSON, audio ArrayBuffer, illustration ArrayBuffer, progress metadata, pending queue.
- On offline access, StoryReader must load from IndexedDB instead of showing "You're offline".
- Cache must be version-aware: store \lastModified\ from \story_public_content\ for freshness checks.

### WR2 — Service Worker Caching
- Service Worker at \public/sw.js\ must implement:
  - \CacheFirst\ for \/_next/static/*\ (versioned assets).
  - \NetworkFirst\ for \/story/*\ with fallback to cached HTML.
  - \CacheFirst\ for Vercel Blob audio files (\*.vercel-storage.com/*\).
  - \StaleWhileRevalidate\ for Duolingo CDN illustrations.
- SW must register via \workbox-window\ with update notification.

### WR3 — Offline Progress Sync
- Story completions made offline must be queued in IndexedDB \pendingQueue\.
- On connectivity restore, queue must flush automatically via \ecordStoryDone\.
- Duplicate completions must be deduplicated (keep latest per storyId).
- Exponential backoff: 1s, 2s, 4s, 8s, max 5 retries, then mark as failed.

### WR4 — Download Manager UI
- Download button on story cards and course header.
- Downloads management page at \/downloads\.
- Per-story and per-course download with progress indicator.
- "Storage full" error handling with actionable message.
- "Clear cache" per course and globally.

## Mobile Requirements

### MR1 — Disk Cache
- Story JSON must be cached to \expo-file-system\ disk in \{cacheDir}/duostories-cache/\.
- Audio files must be cached with hash-based filenames, playable via \ile://\ URI.
- Illustrations (SVG/PNG) must be cached to disk, same pattern as widget assets.
- All cache operations must handle missing files gracefully (return null, not crash).
- Cache size must be computable per course and globally.

### MR2 — Audio Prefetch
- When StoryReader opens a story, all audio URLs must be prefetched (max 3 concurrent).
- \esolveAudioUrl()\ must check disk cache before network.
- Stitched listening audio MP3 must be cached on demand.

### MR3 — Offline Queue
- Completions and feedback submitted offline must queue in AsyncStorage.
- \NetworkStatusProvider\ must detect online transition and flush queue.
- Queue must persist across app restarts (AsyncStorage).
- Max 5 retries with exponential backoff.

### MR4 — Download Manager UI
- New "Downloads" tab in tab bar.
- Downloads management screen with cached courses and stories.
- Download button per course and per story with progress.
- "Clear cache" per course and globally.

## Cross-Platform Requirements

### CR1 — Conflict Resolution
- Server is authoritative for progress data.
- \ecordStoryDone\ is idempotent (\operationKey\ deduplication, already exists).
- Offline completions carry client timestamps for conflict logging.
- Duplicate offline completions: keep only the latest per storyId per session.

### CR2 — Error Handling
- \QuotaExceededError\ (IndexedDB) must be caught and shown to user.
- Disk full (mobile) must show error with link to cache management.
- Corrupted cache entries must be detected (JSON parse failure) and re-fetched.
- Background sync failures must not crash the app.

### CR3 — Testing
- Unit tests: all cache CRUD operations.
- Integration tests: slow network, interrupted download, storage full.
- Manual test plan: 10 scenarios covering online/offline transitions.
