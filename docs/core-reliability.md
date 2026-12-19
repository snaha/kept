# Core reliability and integration boundaries

## State and ownership

- `runtime.ts` starts and stops audio, media-session handlers, scanning, discovery,
  preference synchronization and custom background loading. App owns its lifetime;
  Vite hot disposal also stops it. Importing a player module does not create audio
  elements or start subscriptions.
- `library.svelte.ts` publishes immutable catalog snapshots and a monotonic revision.
  Completed scans invalidate search/details even when the song count does not change.
- `browse-view.ts` contains pure filtering, ranking and order reconciliation.
  `browse-view.svelte.ts` commits ordering history outside derivation. Playback reads
  the registered browse getter synchronously; rendering does not copy its input into
  a shared `visible` field. Background updates retain surviving order and append new
  matches; explicit filtering/sorting establishes a new order.
- Each collection operation owns a loading token. New play intentions invalidate old
  play tokens, while independent Add operations keep their status. An Add captures
  the queue session and account at the click, so a delayed response cannot append to
  a replacement queue.
- Tracks, queue entries and collection occurrences have separate identities.
  `queueEntryId` belongs to the live queue row; `playbackOriginIndex` identifies the
  original album/playlist occurrence, including duplicate tracks. Reordering retains
  queue DOM/focus; replay allocates fresh live queue IDs.

## Search refresh

Each generation accumulates authoritative provider results independently. The prior
snapshot stays visible during a refresh. A same-query refresh reads through the
previously loaded offsets before pruning, preserving surviving result order. Album,
artist, track and playlist lanes remain separate. Failed lanes retain their last
successful snapshot, and obsolete generations cannot publish or clear new loading
state. Deleted files disappear after a successful refresh.

## Shared contracts and providers

`shared/music.ts` defines the catalog domain. `shared/contracts.d.ts` owns desktop,
profile and history DTOs; `shared/contracts.js` validates history and desktop request
boundaries. History writes declare schema version 1; unversioned legacy batches
remain supported. Packaging includes the shared validator module alongside the app resources.
The main process validates the trusted frame and request envelope; full queue/event validation runs once in the database worker, including for direct callers.

### Reading a collection

The two local adapters share `CatalogProvider<Client>`. In `frontend/src/lib/`,
`catalog-source.svelte.ts` selects the catalog for browsing. `local-catalog.ts`
reads the Subsonic server. `virtual-catalog.ts` uses the desktop bridge or the read-only LAN client,
keeps album anchors and track occurrences distinct, and registers asset playback
links with the resolver. Local playlists still come from the server. Both
adapters produce collections and tracks from [shared/music.ts](../shared/music.ts).

Installed providers enter through a separate bridge. [Desktop main](../desktop/main.js)
starts the adapters and registers their IPC operations. The [preload](../desktop/preload.js)
exposes Spotify on `window.musicSpotify` when enabled. Other enabled channels
named `provider-<id>` appear under `window.musicProviders[id]`. With no providers
neither global is exposed. [Provider registration](../frontend/src/lib/providers.svelte.ts)
reserves a Spotify entry even without its bridge. `installedProviders()` filters
out missing and removed bridges. `initProviders` subscribes to installed providers
and publishes their collections to the library. Grid and Queue consume domain
objects without handling credentials.

### Playing a saved plugin track

1. A plugin named `example` supplies a track with source `plugin:example`.
   The source, provider ID and catalog reference survive in a saved history
   context. [History validation](../shared/contracts.js) checks the shape and
   identity of these fields independently of which plugins are installed today.
2. [The player](../frontend/src/lib/player.svelte.ts) registers the local adapter
   and one remote adapter per registered provider with `PlaybackController`.
   On the playback host, `play` checks the selected row with `blocked` before
   replacing the queue. History replay first calls the same guard in
   `replayQueue` before changing play order. A missing plugin or unavailable
   track can prevent playback even when the row is still visible.
