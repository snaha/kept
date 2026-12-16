# Contributing a library plugin

One installed module supplies both a music collection and its player. Kept handles the album wall, playlists, search results, queue, listening history and transport controls. A provider owns authorization, retrieval and playback. Multiple providers can be connected together. No changes to the Kept source tree or release build are required for another service.

## Try the example

Use a desktop build with the version 1 plugin loader. Find your profile with **Settings → Show data folder**. Quit that copy of Kept. From the repository root, set `KEPT_PROFILE` to that directory. The regular Mac profile is shown here.

```sh
export KEPT_PROFILE="$HOME/Library/Application Support/Kept"
node plugins/install.mjs install "$KEPT_PROFILE" tone-demo plugins/tone-demo/adapter.mjs
```

Restart and open **Settings → Online → Tone demo → Connect Tone demo**. Browse **Test tones**, open **Repeating tones** in Playlists or search for **Hz**. The first Play produces a quiet synthetic tone. Playback requires FFplay on the app's PATH or an absolute executable path in the app's `KEPT_FFPLAY` environment variable. Graphical Mac launches may have a different PATH from your shell. No streaming account is needed.

Sign out to hide the library and stop its playback. Other providers remain connected. Queue and history references survive. To remove the module, quit Kept, run the following command and reopen the same profile.

```sh
node plugins/install.mjs remove "$KEPT_PROFILE" tone-demo
```

Removal leaves provider data in place. Sign out before removal to clear credentials. Reinstalling updates the module on the next launch.

## Trust and packaging

**Review the code before installing.** Plugins execute in the desktop main process and can access files, the network, system credential APIs and child processes. They are unsandboxed. The SHA-256 marker detects inconsistent files. It cannot verify a publisher. The installer copies a module without executing it. Kept loads it at startup.

Publish a self-contained `adapter.mjs` in your own repository. Bundle dependencies into that file. Node built-ins are available through static `node:` imports. Relative imports and adjacent runtime assets cannot resolve from the verified in-memory module. The installer writes `adapters/<id>/adapter.mjs` and `enabled.sha256` under the profile. Use a unique lowercase kebab-case ID beginning with a letter, at most 48 characters. Kept reserves `local` and the existing `spotify` integration.

## Version 1

Copy [Tone demo](tone-demo/adapter.mjs) and implement the [typed contract](library-plugin.d.ts). Export a manifest such as `export const manifest = { apiVersion: 1, id: 'my-library', name: 'My Library' }` and a synchronous `createAdapter(context)` returning a service. Keep the ID stable across updates. It must match the installation folder.

- Use optional asynchronous `init()` for local setup. `status()`, `connect()` and `disconnect()` return a status. Call `context.onChange(status)` for changes outside those calls, including a revoked grant. Keep startup and module evaluation lightweight. Never perform synchronous network or long CPU work in the main process.
- Keep secrets out of the renderer, error messages, logs and Git. Create `context.directory` as needed, encrypt tokens with `context.safeStorage` and refuse insecure storage. Open only validated authorization URLs. Limit network access to connected accounts. Disconnect must invalidate pending requests, clear grants and release playback resources.
- `library({ kind, offset })` returns `{ collections }` for `albums` and `playlists`. For `album` and `playlist` the request also contains the provider's original `id`. Return `{ tracks }` in occurrence order, including repeats. Start at offset zero. Supply a strictly increasing integer `next` only when more pages exist. Use stable nonempty IDs and titles. Supply HTTPS covers only when permitted. Kept namespaces IDs and keeps provider content out of audio analysis.
- `command('play', trackId)`, `command('pause')`, `command('resume')` and `command('seek', seconds)` control playback. Resolve after the action takes effect. Keep pause under one second. A provider with device selection implements both `devices()` and `selectDevice(id)`, reports a selected device in status and returns the actual device ID from Play. Single-output plugins can omit these and return nothing from Play.
- `playback()` reports the current track ID, state, elapsed time and duration in seconds. Kept polls during playback, normally once per second. Return `undefined` when playback ends or `{ retryAfterMs }` when rate limited. Disable autonomous next-track playback where possible. Kept advances the queue.
- Optional `search(query)` returns matching tracks. Optional `open({kind, id})` opens a provider page for the collection. Kept shows the matching controls only when implemented.
- Observe `context.signal` and release workers, listeners, timers, sockets and child processes in `dispose()`. Shutdown gives providers two seconds together. Avoid sending a pause to a different device following a handoff.

## Check a contribution

Run the following type check for the example after installing frontend dependencies with pnpm.

```sh
pnpm --dir frontend exec tsc --ignoreConfig --allowJs --checkJs --noEmit --target es2023 --module nodenext --skipLibCheck --types node ../plugins/tone-demo/adapter.mjs
```

Use a temporary profile with two plugins. Verify equal raw IDs remain separate, repeated playlist entries retain their positions, play hands off without overlap, and sign-out during a delayed refresh hides only that provider. Check restart, failure, seek and cleanup. Use synthetic data for shared tests. Run `pnpm --dir desktop validate` for changes to Kept itself. Real provider access, licensing and device behavior need separate verification.
