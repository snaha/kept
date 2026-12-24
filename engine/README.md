For an original Raspberry Pi Model B, see the [Pi 1 build, network setup and board measurements](pi-one.md).

# Kept standalone player for Raspberry Pi

Download the **pi-arm64** or **pi-armv6** archive from the
[latest stable release](https://github.com/snaha/kept/releases/latest).
Follow the [setup guide](pi/README.md) to try it or install the user service.

The standalone Pi workflow builds both packages on a native ARM64 runner.
It tests the extracted 32-bit build with QEMU's ARM1176 CPU and Raspberry
Pi OS Bookworm libraries. Refresh the package paths and SHA-256 values in
`pi/bookworm.sha256` from the signed Raspbian Bookworm main armhf index
when updating the toolchain. Both checks use a synthetic FLAC and test clock.
Real ALSA output and service startup still need a device check.

Kept runs its own player, library and SQLite database on the Pi. The existing Svelte frontend controls playback from a browser on the same device. **Closing every tab leaves the engine playing.** Reopening the player reconnects to the current queue. The [desktop packages](../desktop/README.md#desktop-engines) run Rust with a private snapshot of the Kept catalog. The standalone player below scans its own folders.

The desktop feature includes mono and stereo Ogg Opus decoding. Standalone builds
omit this decoder by default to keep the Pi footprint small. Add `--features opus`
to a Cargo build to opt in. The separate `desktop` feature also enables the Linux
inventory and private catalog pipe. The standalone player does not need these.

## Run on a 64-bit Pi

Use a 64-bit Raspberry Pi OS installation with the ALSA runtime (libasound.so.2) and a working default output for the logged-in user. Start from the directory containing the archive.

```sh
tar -xzf kept-aarch64-unknown-linux-gnu.tar.gz
cd kept-aarch64-unknown-linux-gnu
./start.sh "$HOME/Music"
```

Open [the local player](http://127.0.0.1:4546). In the existing **Navidrome URL** field enter **http://127.0.0.1:4546**. Sign in as **admin** with the generated password printed by the launcher. Start a multi-track album. Close the browser while listening and reopen it after the first track finishes. The player should show the next track and its current position. This build requires no Navidrome, Electron, Node or network connection.

**Keep the launcher running.** Ctrl+C or closing its terminal can stop the engine. A full restart restores the selected queue occurrence, order and volume, paused at the start of the selected track. It never autoplays on boot. A fresh password is generated at launch, so update the saved login after a restart. No startup service is installed.

- The launcher sets KEPT_AUDIO=native. Rodio decodes on the Pi and opens the default system audio output on demand. On Linux this uses ALSA, which can route through PipeWire according to system configuration. Select your normal output before starting playback. If the device is unavailable the player reports an error. It will not silently start a second player in the browser.
- For the previous browser-owned playback behavior run `KEPT_AUDIO=browser ./start.sh "$HOME/Music"`. The raw executable defaults to browser mode so existing automation stays compatible. KEPT_AUDIO=test-clock is a silent test sink only.
- SQLite files are kept under `$XDG_DATA_HOME/kept-engine` or `$HOME/.local/share/kept-engine`, separately for each canonical music root. Set ND_DATAFOLDER to override the data directory. Keep it private and outside the music tree. Back up the directory with the engine stopped. It contains library metadata, queue IDs and volume, no music files. The engine revisits the directory on startup and on startScan, reusing cached tags by relative path, byte length and modification time. A successful scan prunes deleted records. Folder read failures leave the last published snapshot intact. Files changed without altering either size or timestamp can remain stale.
- The server binds to IPv4 loopback only. Keep it local. It implements Subsonic token and password conventions, serves original files and has no TLS or multi-user access controls. Use only a trusted folder whose contents are not controlled by another user. The browser remembers credentials on this origin. To change port set ND_PORT. To supply a stable password set ND_DEVAUTOCREATEADMINPASSWORD to a dedicated random ASCII value.

## Scope

- One folder tree, no symlinks. For removable media, choose the drive itself as the music root. Unix scans check that the root is still the same directory before updating the cache. Nested mounts and drives already absent when a scan starts are outside that check. Inaccessible children are skipped. Retry the scan after moving files if a refresh fails. Unparseable media is skipped. Restart to pick up changes if the client doesn't offer a scan button.
- Reads MP3, FLAC, M4A, Ogg, Opus and WAV metadata with Lofty. Codec support depends on the selected decoder. Albums use directory and album tag, track IDs use relative paths. Moving a file changes its ID.
- Paged album list, album detail, track ordering, text search, external folder artwork and seekable byte ranges. One worker prepares JPEG and non-interlaced PNG previews after a scan. Sized requests reuse them. Unsized requests still return original artwork. See [Pi artwork preparation](pi-one.md#preparing-artwork-off-the-pi) for large imports.
- The native player supports sequential, shuffled and random play, append, move, remove, jump, pause, next, previous, seek and volume. Repeated tracks have distinct queue IDs. The browser sends catalog IDs to the authenticated player endpoint. Only the engine resolves file paths. Queue snapshots refresh on revision changes, including across restarts. SQLite tracks volume and position in the queue separately to avoid rewriting the entire queue on each adjustment. All tabs control the same player.
- The player prepares the next decoder for gapless playback. Transitions depend on decoder and device readiness. A replacement queue skips unavailable neighbours and holds up to 10,000 tracks. If the selected track is unavailable, choose another track. After a failed advance, press Next to move past that recording.
- Standalone mode lacks exact position recovery across engine restarts, audio visualizer input, desktop plugins, automatic device failover, embedded artwork extraction, transcoding, desktop phone pairing, server playlists and server favorites. This is a read-only subset of the library API and a separate Kept transport API.

## Build and verify

Run from the repository root with pnpm, Rust 1.92 (tested), Node 22 and ffmpeg. Linux builds need pkg-config and libasound2-dev. SQLite is bundled. On the Pi or another ARM64 Linux host use the normal GNU Rust target. The older musl build is superseded because this version links to system ALSA. Cross-compiling requires a GNU-compatible target C compiler, linker and target ALSA development libraries.

```sh
pnpm --dir frontend install --frozen-lockfile
cargo test --locked --manifest-path engine/Cargo.toml
cargo build --locked --manifest-path engine/Cargo.toml
node --test frontend/tests/engine/standalone.mjs
engine/bundle.sh
```

The archive and extracted directory are under engine/target. The launcher accepts one folder. For direct binary use set ND_MUSICFOLDER, ND_DEVAUTOCREATEADMINPASSWORD, KEPT_AUDIO and KEPT_WEB (the built frontend directory). Without KEPT_WEB only the API is served.

For the comparison, follow the [ARM64 Docker prerequisites](../docs/testing.md#raspberry-pi-playback-simulation) and run

```sh
KEPT_PI_RUST_BIN="$PWD/engine/target/kept-aarch64-unknown-linux-gnu/kept-engine" pnpm --dir desktop test:pi
```

Without KEPT_PI_RUST_BIN the Navidrome-only gate is preserved. With it, each scenario runs against Navidrome, Rust with browser audio and Rust with a clocked decoder after browser exit. Only one server runs per container. See [measurements and limitations](native-benchmark.md).
