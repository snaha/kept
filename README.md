<img src="frontend/public/icon-192.png" width="80" alt="">

# Kept

Kept is a desktop music player for macOS and Linux. Browse your records by cover, put a local album and a playlist from a connected service in the same queue, or let **Dig** help you choose what to hear next.

[Download Kept](https://github.com/snaha/kept/releases/latest) · [Changelog](CHANGELOG.md) · [First start](#first-start) · [Library plugins](#library-plugins) · [Build a plugin](plugins/README.md) · [Run from source](#building-from-source)

For a lightweight Raspberry Pi experiment, the [standalone Rust prototype](engine/README.md) plays on the Pi without Navidrome or Electron. The existing frontend controls it, and music continues when the browser closes.

## First start

1. Open Kept. Kept selects your Music folder if available. Use **Change** to replace it or **Add another folder** to include another folder or an external drive. Kept scans files in place.
2. Choose **Open my library**. Covers appear as the scan progresses, so you can start listening while Kept indexes the rest. Choose **More options → Explore without music** if you want to look around before adding music.
3. Open a cover to see its tracks. Play the whole album, start at a particular song, or use **+ Queue** to line up a track for later.

Kept plays local music with its built-in Rust engine. The optional [compatibility edition](desktop/README.md#desktop-engines) also includes Navidrome. Your local library works without a streaming account. Change the folders Kept scans in **Settings → Library**.

## Find something to play

| What you want to do | Where to go |
| --- | --- |
| Flip through records one at a time | Open the toolbar’s sliders menu and choose **Layout → Cover Flow**. Choose **Grid** to see the wall again. |
| Find a song when you only remember part of its name | Type in the library filter and press **Enter** to search beyond the covers on screen. |
| Narrow the choice by mood or energy | Open **Dig**. The results depend on the information available for each album. |
| See local and connected playlists together | Switch **Albums** to **Playlists**. Use **Filters → Source** to narrow the list to one library. |
| Pick up on a phone | Open **Share** on the desktop and scan the QR code on the same trusted network. |

Keep Kept running while listening on a phone. The share link grants access to your library, and ordinary HTTP traffic on Wi-Fi is unencrypted. Keep the link private and use a trusted network or Tailscale. See [phone sharing](frontend/README.md#sharing).

## Library plugins

A desktop plugin adds a music source and handles playback for that source. Kept provides the album wall, playlists, search, queue, history and player controls. You can connect several plugins at once. Each one can support different features, such as search, seeking or playback device selection.

**Plugins run with Kept’s permissions.** They can read files, access the network and start other programs. Install only code you trust.

### Connect a service

1. In a desktop build with **Settings → Plugins**, paste the plugin’s GitHub repository URL or `owner/repository`. Choose **Review**.
2. Check the repository and commit. Use **View code** to inspect that revision, then choose **Install**.
3. Choose **Restart Kept** when you’re ready to stop playback. Open **Settings → Online**, connect the service and select a playback device if prompted.

Public repositories work without a GitHub account. Private repositories use the computer’s existing GitHub CLI login with read access. Keep tokens out of the repository field.

For example, with a separately installed Spotify adapter, choose **Playlists** and open the sliders menu → **Filters → Source → Spotify**. Choose **Kept** for local music or **All sources** to mix libraries again. Kept ships without the Spotify adapter or its service credentials.

If you used the earlier Spotify trial, the old feature flag no longer enables playback. Install a trusted Spotify adapter from **Settings → Plugins**, restart Kept and sign in under **Online** if prompted.

### Update or disconnect

- **Settings → Plugins → Check for updates** shows the latest commit on the repository’s default branch. Review the change and choose **Update**. Restart if prompted. Use **Restore** to roll back when a previous revision is available.
- **Settings → Online → Refresh library** checks the connected service for library changes. Plugins can allow Kept to cache metadata across restarts and check for changes in the background. The library cache contains no audio.
- **Sign out** hides that source’s collections and clears its library cache. Kept starts clearing the cache as soon as you request sign-out, even if the service fails to disconnect. Queue and history references can remain. Other libraries stay connected.
- **Disable** keeps the plugin installed. **Remove** in **Settings → Plugins** keeps your sign-in and unexpired cache for the same account. Select **Also clear cached library** during removal to discard it even while disabled. Sign out first to clear both the sign-in and the cache.

### Build a plugin

Start with the [plugin author guide](plugins/README.md), the [API v2 contract](plugins/library-plugin.d.ts) and the [Tone demo](plugins/tone-demo/). The example provides an album, a playlist with repeated tracks and a player. You can exercise it without a streaming account.

From a Kept checkout with Node.js 22.13+ and pnpm, run the offline kit against the example or a trusted plugin checkout.

```sh
pnpm validate-plugin
pnpm validate-plugin ../my-library
```

The kit executes the plugin and its test fixture on your computer. See [validation](plugins/README.md#check-a-contribution) and [publishing](plugins/README.md#publish-a-plugin) before sharing a repository.

## Install

Download the file for your computer from the [latest release](https://github.com/snaha/kept/releases/latest).

| Computer | File |
| --- | --- |
| Mac with Apple Silicon (M1 or later) | `Kept-<version>-arm64.dmg` |
| Linux, 64-bit PC | `Kept-<version>.AppImage` or `kept-desktop_<version>_amd64.deb` |
| Linux, 64-bit ARM (including Raspberry Pi with a 64-bit system) | `Kept-<version>-arm64.AppImage` or `kept-desktop_<version>_arm64.deb` |

Windows and Intel Macs are currently unsupported.

### macOS

Open the DMG, drag **Kept** into **Applications**, and open it there. Apple Music stays untouched.

To update, quit Kept with **Cmd+Q** and replace the app in Applications. If you’re upgrading from Music, keep the old app until you confirm your library opens in Kept.

#### Opening the app the first time

Stable Mac releases require signing and notarization. Some previews are labelled **not notarized**. For a preview you trust, open it once, dismiss the verification warning, then choose **System Settings → Privacy & Security → Open Anyway** for Kept Preview. The DMG includes instructions. See [Apple’s guidance](https://support.apple.com/en-us/102445).

Keep Gatekeeper enabled. If macOS reports malware or a damaged download, stop and report the build version.

### Linux

For AppImage, make the file executable and launch it.

```sh
chmod +x Kept-*.AppImage
./Kept-*.AppImage
```

For Debian or Ubuntu, install the package for your architecture. On a 64-bit PC, use the following command. On ARM, replace `amd64` with `arm64`.

```sh
sudo apt install ./kept-desktop_*_amd64.deb
```

Use **Ctrl+Q** to quit.

## Preview builds

[Kept Preview downloads](https://github.com/snaha/kept/releases/tag/preview) always links to the most recent explicitly shared preview, starting with the first publication. Choose a download from the table for your computer. You can download it without a GitHub account.

Previews have their own library and preferences. Start fresh, copy an existing profile after quitting Kept, or continue a previous preview. **Settings → About** shows the active build and profile.

A portable download keeps profiles in an adjacent `Data` folder. Extract the whole archive and use **Open Kept.command** on Mac or **Open Kept.sh** on Linux. When upgrading, replace the app and launcher together and keep `Data`. Duplicate the complete folder to compare builds independently.

See [publishing previews](desktop/README.md#share-a-preview-with-github-actions) and [Mac signing](desktop/README.md#macos).

## Troubleshooting

**Some albums are missing.** Check the scan counter, the folders in **Settings → Library**, and whether external drives are mounted. Clear filters and select **All sources** if available. For a connected library, check **Settings → Online**.

**A plugin won’t install or update.** Check the repository URL and access to its default branch. The manifest and adapter must be at the repository root. For a private repository, check that GitHub CLI can read it. See the [plugin guide](plugins/README.md#install-and-manage-from-github).

**A phone can’t open the shared link.** Keep Kept running and connect both devices to the same network. Guest Wi-Fi may isolate devices. Allow incoming connections to Kept in the firewall. Reopen **Share** after a network change.

**The AppImage won’t start.** On Ubuntu 22.04, check for `libfuse2`. On 24.04 or later, check for `libfuse2t64`. You can also run `./Kept-*.AppImage --appimage-extract-and-run`.

**Playback skips on a Raspberry Pi.** Compare playback during a library import and after it finishes. The [Raspberry Pi playback guide](desktop/README.md#playback-on-raspberry-pi) explains how to check PipeWire errors and scheduling.

**Music engine stopped.** Quit every copy of Kept, including any still running in the Mac Dock, then reopen the app. If the problem persists, try a fresh profile and keep your existing data for troubleshooting.

**The visualizer stays black.** Check WebGL 2 support and update your graphics drivers.

**The window has no title bar.** Toggle **Native window frame** in **Settings → Appearance**.

### Where Kept stores data

Use **Settings → About → Show data folder** to locate the active profile. It can contain your index, history, preferences, credentials and installed plugins. Keep it private and back it up before changing it.

| System | Regular profile |
| --- | --- |
| macOS | `~/Library/Application Support/Kept` |
| Linux | `~/.config/Kept` |

Older versions used a folder named `Music`. Kept migrates its own data on startup. On macOS, Apple Music also uses the old location. Leave that folder intact.

## Building from source

Kept uses Electron, Svelte and Rust. See the [desktop setup](desktop/README.md) for native dependencies and packaging, or the [frontend setup](frontend/README.md) for running the browser UI against an existing server.

Run `pnpm --dir desktop validate` for the full automated build gate. The [testing guide](docs/testing.md) covers prerequisites, the synthetic library and manual device checks. Use synthetic data in contributions and keep real music, library metadata and credentials out of Git.
