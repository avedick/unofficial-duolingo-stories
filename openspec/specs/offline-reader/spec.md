# Offline Reader Specification

## Purpose

Integrates the IndexedDB story and audio cache into the native React StoryReader and audio player so the app remains fully functional when the network is unavailable.

## Requirements

### Requirement: Story data cached on online load
When the StoryReader loads story data from the Convex backend while online, the system SHALL save the story JSON to the IndexedDB `stories` store for later offline access.

#### Scenario: Online load triggers cache write
- **WHEN** the StoryReader receives `CachedStoryData` from `useQuery(api.storyRead.getStoryByLegacyId)` while `navigator.onLine === true`
- **THEN** the system SHALL call `StoryCacheDB.saveStory(storyId, data)` with the received data within 100ms

#### Scenario: Cache write failure does not break reading
- **WHEN** the IndexedDB `saveStory` call throws (quota exceeded, disk error)
- **THEN** the StoryReader SHALL continue rendering the story normally and the error SHALL be logged to console only

### Requirement: Story loads from cache when offline
When the Convex query returns `undefined` and `navigator.onLine === false`, the StoryReader SHALL load the story from the IndexedDB cache instead of showing a blank or error state.

#### Scenario: Offline fallback to cache
- **WHEN** `navigator.onLine === false` AND `useQuery` returns `undefined`
- **THEN** the system SHALL call `StoryCacheDB.getStory(storyId)` and render the cached `CachedStoryData`

#### Scenario: Offline with no cache shows informative message
- **WHEN** `navigator.onLine === false` AND the story is not in IndexedDB
- **THEN** the system SHALL render a "This story is not available offline. Download it when you are online." message with a link to the course list

#### Scenario: StoryReader shows cache indicator
- **WHEN** the story is served from IndexedDB cache
- **THEN** the StoryReader SHALL set the `isFromCache` flag on the return value of `useStoryCache`

### Requirement: Audio playback uses cached data when offline
The audio playback component (`useAudio`) SHALL resolve audio URLs through `AudioCache` first when offline, falling back to the network URL when the audio is not cached.

#### Scenario: Offline audio plays from cache
- **WHEN** `navigator.onLine === false` AND the audio URL exists in the IndexedDB `audio` store
- **THEN** the audio element's `src` SHALL be a `blob:` URL created from the cached `ArrayBuffer` and playback SHALL start normally

#### Scenario: Offline audio not cached shows silent fallback
- **WHEN** `navigator.onLine === false` AND the audio URL is NOT in the IndexedDB `audio` store
- **THEN** the audio play button SHALL be disabled with a visual indicator that audio is unavailable offline

#### Scenario: Online audio still uses network URL
- **WHEN** `navigator.onLine === true`
- **THEN** the audio element's `src` SHALL be the original network URL (existing behavior preserved)

### Requirement: Blob URLs cleaned up on unmount
The `AudioCache` SHALL revoke all created `blob:` URLs when the component unmounts to prevent memory leaks.

#### Scenario: Cleanup on component unmount
- **WHEN** the `useAudio` effect cleanup runs (StoryReader component unmounts)
- **THEN** all `URL.revokeObjectURL()` calls SHALL be made for every `blob:` URL created during the component's lifetime