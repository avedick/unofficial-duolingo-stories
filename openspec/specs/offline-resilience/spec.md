# Offline Resilience Specification

## Purpose

Improves the robustness of offline downloads and storage through space-saving gzip compression without duplicate uncompressed payloads, full Vercel Blob audio resolution, configurable network timeouts, quota auto-pruning, and incremental download resumption.

## Requirements

### Requirement: Data compression for stored content
The system SHALL compress story JSON payloads using gzip (`CompressionStream("gzip")`) before writing to IndexedDB without storing a duplicate uncompressed `data` copy on disk, and decompress transparently on read in both `StoryCacheDB` and Service Worker `OFFLINE_SHELL`.

#### Scenario: Compressed data omits duplicate JSON and reduces stored byte size
- **WHEN** a story JSON payload is saved via `StoryCacheDB.saveStory()` in a runtime with `CompressionStream`
- **THEN** only `compressedBytes` (`compressed: true`) SHALL be persisted on disk (`data` omitted in raw IndexedDB record), `size_bytes` SHALL be smaller than uncompressed JSON for typical stories, and `getStory()` / `listCachedStories()` SHALL return the hydrated `CachedStoryData`

#### Scenario: Fallback when CompressionStream is unavailable
- **WHEN** the runtime does not support `CompressionStream`
- **THEN** the system SHALL store `data` uncompressed (`compressed: false`) and log a single warning on first fallback

#### Scenario: Already-compressed audio is not re-compressed
- **WHEN** caching MP3/WAV audio `ArrayBuffer`s
- **THEN** the system SHALL store raw binary buffers in the `audio` object store without gzip re-compression

### Requirement: Complete audio extraction and URL resolution
The download manager SHALL extract audio URLs from top-level and nested story elements (`element.audio`, `line.content.audio`, `learningLanguageTitleContent.audio`, `question.audio`) and resolve relative Vercel Blob keys against `BLOB_PUBLIC_BASE`.

#### Scenario: Relative Vercel Blob audio URLs are resolved and cached
- **WHEN** `DownloadButton` or `DownloadCourseButton` downloads a story containing relative audio keys (e.g. `"audio/989/9a5413ae.mp3"`)
- **THEN** it SHALL fetch from `https://ptoqrnbx8ghuucmt.public.blob.vercel-storage.com/...` and cache the `ArrayBuffer` in IndexedDB

### Requirement: Configurable download timeout, reference-safe auto-pruning, and visible error reporting
The download manager SHALL enforce a configurable per-request timeout (default: 30 seconds), prune oldest stories when storage exceeds 80% while preserving audio referenced by remaining cached stories and updating course metadata, and render actionable error messages (`role="alert"`) on timeout, quota exhaustion, or network failure.

#### Scenario: Timeout aborts slow download
- **WHEN** a story or audio fetch exceeds `timeoutMs` (default 30000 ms)
- **THEN** the request SHALL abort with `"Download timed out — check your connection."` surfaced in UI with `Retry` and `Dismiss` actions

### Requirement: Download resume and safe cache clearing
When a story or course download is interrupted and retried, already-cached stories and audio tracks SHALL be skipped; clearing content cache on `/downloads` SHALL preserve unsynced `pendingQueue` and `progress` entries.

#### Scenario: Retry skips cached stories and audio
- **WHEN** `DownloadCourseButton` downloads or resumes a course using `storyIds`
- **THEN** already-cached stories and audio URLs SHALL NOT be re-fetched and `syncCourseMetadata` SHALL record the accurate `storyCount` and `totalSizeBytes`
