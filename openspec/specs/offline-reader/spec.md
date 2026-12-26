# Offline Reader Specification

## Purpose

Integrates the IndexedDB story, progress, and audio cache with the React StoryReader, course overview, Service Worker navigation fallback (`OFFLINE_SHELL`), and authentication header so reading, audio playback, completion recording, and navigation remain functional offline.

## Requirements

### Requirement: Story data cached on online load
When `StoryReader` renders story data while online, the system SHALL save the story JSON (gzip-compressed when `CompressionStream` is supported) to the IndexedDB `stories` store for offline access.

#### Scenario: Online load triggers cache write
- **WHEN** `StoryReader` receives story data while `navigator.onLine === true`
- **THEN** `useStoryCache` SHALL call `StoryCacheDB.saveStory(storyId, data)`

#### Scenario: Cache write failure does not break reading
- **WHEN** `StoryCacheDB.saveStory` throws (quota exceeded or IndexedDB unavailable)
- **THEN** `StoryReader` SHALL continue rendering the story normally and log the error to console

### Requirement: Story and uncached route navigation work offline
When `navigator.onLine === false`, cached stories and precached pages (`/downloads`) SHALL render without network errors, and uncached routes (e.g. uncached `/story/:id` or `/faq`) SHALL render the Service Worker `OFFLINE_SHELL` (`You're offline`) with HTTP 200 instead of a browser network failure.

#### Scenario: Offline fallback to cached story data
- **WHEN** `navigator.onLine === false` AND a story is cached in IndexedDB / Service Worker
- **THEN** `StoryReader` (or `auto_play/story_wrapper` / `OFFLINE_SHELL`) SHALL render the cached story lines and allow recording offline completion even when Convex WebSocket auth is offline

#### Scenario: Uncached page or story shows offline shell
- **WHEN** `navigator.onLine === false` AND the user navigates to an uncached story or uncached page such as `/faq`
- **THEN** the Service Worker SHALL respond with HTTP 200 `OFFLINE_SHELL` displaying `"You're offline"` and links to `/downloads` and `/`

#### Scenario: Header offline indicator persists across offline route transitions
- **WHEN** `navigator.onLine === false` AND the user navigates to `/downloads`
- **THEN** `OfflineIndicator` in the site header SHALL remain visible with `aria-label="You are offline"`

### Requirement: Audio playback uses cached data when offline
The audio playback hook (`useAudio`) and `StoryAutoPlay` SHALL resolve relative Vercel Blob keys and full URLs through IndexedDB (`AudioCache` / `StoryCacheDB`) when offline, falling back to Service Worker `audio-v8` cache or network URLs. Story reader controls (`CheckButton`, `StoryFooter`, `StoryHeaderProgress`) SHALL render inline vector SVG icons without lazy external CloudFront sprite requests.

#### Scenario: Offline audio plays from cache
- **WHEN** `navigator.onLine === false` AND the audio track exists in IndexedDB `audio` store
- **THEN** `useAudio` SHALL assign a `blob:` URL created from the cached `ArrayBuffer` to the `<audio>` element and start playback

#### Scenario: Online audio uses network URL
- **WHEN** `navigator.onLine === true`
- **THEN** `useAudio` SHALL play from the canonical network URL while Service Worker caches audio via `staleWhileRevalidate`

### Requirement: Blob URLs cleaned up on unmount
`AudioCache.cleanup()` SHALL revoke all created `blob:` URLs when `StoryReader` unmounts to prevent memory leaks.

#### Scenario: Cleanup on component unmount
- **WHEN** `StoryReader` unmounts
- **THEN** `getAudioCache().cleanup()` SHALL call `URL.revokeObjectURL()` for every cached `blob:` URL

### Requirement: Resilient session and login controls across online/offline transitions
The header authentication controls (`LoggedInButtonWrappedClient`, `LogInButton`, `LoginOptions`) SHALL remain responsive across online/offline toggles and cached session states.

#### Scenario: Login button responds offline and after reconnect
- **WHEN** an unauthenticated user clicks `Log in` while offline, then reconnects and clicks `Log in` again
- **THEN** the offline click SHALL display an immediate offline status notice without wedging navigation, and the online click SHALL reconcile session state or navigate to `/auth/signin`
