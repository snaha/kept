# Kept desktop with Tauri

This parked macOS and Linux experiment embeds the Svelte frontend and starts the standalone Rust engine on loopback. It uses a separate application data directory and one library folder at a time. Choose a folder on first launch. Kept remembers it and prompts again if the folder is unavailable. Use Settings → Library to scan for changes or choose another folder for the next launch. A command-line folder overrides the saved location for just that run. No Navidrome or Electron runtime is needed.

Install the repository's normal frontend and desktop build dependencies, Rust 1.92 and a native toolchain. On Linux install WebKitGTK 4.1, GTK 3, ALSA and the [Tauri build prerequisites](https://v2.tauri.app/start/prerequisites/). Keep the Cargo lockfile, including the matching Tauri macros. From the repository root run

```sh
pnpm --dir desktop/tauri install --frozen-lockfile
pnpm --dir desktop dev:tauri:app
```

The Mac build produces a locally signed `desktop/.local-app/tauri/Kept.app`. Linux produces `desktop/.local-app/kept-tauri-linux/kept`. Keep the Linux directory together. Build on each target architecture. The platform supplies WebKit, GTK on Linux, and the audio drivers. These are development packages with no updater or notarization.

### High refresh on macOS

For a local experiment on a high-refresh display run either command from the repository root. The previews use separate app names but share their respective standard app’s data. Close the other version before testing.

```sh
KEPT_HIGH_REFRESH=1 pnpm --dir desktop/tauri build
KEPT_HIGH_REFRESH=1 sh desktop/lite/build.sh
```

