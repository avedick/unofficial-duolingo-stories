# Offline Resilience Specification

## Purpose

Improves the robustness of offline downloads and storage through transparent gzip compression, configurable network timeouts, and incremental download resumption.

## Requirements

### Requirement: Data compression for stored content
The system SHALL compress story JSON and other cacheable text payloads using gzip before writing to IndexedDB, and decompress on read. The compression SHALL be transparent to all callers.

#### Scenario: Compressed data is smaller than uncompressed
- **WHEN** a story JSON payload is saved via `StoryCacheDB.saveStory()`
- **THEN** the compressed size in IndexedDB SHALL be measurably smaller than the uncompressed JSON and the decompressed data SHALL match the original byte-for-byte

#### Scenario: Read path decompresses transparently
- **WHEN** `StoryCacheDB.getStory()` retrieves a compressed entry
- **THEN** the caller SHALL receive the fully decompressed `CachedStoryData` without any additional API surface

#### Scenario: Fallback when CompressionStream is unavailable
- **WHEN** the runtime does not support `CompressionStream` (e.g., older browsers, Node.js < 21)
- **THEN** the system SHALL store data uncompressed and log a single warning at first fallback

#### Scenario: Already-compressed audio is not re-compressed
- **WHEN** caching audio blobs (MP3, already a compressed format)
- **THEN** the system SHALL NOT apply gzip compression — only text payloads (story JSON) are compressed

### Requirement: Configurable download timeout
The download manager SHALL support a configurable per-request timeout so that downloads do not hang indefinitely on slow or broken connections.

#### Scenario: Timeout aborts slow download
- **WHEN** an audio download takes longer than the configured timeout (default: 30 seconds)
- **THEN** the download SHALL be aborted, the error SHALL be surfaced to the user as "Download timed out — check your connection", and the partially downloaded item SHALL NOT be saved to cache

#### Scenario: Timeout is configurable
- **WHEN** `DownloadButton` or `DownloadCourseButton` is invoked
- **THEN** the caller SHALL be able to pass a `timeoutMs` option (default 30000) which sets the `AbortSignal.timeout()` value

#### Scenario: No timeout when signal is not provided
- **WHEN** no `timeoutMs` is specified
- **THEN** the system SHALL use the 30-second default fallback

### Requirement: Download resume skips already-cached assets
When a course download is interrupted and retried, the system SHALL skip audio and illustration URLs that are already present in the IndexedDB cache.

#### Scenario: Retry skips cached audio
- **WHEN** `DownloadCourseButton` downloads a course that previously failed mid-way AND some audio URLs are already in the IndexedDB `audio` store
- **THEN** the system SHALL NOT re-fetch those URLs and SHALL count them as already completed in the progress indicator

#### Scenario: Retry re-fetches partially cached story
- **WHEN** `DownloadCourseButton` retries a course AND a story's JSON is cached but some of its audio is missing
- **THEN** the system SHALL skip the story JSON download and SHALL fetch only the missing audio URLs

#### Scenario: No resume on explicit re-download
- **WHEN** the user explicitly removes a course and re-downloads it
- **THEN** the system SHALL download all assets fresh, ignoring any residual cache entries