# Offline Sync Specification

## Purpose

Provides Convex-backed device registration, sync checkpoint recording, and delta-invalidation queries so the server and client keep cached offline story content and completion progress consistent across reconnects and multiple devices.

## Requirements

### Requirement: Device registration
The system SHALL allow a browser or mobile client to register itself as a known device for offline sync purposes. A registered device stores its identity, optional authenticated user association, user agent, storage schema version, and last-sync timestamp on the server.

#### Scenario: Device registers when online
- **WHEN** an online client mounts `OfflineIndicator` (or falls back from `recordSyncCheckpoint` after a queue flush)
- **THEN** the system SHALL call `registerDevice` mutation with `{ deviceId, userId, userAgent, storageVersion }` and the server SHALL upsert a row in `user_devices` with `lastSyncAt = Date.now()`

#### Scenario: Device re-registration updates timestamp
- **WHEN** an already-registered device calls `registerDevice`
- **THEN** the server SHALL update `userId`, `userAgent`, `storageVersion`, and `lastSyncAt` to the current time

### Requirement: Sync checkpoint recording and automatic reconnect retry
The system SHALL record a checkpoint every time an offline client successfully flushes its pending queue, latch resync triggers arriving while delta sync is in flight, serialize flushes across tabs via Web Locks when available, and schedule automatic exponential backoff retries (`1s`, `2s`, `4s`, `8s`) when an initial post-reconnect mutation fails before the Convex WebSocket finishes reconnecting.

#### Scenario: Checkpoint recorded after queue flush
- **WHEN** `flushPendingQueue` completes with at least one flushed operation
- **THEN** the client SHALL call `recordSyncCheckpoint` mutation with `{ deviceId }` (falling back to `registerDevice` if the device row does not yet exist)

### Requirement: Delta sync query
The system SHALL expose a bounded query `getDeltaSince({ since, storyIds?, limit? })` that returns modified, deleted, or unpublished stories after `since`, enabling the client to refresh or evict stale entries in IndexedDB without unbounded table scans.

#### Scenario: Delta returns stories modified after timestamp
- **WHEN** `getDeltaSince` is called with `since` (and optionally the client's cached `storyIds`)
- **THEN** the server SHALL return `{ storyId, lastModified, isDeleted }` entries for stories whose metadata (`change_date`, `date`, `date_published`, `_creationTime`) or `story_public_content.lastUpdated` exceeds `since`

#### Scenario: Delta returns empty when nothing changed
- **WHEN** `getDeltaSince` is called with a `since` timestamp and no matching story or public content has been modified since then
- **THEN** the query SHALL return an empty array

#### Scenario: Delta respects story deletion and visibility
- **WHEN** `getDeltaSince` checks a story that was deleted (`deleted: true`), unpublished (`public: false`), or no longer exists in `stories`
- **THEN** the story SHALL be returned with `isDeleted: true` so the client removes it from IndexedDB

### Requirement: user_devices table structure and offline content tracking
The `user_devices` table SHALL exist in the Convex schema with fields: `deviceId` (string, indexed via `by_device_id`), `userId` (optional string, indexed via `by_user_id`), `userAgent` (string), `lastSyncAt` (number, epoch ms), `createdAt` (number, epoch ms), `storageVersion` (number), `syncVersion` (optional number), `cachedStoryIds` (optional array of numbers), `cachedCourseShorts` (optional array of strings), and `cachedTotalBytes` (optional number).

#### Scenario: Device content inventory synced and queried by user
- **WHEN** a client downloads or removes offline stories and calls `syncDeviceOfflineContent`
- **THEN** the server SHALL store the normalized `cachedStoryIds`, `cachedCourseShorts`, and `cachedTotalBytes`, increment `syncVersion`, and return the user's devices via `getUserDevices` using the `by_user_id` index

### Requirement: Conflict resolution, version checking, and idempotent completion sync
When one or multiple devices sync offline story completions or device inventories, mutations (`recordSyncCheckpoint`, `syncDeviceOfflineContent`, and `recordStoryDone`) SHALL check optional expected version numbers (`expectedSyncVersion` / `expectedVersion`), increment `syncVersion` / `story_done_state.version` on updates, clamp future client timestamps (`Math.min(time, Date.now())`), deduplicate identical `(legacyUserId, storyId, time)` completions, and advance `story_done_state.lastDoneAt` monotonically via `Math.max`.

#### Scenario: Duplicate completion handled idempotently
- **WHEN** `recordStoryDone` receives an already-recorded completion for the same user, story, and timestamp
- **THEN** the mutation SHALL return `{ inserted: false }` without creating a duplicate row in `story_done`
