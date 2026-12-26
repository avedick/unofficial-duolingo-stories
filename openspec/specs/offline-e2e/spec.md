# Offline E2E Tests Specification

## Purpose

Provides Playwright-based browser functional tests (`e2e/offline.spec.ts`) that validate Service Worker v8 registration, story and course downloads, offline reading, inline SVG controls, and audio playback, automatic pending-queue sync on reconnect (including rapid online/offline transitions), audit bug regressions (Bugs 1–3), and zero console errors.

## Requirements

### Requirement: Service Worker registers on page load
The test suite SHALL verify that Service Worker `/sw.js` registers and claims control of the page without console errors.

#### Scenario: SW registration succeeds with zero console errors
- **WHEN** a Playwright browser navigates to `/`
- **THEN** `navigator.serviceWorker.controller` SHALL become active and zero console `error`/`exception` messages SHALL occur

### Requirement: Course and story download works (including slow connections and resume)
The test suite SHALL verify course and individual story download buttons via real UI clicks, real-time progress bar updates on throttled/delayed connections (`page.route`), error alert display on failed MP3 downloads, and incremental resume skipping already-cached MP3s on `Retry`.

#### Scenario: Download course and individual story complete with progress bar and resume
- **WHEN** a Playwright browser opens a course page and clicks `Download` or `Download course` (including under simulated `page.route` latency or transient MP3 failure)
- **THEN** `[role="progressbar"]` SHALL appear, transient MP3 failures SHALL display `[role="alert"]` and resume without re-fetching cached MP3s on `Retry`, button state SHALL reach `"Course Downloaded"` / `"Downloaded"`, and IndexedDB `stories` count SHALL be `> 0`

### Requirement: Offline reading, audio, and uncached fallback work
The test suite SHALL verify cached story rendering (real dialogue text, interactive controls, and header `OfflineIndicator`), cached `blob:` audio playback via `<PlayAudio>` (`img[alt="speaker"]`), and `OFFLINE_SHELL` fallback on uncached stories and uncached routes (`/faq`) while offline.

#### Scenario: Cached story and audio work offline
- **WHEN** `context.setOffline(true)` is active for a downloaded story
- **THEN** navigating to `/story/:id` SHALL render the reader `OfflineIndicator` and story dialogue text, and clicking `<img alt="speaker">` SHALL invoke `HTMLAudioElement.play()` with a cached `blob:` URL and zero console or `pageerror` exceptions

#### Scenario: Uncached story and uncached `/faq` show `OFFLINE_SHELL` (Bug 2 regression)
- **WHEN** `context.setOffline(true)` is active and the browser navigates to `/story/888888` or `/faq`
- **THEN** the response status SHALL be `200` and the page SHALL display `"You're offline"` with a link to `/downloads`

### Requirement: Header offline indicator and login button remain consistent (Bugs 1 & 3 regressions)
The test suite SHALL verify that `OfflineIndicator` stays visible on `/downloads` offline and `Log in` responds across online/offline transitions.

#### Scenario: OfflineIndicator remains visible on `/downloads` offline (Bug 1 regression)
- **WHEN** `context.setOffline(true)` is active and the browser navigates to `/downloads`
- **THEN** `[aria-label="You are offline"]` and the `Downloads` heading SHALL both be visible with zero console errors

#### Scenario: LOG IN button responds across online/offline transitions (Bug 3 regression)
- **WHEN** the user clicks `[data-cy="login-button"]` while offline, then reconnects and clicks `[data-cy="login-button"]` online
- **THEN** an offline `[role="status"]` message SHALL appear offline, clear upon reconnect, and navigate to `/auth/signin` online with zero console errors

### Requirement: Automatic deduplicated sync on reconnect with zero console errors
The test suite SHALL verify that offline completions queued in `pendingQueue` flush automatically and idempotently to Convex upon reconnect, with zero console errors across the full lifecycle.

#### Scenario: Offline completions drain to zero without duplicates on reconnect
- **WHEN** one or duplicate completions are enqueued while offline and `context.setOffline(false)` restores connectivity
- **THEN** `pendingQueue` count SHALL drain to `0` within 15 seconds with zero console errors
