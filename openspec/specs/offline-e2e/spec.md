# Offline E2E Tests Specification

## Purpose

Provides Playwright-based browser tests that validate the complete offline lifecycle: Service Worker registration, content download, offline reading and audio playback, automatic sync on reconnect, and absence of console errors.

## Requirements

### Requirement: Service Worker registers on page load
The test SHALL verify that the Service Worker registers successfully when the app home page loads.

#### Scenario: SW registration succeeds
- **WHEN** a Playwright browser navigates to the app root
- **THEN** the test SHALL assert that `navigator.serviceWorker.register` was called and the SW is active within 5 seconds

#### Scenario: No console errors during registration
- **WHEN** the SW registration process completes
- **THEN** the test SHALL assert zero `severe` console messages (no errors, no warnings)

### Requirement: Course and story download works
The test SHALL verify that the download buttons function correctly: tapping "Download course" prefetches story data and audio for all stories in the course.

#### Scenario: Download course completes successfully
- **WHEN** a Playwright browser navigates to a course page and clicks "Download course"
- **THEN** the test SHALL wait for the download to reach 100% and assert that the button text changes to "Course Downloaded"

#### Scenario: Story download completes individually
- **WHEN** a Playwright browser navigates to a course page and clicks "Download" on a single story card
- **THEN** the test SHALL wait for the download to complete and assert that the button text changes to "Downloaded"

#### Scenario: Download progress updates in real time
- **WHEN** a course download is in progress
- **THEN** the test SHALL observe the progress percentage increasing from 0% to 100% (at least 2 distinct values)

### Requirement: Offline reading works
The test SHALL verify that a cached story renders correctly when the browser is put in offline mode.

#### Scenario: Story renders from cache offline
- **WHEN** a Playwright browser has previously downloaded a story, then the network is disabled (`page.context().setOffline(true)`)
- **THEN** navigating to the story page SHALL render the story content (title, text lines, illustrations) without any visible error

#### Scenario: Uncached story shows offline message offline
- **WHEN** a Playwright browser has NOT downloaded a story and the network is disabled
- **THEN** navigating to the story page SHALL show the "not available offline" message

### Requirement: Audio plays from cache offline
The test SHALL verify that audio playback works when the browser is offline, using cached audio data.

#### Scenario: Offline audio plays without error
- **WHEN** a Playwright browser is offline AND has previously downloaded the story audio
- **THEN** clicking the play button on a story line SHALL start audio playback AND the browser console SHALL NOT contain audio-related errors

### Requirement: Automatic sync on reconnect
The test SHALL verify that completions made offline are automatically flushed to the server when connectivity is restored.

#### Scenario: Offline completion syncs on reconnect
- **WHEN** a Playwright browser completes a story offline (the pending queue has an entry), then the network is re-enabled (`page.context().setOffline(false)`)
- **THEN** the test SHALL assert that the pending queue count drops to zero within 10 seconds

#### Scenario: No duplicate entries after sync
- **WHEN** the same story was completed twice offline before reconnecting
- **THEN** the server SHALL only receive one `recordStoryDone` call (deduplication verified by counting expected mutation invocations)

### Requirement: No JavaScript console errors
The test SHALL assert that the full offline lifecycle produces zero console errors or unhandled rejections.

#### Scenario: Zero console errors in full lifecycle
- **WHEN** a Playwright browser goes through the full cycle: register SW → download course → go offline → read story → play audio → complete story → go online → verify sync
- **THEN** the test SHALL collect all console messages across the entire test and assert zero entries with `type === "error"` or `type === "exception"`