3. At module setup, `playbackFor` builds each remote adapter with
   `createProviderAdapter`. At play time the controller selects the existing
   adapter by source. Commands go to the provider bridge.
   If the plugin has been removed, rejecting the request before replacement
   preserves the current queue and playing track. Keep this guard when adding
   a source or changing history replay.

See [desktop bridge tests](../desktop/features.test.js),
[provider lifecycle tests](../frontend/src/lib/providers.svelte.test.ts) and
[playback tests](../frontend/src/lib/spotify-player.svelte.test.ts) for Spotify
bridge exposure, registration and Spotify handoffs. Check removed-plugin replay
separately. Try once after removing the plugin in the current session and
again after restarting without it. In each case start local playback, then
replay a saved entry for that plugin. Check that a provider availability
error opens Settings and leaves the track, queue and play order intact.

## Preferences and compatibility

Device storage uses guarded reads/writes with retryable failed writes. Malformed JSON
falls back without blocking playback. App presents persistence errors and a Retry
saving action. Persisted history remains separate from UI preferences.

The Vite syntax target is Chromium 111, Firefox 114 and Safari 16.4. Missing browser
DOM capabilities require runtime fallbacks: Settings focus checks support browsers
without checkVisibility, and queue menus support browsers without native popovers.
This does not establish physical-device or full cross-browser certification.

## PR review fixes

- A routine play writes once and updates durable counts after acknowledgement.
  Opening History, searching and paging refresh the requested window. A play
  that overtakes an active read preserves that request. Filtered history waits
  for the next read to include matching plays.
- Cover-color fingerprints use stable local artwork IDs, independent of auth salt
  and profile ports. External artwork URLs still invalidate when their URL changes.
- The Dig map previews pointer motion locally and publishes a filter on release.
  Keyboard and preset inputs remain immediate. Dragging does not rerank every frame.
- Artwork views share focus ownership, isolate the library with `inert`, respect
  nested dialogs and keep bottom playback controls available. Explicit opening
  replaces hot corners; closing restores the opener without scrolling.
- Late native play/pause events read the audio element’s current state, so a queued
  event cannot undo a newer transport intention.
- Queue moves/removals preserve surviving shuffle occurrences and the cursor.
  Removing the current occurrence follows its existing shuffled successor.
- The first native window shows before storage import. Import failures/timeouts
  preserve the old data and show a warning; later launches retry. Existing values
  and backgrounds take precedence over partial older imports.
- Startup retries close the HTTP server, terminate the history worker and stop the
  previous child before checking saved ports. Listening failures reject startup
  instead of reporting readiness; shutdown uses the same cleanup path.
- Trusted IPC permits query/hash changes within `app://music/`, while rejecting
  other documents, origins and subframes.

Keep provider interfaces and unavailable-source guards intact.

The history store retains observed entities and reserves space for future
metadata embeddings. Audio analysis already writes versioned vectors to
a separate, rebuildable feature store. See [storage ownership](listening-history.md#audio-vectors-live-separately)
and the [analysis design](kept/b1.md).

## Validation

Install both packages with `pnpm --dir frontend install` and
`pnpm --dir desktop install` before running the suites. Desktop integration tests
compile actual frontend rune modules through a frontend-owned compiler export;
they do not depend on an internal `node_modules` file layout.

`pnpm --dir frontend test:unit` runs browser component/rune tests through the actual
Svelte Vite plugin. Set `MUSIC_TEST_BROWSER` to a Chromium executable if needed; the
CI checks install Chromium through the Vitest browser provider's Playwright CLI.
This adds component tests rather than a second application end-to-end harness.

Keep `pnpm --dir desktop test` for SQLite, profiles, packaging and serial playback
checks. Keep `pnpm --dir frontend audit:regressions` for the existing synthetic
application journey at all four viewports. Agent screenshots require inspection;
interaction assertions alone are not visual approval. Native decoding, audible
output, real phone touch and measured frame rate need separate validation.
