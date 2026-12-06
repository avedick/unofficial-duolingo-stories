# Offline Sync Specification

## Purpose

Provides Convex-backed device registration, sync checkpoint recording, and delta-invalidation queries so the server can efficiently determine which cached content is stale after an offline period.

## Requirements

### Requirement: Device registration
The system SHALL allow a browser or mobile client to register itself as a known device for offline sync purposes. A registered device stores its identity, user association, and last-sync timestamp on the server.

#### Scenario: Device registers on first download
- **WHEN** a client initiates its first story download (calls `DownloadButton` or `DownloadCourseButton`)
- **THEN** the system SHALL call `registerDevice` mutation with `{ deviceId, userAgent, lastSyncAt: Date.now() }` and the server SHALL upsert a row in `user_devices`

#### Scenario: Device re-registration updates timestamp
- **WHEN** an already-registered device calls `registerDevice`
- **THEN** the server SHALL update `lastSyncAt` to the current time and reset any stale-device flags

### Requirement: Sync checkpoint recording
The system SHALL record a checkpoint every time an offline client successfully flushes its pending queue, so the next delta query can start from the correct point.

#### Scenario: Checkpoint recorded after queue flush
- **WHEN** `flushPendingQueue` completes with at least one successful operation
- **THEN** the system SHALL call `recordSyncCheckpoint` mutation with `{ deviceId, lastSyncAt: Date.now() }`

### Requirement: Delta sync query
The system SHALL expose a query `getDeltaSince(lastSyncAt)` that returns all story content rows modified after the given timestamp, enabling the client to update its cache with minimal data transfer.

#### Scenario: Delta returns stories modified after timestamp
- **WHEN** `getDeltaSince` is called with a `lastSyncAt` timestamp
- **THEN** the server SHALL return all `story_public_content` rows where `lastUpdated > lastSyncAt`, including the story's `legacyId`, `lastModified`, and a boolean `isDeleted` flag for stories that were deleted

#### Scenario: Delta returns empty when nothing changed
- **WHEN** `getDeltaSince` is called with a `lastSyncAt` timestamp and no story content has been modified since then
- **THEN** the query SHALL return an empty array

#### Scenario: Delta respects story visibility
- **WHEN** `getDeltaSince` matches a story that is no longer public
- **THEN** the story SHALL be returned with `isDeleted: true` so the client can remove it from cache

### Requirement: user_devices table structure
The `user_devices` table SHALL exist in the Convex schema with the following fields: `deviceId` (string, primary key), `userId` (nullable, links to auth user), `userAgent` (string), `lastSyncAt` (number, epoch ms), `createdAt` (number), `storageVersion` (number, for future cache format migrations).

#### Scenario: Table schema validated
- **WHEN** `defineSchema` runs with the `user_devices` table
- **THEN** the schema SHALL validate that all required fields are present with correct types

### Requirement: Conflict resolution is last-write-wins
When multiple devices sync the same story completion, the server SHALL accept the last write based on `operationKey` (existing mechanism) and reject no duplicate entries.

#### Scenario: Duplicate completion rejected idempotently
- **WHEN** `recordStoryDone` receives a completion that already exists (same `operationKey`)
- **THEN** the mutation SHALL return `{ inserted: false }` and not create a duplicate row in `story_done`