The `120` previews use a private [WebKit preference](https://github.com/WebKit/WebKit/blob/main/Source/WTF/Scripts/Preferences/UnifiedWebPreferences.yaml) on the player view only. Keep these out of distribution builds. Stock builds omit this code. The preview keeps WebKit defaults if no display advertises more than 60 Hz at startup, the feature is missing, or the executable is launched with `KEPT_HIGH_REFRESH=0`. WebKit and the system still decide frame cadence. Compare animation frame intervals and CPU while scrolling on the same display. Frame callbacks cannot verify physical presentation.

### Linux software rendering

Run `./kept` by default. If a driver produces a blank or unstable window, try `./kept --software`. This disables the DMA-BUF renderer and requests Mesa software rendering for this launch only. For Linux VMs using Mesa LLVMpipe, try `./kept-tauri-llvmpipe /absolute/music/folder` with the same arguments. It sets [Mesa’s rendering thread count](https://docs.mesa3d.org/envvars.html#envvar-LP_NUM_THREADS) to five unless already set. Driver selection stays with the system. Compare CPU and frame times on the target machine. The five-thread setting was measured in a ten-core ARM64 VM without a GPU. It does not imply a benefit on smaller machines or physical GPUs.

## Spotify

The Rust helper ships with every build. The Spotify plugin is optional. In Settings → Online, choose **Import plugin** and select `adapters/spotify/adapter.mjs` from a Kept profile where Spotify is already enabled. The adjacent `enabled.sha256` must match. Confirm only a plugin you trust, as it will have access to your Spotify session. Quit and reopen Kept, then sign in. The imported module takes precedence over a bundled copy. Import again to update it. An import copies code only and does not change the active playback session.

To preinstall Spotify in a private build, set `KEPT_SPOTIFY_PROFILE` to an absolute Kept profile directory with an enabled, trusted API v2 Spotify plugin when running the build command. Only the adapter module and integrity marker are copied from the profile. The Rust helper verifies and loads those same bytes in QuickJS. The app needs no installed Node runtime. Node and pnpm are still used at build time. The helper implements the imports used by the Spotify adapter, including file persistence, PKCE, browser sign-in, request cancellation and HTTP. It is not a general Node compatibility layer. The adapter must accept the native authorization callback in its second options argument. Test a new adapter version before packaging it. The checksum detects torn installations and does not authenticate a publisher. Respect the adapter's distribution terms.

On macOS the helper uses Keychain and system libcurl. Linux builds also need development packages for libcurl, D-Bus and a C compiler for QuickJS. Linux users need libcurl with HTTPS support, a running Secret Service and xdg-open. Credentials stay encrypted in the existing Tauri data directory. An unlock failure leaves the grant untouched and the app reports the error. Use **Settings → Online** to sign in separately, with the public Spotify client ID if requested, and select a playback device. The plugin handles OAuth, search, library paging and Spotify Connect. Credentials use a separate vault entry. No Electron sign-in or library database is imported. Spotify needs a supported Premium account and device.

For a supervised test without activating the browser, set `KEPT_SPOTIFY_LOGIN_PATH` to a fresh random 32-character hexadecimal value for one launch. Start sign-in, then open `http://127.0.0.1:8888/signin/<value>` in a browser on the same computer within 150 seconds. The helper redirects only the matching path to Spotify. Keep the link private. The normal browser launch resumes on the next launch without this variable.

After a clean signed-out startup check, Tauri releases the helper and remembers the returned status in memory. The first other operation starts it again and restores change notifications. Check that the kept-spotify child exits after startup, stays available during sign-in and connected playback, and exits when the app quits. A vault error must remain visible.

Launch the executable with `--local` to skip the provider and use Rust's persistent queue. With Spotify enabled, the existing Svelte player manages the mixed queue and Rust handles adjacent local tracks. The standalone Tauri mixed player subscribes to authenticated loopback playback updates every 150 ms. Seeking replaces that subscription. A stalled or unavailable event stream falls back to the existing state requests. The engine does not expose this stream to shared listeners. A provider handoff may have a gap. The mixed queue and listening history are scoped to the canonical music folder. On restart the app restores the queue, selected occurrence and shuffle order paused. Play starts the selected song from its beginning. Random mode restores the songs already drawn in normal order. Local artwork URLs are rebuilt for the new engine session. Queue snapshots use WebKit local storage and share its quota with history and preferences. Watch for the preference warning if a large queue cannot be saved. Quitting closes the engine and allows the adapter to release playback.

This version does not implement the Electron profile editor, advanced catalog editing, plugin manager, assistant, analysis workers or phone listener. Run `pnpm --dir desktop dev` for those features. Both apps keep separate settings, databases and sign-ins.

## Verification

Run the following checks after building the frontend.

```sh
pnpm --dir desktop/tauri test
cargo clippy --manifest-path desktop/tauri/provider/Cargo.toml --release --locked --all-targets -- -D warnings
cargo test --manifest-path desktop/tauri/Cargo.toml --release --locked
cargo clippy --manifest-path desktop/tauri/Cargo.toml --release --locked --all-targets -- -D warnings
KEPT_TEST_COMPAT=1 pnpm --dir desktop validate
```

On Linux, run `xvfb-run -a cargo test --manifest-path desktop/tauri/Cargo.toml --release --locked dialogs::cancel_first_launch -- --ignored --exact` with a timeout. This exercises the first-launch dialog before the GTK event loop starts.

For a comparison, use the same local synthetic fixture and a new preview profile, keeping associated data outside the repository. Record time to first album, total track count, native playback progress, scroll frame intervals and the RSS of the whole process group including WebKit helpers. Exclude initialization runs and rotate the launch order. Check that the signed-out Spotify panel still permits local play, then test a local → Spotify → local queue with a test device. Report emulation, null audio, mocked services and any missing device checks explicitly.

To verify persistence, queue local music, a Spotify track and a second occurrence of the first song. Choose shuffle and select the Spotify entry. Quit and reopen the same folder. Verify that playback stays paused, artwork loads and the selected entry and shuffle order survive. Press Play and check the return to native playback. Try a different folder and local-only mode to check isolation. Clear the mixed queue and reopen to verify that it stays empty.
