# Kept library plugins

A plugin connects a library **and** plays its tracks. It lives in its own GitHub repository and installs into a desktop profile. Users can add it to an existing Kept build that supports API v2.

[Install a plugin](#install-and-manage-from-github) · [Build your first plugin](#build-your-first-plugin) · [API v2](#version-2) · [Caching](#shared-library-and-caching) · [Validation](#check-a-contribution) · [Publishing](#publish-a-plugin)

| Kept handles | Your plugin handles |
| --- | --- |
| Browsing, filtering and displaying search results | Authentication, catalog pages and optional track search |
| Queue order, shuffle, repeated entries and history | Starting, pausing, resuming and reporting playback |
| Cache isolation, expiration and sync scheduling | Permitted retention, page validators and track list revisions |
| Installation, updates and rollback | Provider-specific dependencies, credentials and resource cleanup |

## Install and manage from GitHub

In the desktop app, open **Settings → Plugins**, paste a GitHub repository URL or `owner/repository`, then choose **Review**. Public repositories work without a GitHub account. For a private repository, Kept uses the existing GitHub CLI login on this computer. The account needs read access. Never enter a token in the repository field.

Use **View code** to inspect the exact commit. Choose **Install** and confirm only if you trust the publisher and code. Choose **Restart Kept** when ready to stop playback, then connect the service in **Settings → Online**. Restarting applies changes across the profile. You can install plugins without rebuilding Kept.

- **Check for updates** compares the installed version to the latest commit on the default branch. Review and confirm each update. Disabled plugins remain disabled.
- **Restore** returns to the saved revision if an update fails. Confirm the previous commit and restart. The backup stays in this profile and is removed with the plugin.
- **Disable** keeps the plugin and its settings. **Enable** restores it on restart.
- **Remove** deletes the module and installation records. Sign out in **Online** first to clear credentials. Sign out alone to hide the collection while keeping the plugin available.
- For a local installation, review its repository and choose **Link**. Kept only links verified, byte-identical modules.

**Trust boundary.** Plugins run in Kept’s main process without a sandbox. They have access to files, the network, system credential APIs and child processes. The local SHA-256 marker detects inconsistent files. It cannot verify the publisher.

If the plugin appears under **Plugins** but is missing from **Online**, check that it is enabled, restart Kept and look for **Needs attention**. Restore a working revision if available. For a playback problem, open **Settings → Online → Playback diagnostics**. The last 50 events include timing, command generations and event names. Turn recording off to clear them.

## Build your first plugin

Start with [Tone demo](tone-demo/). It has no account or network dependencies. Its offline fixture replaces audio output with a fake process. From the root of a Kept checkout with Node.js 22.13+ and pnpm, try the example, then copy it into a new directory alongside Kept.

```sh
pnpm validate-plugin
mkdir ../my-library
cp plugins/tone-demo/kept-plugin.json plugins/tone-demo/adapter.mjs plugins/tone-demo/validation.mjs ../my-library/
pnpm validate-plugin ../my-library
```

| File | Purpose | Installed by Kept |
| --- | --- | --- |
| [kept-plugin.json](tone-demo/kept-plugin.json) | Declares the API version, stable ID and display name | Read during review |
| [adapter.mjs](tone-demo/adapter.mjs) | Exports the same manifest and a synchronous `createAdapter(context)` factory | Yes |
| [validation.mjs](tone-demo/validation.mjs) | Supplies a synthetic account and simulated playback for the kit | No |

1. Change the ID and name in both manifests. Choose a unique ID and keep it across releases. The example’s JSDoc type imports point into the Kept checkout. Adjust those paths if you type-check the copy.
2. Replace the example catalog and FFplay commands with your provider’s implementation. Keep authentication and playback state inside each adapter instance.
3. Adapt the fixture and rerun `pnpm validate-plugin ../my-library`. Try the plugin in an isolated desktop profile before publishing.

### Follow one playlist through Kept

The demo’s **Repeating tones** playlist illustrates the difference between a catalog ID and a position in a queue.

1. Kept requests `library({ kind: 'playlists', offset: 0 })`. The plugin returns the collection with ID `repeat`.
2. Opening it requests `library({ kind: 'playlist', id: 'repeat', offset: 0 })`. The track IDs are `330`, `440`, `330`, `440`, in that order.
3. Selecting the third entry sends `command('play', '330')`. Kept remembers which occurrence is playing. The adapter receives the original track ID.
4. The plugin reports progress in seconds through `playback()`. Kept chooses the successor when playback ends. A second plugin can use the same raw IDs without colliding.

## Version 2

Copy [Tone demo](tone-demo/adapter.mjs) and implement the [typed contract](library-plugin.d.ts). Export a manifest such as `export const manifest = { apiVersion: 2, id: 'my-library', name: 'My Library' }` and a synchronous `createAdapter(context)` returning a service. Keep the ID stable across updates. It must match the installation folder.

- Use optional asynchronous `init()` for local setup. `status()`, `connect()` and `disconnect()` return a status. Call `context.onChange(status)` for changes outside those calls, including a revoked grant. Keep startup and module evaluation lightweight. Never perform synchronous network or long CPU work in the main process.
- Keep secrets out of the renderer, error messages, logs and Git. Create `context.directory` as needed, encrypt tokens with `context.safeStorage` and refuse insecure storage. Open only validated authorization URLs. Limit network access to connected accounts. Disconnect must invalidate pending requests, clear grants and release playback resources.
- `library({ kind, offset })` returns `{ collections }` for `albums` and `playlists`. For `album` and `playlist` the request also contains the provider's original `id`. Return `{ tracks }` in occurrence order, including repeats. Start at offset zero. Supply a strictly increasing integer `next` only when more pages exist. For a library rate limit, throw an error with a positive `retryAfterMs` property. Use stable nonempty IDs and titles. Supply HTTPS covers only when permitted. For each song, put the largest available album image in `cover` and optional smaller versions of the same artwork in `coverVariants`. Kept can then match a playlist thumbnail to a larger rendition. Kept namespaces IDs and keeps provider content out of audio analysis.
- `command('play', trackId)`, `command('pause')`, `command('resume', seconds)` and `command('seek', seconds)` control playback. Play acknowledges acceptance. A matching playing observation confirms history. Resume must target the selected recording and use the supplied position when necessary. Keep pause under one second. A provider with device selection implements both `devices()` and `selectDevice(id)`, reports a selected device in status and returns the actual device ID from Play. Single-output plugins can omit these and return nothing from Play.
- Starting with Kept 0.11.2, Pause accepts an optional second argument. With `'explicit'`, reject an unverified pause so Kept can warn the listener. This includes switching to local playback. With `'replace'`, another provider or device is taking over. Leave unrelated playback alone and allow the handoff to proceed. Report actual command failures in either case. Older hosts omit the argument.
- `playback()` reports the current track ID, state, elapsed time and duration in seconds. Kept owns the local display clock and poll timer. Stable playback uses five seconds when visible and ten when hidden. The host checks rapidly after a command, on inconsistent replies, near track boundaries and when duration is unknown. Paused checks run every three seconds for 30 seconds, then every ten seconds. A hidden paused player slows to 30 seconds after two minutes and one minute after 15 minutes. After a seek, missing reports get a 15-second recovery window before a fresh device lookup. An unconfirmed seek position alone cannot turn missing state into a queue advance. Do not start a second polling loop. Return `undefined` when no playback state is available or `{ retryAfterMs }` when rate limited. Disable autonomous next-track playback where possible. Kept advances the queue.
- Set `capabilities.manualSearch` to offer live search only on explicit request. Optional `search(query, offset)` returns `{ tracks, next? }`. Advance by raw upstream rows even when filtering removes every track. Reject malformed pages. Declare a positive integer queryLimit and use retryAfterMs for cooldowns. Optional `open({kind, id})` opens a provider page for the collection. Kept shows the matching controls only when implemented.
- Observe `context.signal` and release workers, listeners, timers, sockets and child processes in `dispose()`. Shutdown gives providers two seconds together. Avoid sending a pause to a different device following a handoff.

### Playback sessions

Each Play creates a fresh session in preload. The main process discards superseded observations and rejects stale commands. The renderer reconciles observations, keeps queue order and writes history on first confirmation. Set `replace` to true only when Play replaces the previous track on the same device without an intervening Pause. Return `uncertain: true` for unverified identity mismatches. While checking, Kept can observe without reissuing Play. Implement `release()` to relinquish external ownership without sending transport commands. A later disposal must respect that release.

Library search also uses visible, complete track lists retained under the connected account's cache policy. Providers can opt into automatic track loading with pause and resume controls in Online settings. Other providers use manual batches. Discovery results alone never add library membership. Update the host and adapter together. Kept rejects API v1 modules.

### Declare capabilities

Set the optional service property `capabilities` on the object returned by `createAdapter`. API v2 defaults to `{ albums: true, playlists: true, seek: true, reportsEnd: false }`. Set unsupported features to false. At least one collection type is required. The host discovers device selection, search and external links from the implemented methods.

For device pickers, `devices(true)` requests a fresh list and `devices(false)` permits cached results. Always respect provider retry deadlines. Single-output services may omit device identity. Services with device selection must return the actual device ID on Play and in every playback snapshot. Always return seconds, including after a seek. For explicit completion, declare `reportsEnd: true` and return the current track with `playing: false, ended: true` until the host observes it. Otherwise Kept estimates completion using elapsed time and terminal state. A missing observation mid-song gets a bounded recheck. A successful command may take several polls to appear. Keep observations free of side effects and verify the device and track again before stopping playback on disposal.

### Add a setting

When `context.supportsSettings` is true, Kept can render native switches in the plugin’s Online settings. Include the full list in every status response and change event. For example, a plugin can return this field alongside `connected` and `account`.

```js
settings: [{
  type: 'toggle',
  key: 'hide-restricted',
  label: 'Hide unavailable albums',
  help: 'Keep albums with at least one playable track.',
  value: preferences.hideRestricted !== false,
}]
```

Implement `setSetting(key, value)` to validate the key and boolean, persist the choice in the plugin directory, then return the updated status. Reject failed writes and keep the previous value. Use `onChange` for changes made outside the switch. The offline kit flips each switch and restores it using the fixture.

Kept accepts up to 24 switches with unique lowercase kebab-case keys (48 characters), plain text labels (100 characters) and optional help (400 characters). Keep keys stable. Changes to the set of keys trigger a fresh listing request. Invalid declarations disable the plugin’s switches and show an error while preserving sign-out. Never put credentials in settings.

For visibility filters, attach `hiddenBy: 'hide-restricted'` to matching collections and return all rows regardless of the current value. Kept applies each switch to that plugin’s listing, including cached pages, without reloading or editing the playback queue. Missing or disabled switches leave rows visible. On older hosts you can filter before returning pages, keeping pagination offsets relative to the original provider response.

## Shared library and caching

Albums and playlists from connected plugins appear alongside Kept collections. **Filters → Source** lists Kept and each loaded plugin. Supply collection genres, release year, favorite state and added date when available. For playlist songs, include the raw album ID, disc and track numbers when known. Kept namespaces IDs by provider.

Return a stable unique account ID in connected status. Use an empty ID for anonymous sessions. The library cache is opt-in. Omit a limit or use zero to disable that kind of cache. Only choose `'persistent'` when the provider permits indefinite retention. Finite limits are maximum ages in milliseconds. Kept never downloads audio or artwork into this cache. It stores display metadata including artwork URLs.

```js
const HALF_HOUR = 1_800_000
const HOUR = 3_600_000
const capabilities = {
  cache: { collectionsMs: 'persistent', tracksMs: HOUR, syncIntervalMs: HALF_HOUR, maxSyncPages: 2 },
}
```

- Kept restores the last successful listing for the same profile, plugin and account. It checks for changes on startup, manual refresh and optionally at the configured interval (minimum one minute while visible and online). Sign-out clears the library cache. Removal keeps unexpired entries for the same account unless the user selects **Also clear cached library**. A quota response may schedule a retry before the regular polling interval. Expired entries are ignored and pruned on startup and periodically.
- A collection page can return an opaque `validator`. On the next request for that kind and offset, Kept supplies it to the plugin. Return `{ unchanged: true }` only if the entire page including pagination is still valid. Otherwise return the complete replacement page. A failed sync retains the previous complete listing.
- Supply a collection `revision` that changes on track edits, including reorders. When upgrading old listing pages without fetch timestamps, `legacyListingMaxMs` may declare the longest historical page lifetime so Kept can conservatively bound the original fetch date. A longer finite track policy applies to still-valid versioned lists and checkpoints from their original fetch time. Reading a list or confirming its revision never renews it. Completed versioned lists persist within the policy limits, up to 2,000 lists and 50,000 tracks per provider. Unversioned lists share a separate in-memory budget of the same size until refresh or `sessionTracksMs` (default ten minutes), whichever comes first, subject to the provider limit.
- Set `cache.indexIntervalMs` with `tracksMs` for automatic indexing while Kept is open. Kept reads one missing page at a time with a default minimum two-second interval, honors `retryAfterMs` and distinguishes exhausted quota via `error.code === 'quota'`. Keep deadlines in the adapter across restarts. Kept checkpoints unfinished versioned pages privately until the track deadline measured from the first page. Only a matching account and revision can resume them. The next position survives expiry as a number without song metadata.
- With automatic indexing, `fastIndexMs` enables an immediate first read, adaptive spacing (minimum 500 ms) and reuse of recent inventory checks across restarts. `playlistPageSize` helps prioritize lists that fit in a single request. `albumSyncMs` sets the album check interval. `savedSyncMs` adds a separate `saved` inventory returning playlists with distinct IDs. Their track pages use the normal `playlist` request. When supplied, `revision` scopes duplicate track requests to one version.
- Set `cache.renewalWindowMs` to spread replacement reads across the first 80% of the window before expiry. Missing lists take priority. Successful renewal pages are spaced one minute apart. The previous list remains searchable until replacement or expiry. Supply `albumPageSize`, `playlistPageSize` and `savedPageSize` for estimates of outstanding track requests. Report mutually exclusive `exclusions` counts per track page or complete bundled list. Omit counts when unknown.
- Return identifiable songs in order, including repeated occurrences. Set `unavailableReason` to `market`, `restricted` or `unavailable` to keep a song searchable with playback disabled. Include these songs in the track array only. Reserve `exclusions` for omitted rows, using `missing` for absent payloads. Kept compares the combined count with the reported total locally. A list made entirely of exclusions can be cached when its counts reconcile.
- Optional `status().usage` exposes local daily request counters (see `ApiUsage`). Count attempts at the network boundary. The optional breakdown includes state reads, commands, device cache hits, shared observations and throttling. These details overlap the totals. Session counters reset on plugin initialization. For `playback(purpose)`, attribute physical state reads to `sessionActiveReads` for `active` and `sessionIdleReads` for `idle` based on the state before polling. Count a shared request once under its initiating purpose. Include both in `sessionPlayback` alongside commands, verification reads and `control` checks. Kept calculates separate read rates after a minute of listening or paused time and shows control traffic separately. Status must be local and cheap because the settings panel periodically reads these counters.
- Collection reads share deadlines by kind unless the plugin supplies a separate `indexGroup`. Use stable groups for independent quota pools. Return error code `unavailable` for inaccessible collections. Set `maxSyncIntervalMs` to allow longer intervals after unchanged listings. A throttled listing retains its previous pages within their original lifetime while other kinds refresh.
- A collection may include `tracks: Song[]` only when the listing contains its entire track list. Without a revision, the included songs stay in memory for the session. Kept applies the track retention policy separately from the collection snapshot.
- For providers without automatic indexing, `maxSyncPages` opts into refreshing previously opened lists whose revisions changed. Kept fetches at most that many track pages per sync (hard cap ten). Larger lists reload on demand. Omit it to invalidate changed lists without fetching tracks. A partial list never enters the cache.

## Check a contribution

Run the following type check for the example after installing frontend dependencies with pnpm.

```sh
pnpm --dir frontend exec tsc --ignoreConfig --allowJs --checkJs --noEmit --target es2023 --module nodenext --skipLibCheck --types node ../plugins/tone-demo/adapter.mjs
```

### Run the offline kit

From the Kept repository root with Node 22.13+ and pnpm, run the reference plugin or pass your own checkout.

```sh
pnpm validate-plugin
pnpm validate-plugin ../my-library
```

Only run trusted code. The kit executes the module and test fixture as your user. The temporary profile and fake storage do not sandbox code or disable network access.

Keep a [validation.mjs](tone-demo/validation.mjs) beside your module. Export a synchronous `createFixture(context, module)` that calls `module.createAdapter` with fake network, authorization or audio dependencies. The fixture starts signed out and must never use real credentials or devices. Supply at least one nonempty collection of each enabled kind and a first song longer than two seconds. Make simulated device state immediate for the command checks. The kit loads the published bytes through Kept’s loader, checks both manifests, walks pages, plays, pauses, seeks when supported, resumes, disconnects and disposes. Shared host tests separately simulate delayed and missing replies with a fake clock. The fixture stays in the contributor repository and is never installed by Settings.

### Test the desktop integration

Use a desktop build with the version 2 plugin loader. Find your profile with **Settings → About → Show data folder**. Quit that copy of Kept. From the repository root, set `KEPT_PROFILE` to that directory. Use an isolated preview profile for development. Substitute its actual path below.

```sh
export KEPT_PROFILE="/path/to/your/preview-profile"
node plugins/install.mjs install "$KEPT_PROFILE" tone-demo plugins/tone-demo/adapter.mjs
```

Restart and open **Settings → Online → Tone demo → Connect Tone demo**. Browse **Test tones**, open **Repeating tones** in Playlists or search for **Hz**. The first Play produces a quiet synthetic tone. Playback requires FFplay on the app's PATH or an absolute executable path in the app's `KEPT_FFPLAY` environment variable. Graphical Mac launches may have a different PATH from your shell. No streaming account is needed.

Sign out to hide the library and stop its playback. Other providers remain connected. Queue and history references survive. To remove the module, quit Kept, run the following command and reopen the same profile.

```sh
node plugins/install.mjs remove "$KEPT_PROFILE" tone-demo
```

Removal leaves provider data in place. If Kept asks to reuse saved data during installation, check the repository carefully. A different plugin using the same ID could inherit saved credentials, cached collections and queue references. Sign out before removal to clear credentials. Reinstalling updates the module on the next launch.

Use a temporary profile with two plugins. Verify equal raw IDs remain separate, repeated playlist entries retain their positions, playback hands off without overlap, and sign-out during a delayed refresh hides only that provider. Check restart, failure, seek and cleanup. Real provider access, licensing and device behavior need separate verification.

For changes to Kept itself, run `pnpm --dir desktop validate`. See the [testing guide](../docs/testing.md) for setup.

## Publish a plugin

Put a self-contained `adapter.mjs` and a matching `kept-plugin.json` at the root of your repository’s default branch. Keep `validation.mjs` alongside them for contributors. Each file Kept downloads must fit within 1 MiB. A minimal manifest looks like this.

```json
{
  "apiVersion": 2,
  "id": "my-library",
  "name": "My Library"
}
```

Use a display name of at most 64 characters. Keep credentials and private library data out of both files. Kept downloads both files from the same commit. It runs no package manager or repository install scripts. Test installation from the repository in a clean profile, then publish a change and verify that **Check for updates** offers that revision.

Bundle dependencies into `adapter.mjs`. Node built-ins are available through static `node:` imports. Relative imports and adjacent runtime assets cannot resolve from the verified in-memory module. The installer writes `adapters/<id>/adapter.mjs` and `enabled.sha256` under the profile. Use a unique lowercase kebab-case ID beginning with a letter, at most 48 characters. Kept reserves `local` and the existing `spotify` integration.
