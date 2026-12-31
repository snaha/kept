<p align="center">
  <img src="frontend/public/app-icons/stamp.png" width="144" height="144" alt="Kept" title="Kept — local music player for macOS and Linux">
</p>

**Find the records you forgot you owned.** Kept is a local music player and library manager for macOS and Linux. Pick a mood, find albums that sound like a favorite, or recover the names behind a folder of poorly tagged tracks. All three work offline.

**[Download Kept](https://github.com/snaha/kept/releases/latest)** · [Install](#install) · [Quick start](#first-start) · [Dig](#dig) · [Local search](#local-search) · [Library cleanup](#library-cleanup) · [Compatibility](#compatibility) · [Changelog](CHANGELOG.md)

[![Dig with Focus time selected, a mood map, fine-tuning sliders and a mix of square album covers and round song discs](docs/screenshots/dig.webp)](docs/screenshots/dig.webp)

## Dig

**Looking for something quiet to work to?** Open **Dig** and pick **Focus time**. Drag the dot toward **Calm** or **Intense** to change the results. Slide **Mix** toward **Albums** for whole records or **Songs** for individual tracks.

- **Give neglected records a turn.** Choose **Never played in Kept** or **Last played over 6 months ago**. You can also browse albums added in the last 30 days or revisit albums whose titles or artist credits you just fixed.
- **Fine-tune the sound.** Steer between familiar and forgotten, acoustic and electric, or vocal and instrumental. Familiarity comes from your listening history. Kept estimates energy locally. Your own **Album preferences & Dig tags** take precedence, and songs inherit the mood of their album.
- **Start from a favorite.** Open an album’s **⋯ → More like this** to hear other artists with a similar sound. Kept analyzes short excerpts on your computer and slows that work during playback. You can play a match or queue it for later.

[![Blue Interval with five similar albums by other artists and buttons to play or queue each one](docs/screenshots/similar-albums.webp)](docs/screenshots/similar-albums.webp)

*Screenshots use a synthetic library and demo artwork.*

## Local search

| What you remember | Where to start |
| --- | --- |
| Part of a title or artist name | Press **/**, type in **Search music**, then press **Enter** to search the full catalog. The desktop index matches word beginnings and ignores case and accents. For example, `blue int` finds *Blue Interval*. |
| A genre or a year | Filter the album wall by typing a genre or year. Open **All music** to browse genres, favorites or albums tagged for Dig. |
| A song on a particular record | Open the cover and use **Search album**. For a library-wide search, narrow **All results** to **Songs**, **Albums**, **Artists** or **Playlists** where available. |
| A missing credit or cover | Open **Settings → Library → Manage library**. Combine a text search with **Filters → Missing information** to find songs that need attention. |

**Prefer to ask in words?** Try “Build a quiet queue from albums I rarely play.” Enable **Settings → Online → Assistant** and press **⌘J** or **Ctrl+J**. You can run an OpenAI-compatible model server locally with Ollama or use Anthropic with your own key. The selected server receives your prompt and tool results, including titles and artists. Audio stays on your computer. The assistant is optional.

## Library cleanup

**Kept repairs missing tags in its catalog and leaves your music files untouched.** Its [Rust title and artist recovery engine](desktop/README.md#offline-title-and-artist-recovery) checks filenames, track numbers, neighboring songs and a bundled MusicBrainz artist index. It can separate a title from a filename and propose a missing artist independently, without a network request.

[![Tidy up library recommends shortening a title to Signal and leaves the artist and spelling changes unchecked for review](docs/screenshots/tidy-up.webp)](docs/screenshots/tidy-up.webp)

By default, Kept applies recommended fixes after indexing and leaves uncertain changes for review. To review them first, turn off automatic filling under **Settings → Library → Library health**. In **Manage library**, open the status menu and choose **Tidy up library** to compare suggestions, audition a sample and apply only the fields you select. **History** lets you undo a field or an entire step.

## Compatibility

| What you use | How it works with Kept |
| --- | --- |
| Local folders and external drives | The standard desktop download includes the Rust player. Play FLAC, MP3, AAC, ALAC, WAV, Ogg Vorbis and mono or stereo Ogg Opus. No server or streaming account required. |
| Navidrome | The [browser client](frontend/README.md) connects to an existing Navidrome server through its Subsonic API. The separate [desktop compatibility build](desktop/README.md#desktop-engines) bundles Navidrome as a selectable engine. When switching to native, Kept can import Navidrome playlists if every track matches. Changes don’t sync back. |
| Phone or tablet | Scan **Share → Control** to drive the native desktop queue, or **Share → Library** to listen independently. Keep Kept running on a [trusted network](frontend/README.md#sharing). |
| Raspberry Pi | Use the Linux ARM64 desktop app or the [standalone player](engine/pi/README.md) for 32-bit and 64-bit Raspberry Pi OS. The standalone player keeps playing when you close the browser. |
| MusicBrainz and AcoustID | Optional online lookups can send metadata to MusicBrainz. With your own AcoustID key, Kept can send a fingerprint and duration for identification. Audio files stay local. |
| Other music services | [Library plugins](#library-plugins) can put connected playlists and local albums in the same queue. Spotify requires a separately installed adapter and Premium for playback. |

## Install

Open the [latest release](https://github.com/snaha/kept/releases/latest) and expand **Assets**. Choose the file for your computer.

| Computer | File |
| --- | --- |
| Mac with Apple Silicon (M1 or later) | [Mac disk image](#macos) ending in `-arm64.dmg` or `-arm64-not-notarized.dmg` |
| [Linux](#linux), 64-bit PC | `Kept-<version>.AppImage` or `kept-desktop_<version>_amd64.deb` |
| [Linux](#linux), 64-bit ARM desktop | `Kept-<version>-arm64.AppImage` or `kept-desktop_<version>_arm64.deb` |
| [Raspberry Pi OS](engine/pi/README.md), standalone | `pi-arm64.tar.gz` for 64-bit or `pi-armv6.tar.gz` for 32-bit |

Windows and Intel Macs are currently unsupported. The [standalone Pi player](engine/README.md) requires Raspberry Pi OS Bookworm or newer.

### macOS

Open the DMG, drag **Kept** into **Applications**, and open it there. Apple Music stays untouched.

To update, quit Kept with **Cmd+Q** and replace the app in Applications. If you’re upgrading from Music, keep the old app until you confirm your library opens in Kept.

#### Opening the app the first time

If the filename says **not-notarized**, read the release notes before opening it. For a build you trust, dismiss the “Apple could not verify” warning with **Done**, then choose **System Settings → Privacy & Security → Open Anyway** for Kept. See [Apple’s guidance](https://support.apple.com/en-us/102445).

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

## Updating Kept

Starting with 0.11.0, open **Settings → About → Check for updates** to see the latest stable version, up to four highlights since your version and the download for your installation. On a phone connected to a standalone Pi, the download matches the Pi. Transfer the archive to the Pi and follow the included README. Other web clients point you to the release page for the host. For earlier versions, start with [the latest release](https://github.com/snaha/kept/releases/latest).

Stable desktop packages and the standalone Pi interface check GitHub daily while open. Checks request public release information without sending your library or account details. Preferences and the last successful check are stored locally in the app or browser.

- **Recommended** shows a dot on Settings for a new major or minor version or a critical fix. Routine patches get grouped for a week.
- **Every release** shows the dot for each new stable version Kept finds.
- **Manual only** turns off background checks and reminders.

Open About to clear the dot. You can ask for a reminder in a week or skip that version. Downloads open in your browser when you choose them. Installation is always manual.

## First start

1. Open Kept. Kept selects your Music folder if available. Use **Change** to replace it or **Add another folder** to include another folder or an external drive. Kept scans files in place.
2. Choose **Open my library**. Covers appear as the scan progresses, so you can start listening while Kept indexes the rest. Choose **More options → Explore without music** if you want to look around before adding music.
3. Open a cover to see its tracks. Play the whole album, start at a particular song, or use **+ Queue** to line up a track for later.

Change the folders Kept scans in **Settings → Library**. Switch between the grid and Cover Flow in **Display → Layout**.

[![Kept’s album grid with Night Ferry playing and playback controls below the covers](docs/screenshots/library.webp)](docs/screenshots/library.webp)

| Browse with Cover Flow | Build a queue |
| --- | --- |
| [![Five album sleeves in Cover Flow with Blue Interval selected](docs/screenshots/cover-flow.webp)](docs/screenshots/cover-flow.webp) | [![Blue Interval track list with a Queue button beside each song](docs/screenshots/tracks.webp)](docs/screenshots/tracks.webp) |
| Flip through records, then open **Details** to see the tracks. | Use **+ Queue** to add a song without interrupting playback. |

To see connected playlists, switch **Albums** to **Playlists**. Open **All music** and choose a library under **Source**.

Open **Queue and history → Playback options → Shuffle queue** to shuffle the whole selection. Kept keeps the current track playing and prepares a small set of upcoming songs as you listen. Turn on **Avoid duplicate songs** to play a track only once even when several playlists contain it. Kept uses the track ID within each music source. A local recording and a Spotify copy count separately. **Random from the grid** follows the browsing view instead.

Keep Kept running while listening on a phone. The share link grants access to your library, and ordinary HTTP traffic on Wi-Fi is unencrypted. Keep the link private and use a trusted network or Tailscale. See [phone sharing](frontend/README.md#sharing).

### Keyboard shortcuts

Press **?** for the full list. While typing, keys enter text. Space activates a focused button.

| Key | Action |
| --- | --- |
| **/** | Search your library |
| **Space** | Play or pause |
| **L** | Find the playing album in the library |
| **Q** | Open or close the queue |
| **V** | Open or close the music visualizer |
| **Esc** | Close the current view or menu |

## Library plugins

Mix local albums and playlists from connected services in one queue. Each desktop plugin adds a music source and handles playback for that source. Kept provides the album wall, playlists, search, queue, history and player controls. You can connect several plugins at once. Each one can support different features, such as search, seeking or playback device selection.

**Plugins run with Kept’s permissions.** They can read files, access the network and start other programs. Install only code you trust.

### Connect a service

1. In a desktop build with **Settings → Plugins**, paste the plugin’s GitHub repository URL or `owner/repository`. Choose **Review**.
2. Check the repository and commit. Use **View code** to inspect that revision, then choose **Install**.
3. Choose **Restart Kept** when you’re ready to stop playback. Open **Settings → Online**, connect the service and select a playback device if prompted.

Public repositories work without a GitHub account. Private repositories use the computer’s existing GitHub CLI login with read access. Keep tokens out of the repository field.

For example, with a separately installed Spotify adapter, choose **Playlists**, open **All music** and select **Spotify** under **Source**. Choose **Kept** for local music or **All sources** to mix libraries again. Kept ships without the Spotify adapter or its service credentials.

If you used the earlier Spotify trial, the old feature flag no longer enables playback. Install a trusted Spotify adapter from **Settings → Plugins**, restart Kept and sign in under **Online** if prompted.

<details>
<summary>Update, disconnect or remove a plugin</summary>


- **Settings → Plugins → Check for updates** shows the latest commit on the repository’s default branch. Review the change and choose **Update**. Restart if prompted. Use **Restore** to roll back when a previous revision is available.
- **Settings → Online → Refresh library** checks the connected service for library changes. Plugins can allow Kept to cache metadata across restarts and check for changes in the background. The library cache contains no audio.
- **Sign out** hides that source’s collections and clears its library cache. Kept starts clearing the cache as soon as you request sign-out, even if the service fails to disconnect. Queue and history references can remain. Other libraries stay connected.
- **Disable** keeps the plugin installed. **Remove** in **Settings → Plugins** keeps your sign-in and unexpired cache for the same account. Select **Also clear cached library** during removal to discard it even while disabled. Sign out first to clear both the sign-in and the cache.

</details>

### Build a plugin

Start with the [plugin author guide](plugins/README.md), the [API v2 contract](plugins/library-plugin.d.ts) and the [Tone demo](plugins/tone-demo/). The example provides an album, a playlist with repeated tracks and a player. You can exercise it without a streaming account.

From a Kept checkout with Node.js 22.13+ and pnpm, run the offline kit against the example or a trusted plugin checkout.

```sh
pnpm validate-plugin
pnpm validate-plugin ../my-library
```

The kit executes the plugin and its test fixture on your computer. See [validation](plugins/README.md#check-a-contribution) and [publishing](plugins/README.md#publish-a-plugin) before sharing a repository.

## Preview builds

[Kept Preview downloads](https://github.com/snaha/kept/releases/tag/preview) always links to the most recent explicitly shared preview, starting with the first publication. Choose a download from the table for your computer. You can download it without a GitHub account.

Previews have their own library and preferences. Start fresh, copy an existing profile after quitting Kept, or continue a previous preview. **Settings → About** shows the active build and profile.

A portable download keeps profiles in an adjacent `Data` folder. Extract the whole archive and use **Open Kept.command** on Mac or **Open Kept.sh** on Linux. When upgrading, replace the app and launcher together and keep `Data`. Duplicate the complete folder to compare builds independently.

See [publishing previews](desktop/README.md#share-a-preview-with-github-actions) and [Mac signing](desktop/README.md#macos).

## Troubleshooting

If the steps below don’t help, [search existing issues](https://github.com/snaha/kept/issues) or [report a bug](https://github.com/snaha/kept/issues/new?template=bug-report.yml). Include your OS, build from **Settings → About** and steps to reproduce. Keep library names, file paths, QR codes and credentials private.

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

To explore the UI without adding music, use Node.js 22 with built-in SQLite and pnpm 11. From the repository root, run

```sh
pnpm --dir frontend install --frozen-lockfile
pnpm --dir desktop install --frozen-lockfile
pnpm --dir frontend audit:serve
```

Open [localhost on port 4178](http://127.0.0.1:4178). The [demo server](frontend/tests/agent/README.md) uses synthetic albums, repeated test artwork and silent audio. Stop it with **Ctrl+C**.

Run `pnpm --dir desktop validate` for the full automated build gate. The [testing guide](docs/testing.md) covers prerequisites, the synthetic library and manual device checks. Use synthetic data in contributions and keep real music, library metadata and credentials out of Git.
