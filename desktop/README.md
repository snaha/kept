# Kept desktop app

The Apple Silicon Mac and Linux desktop packages include **By sound**. See [how local indexing and Pi pairing work](../spikes/sound/library-study.md).

Electron shell that starts the bundled Rust player and shows the frontend in a
window with the OS's native frame (switchable to frameless under Settings → Appearance; the
window is rebuilt, since a frame can't be added to an open one). Choose **Open my library** to use the suggested Music folder or **Change** to pick a different one. Use **Add another folder** for additional locations. **More options** lets you start empty or copy an available profile. It creates an admin account with a
random password and logs the frontend in silently. Existing installations retain their library and preferences.
The host account is local to this computer. The separate phone listener accepts Library and Control credentials.
Ports are chosen on first run and reused. HTTP is intended for trusted home networks or Tailscale;
ordinary Wi-Fi traffic is unencrypted. See [phone sharing](../frontend/README.md#sharing).

    pnpm install            # Electron + electron-builder
    rustup target add wasm32-unknown-unknown  # with stable Rust, once per build toolchain
    pnpm build:titles       # also runs during tests, development and packaging
    pnpm navidrome          # optional for compatibility development
    pnpm ffmpeg             # builds the audio-only LGPL ffmpeg into bin/ (a C compiler and make; about a minute)
    pnpm models             # puts the OpenL3 sound model into models/ (KEPT_OPENL3_DIR, or python3 to export it)
    pnpm build:sound        # after ffmpeg, build the local CLAP bundle with Rust 1.92+ and Python 3.13
    pnpm build:engine       # Rust 1.88+ for this computer. Linux needs pkg-config and libasound2-dev
    pnpm build:frontend     # builds ../frontend into dist/
    pnpm dev                # runs the app from source
    pnpm dev:hot            # same, with the frontend hot-reloading from a Vite dev server
    pnpm dev:app            # macOS: prepare the repository-local app bundle
    pnpm dist               # all of the above, then AppImage and .deb into release/

### Offline title and artist recovery

In 0.9, add a folder and play from the wall as songs appear. Offline checks
and sound analysis wait until the player has the full catalog. A rescan
suspends this work without changing your pause preferences. The import summary
shows ready songs and albums, plus any skipped items or offline folders.
Analysis starts in the background. Choose **Got it** to see current progress.
In Manage library, open the status menu for History, Tidy up and activity controls.
The activity
bar shows indexing, offline checks and analysis. Expand it for controls or
minimize it while listening. Closing the review keeps the check running.
A paused check stays paused across restarts. Kept reuses saved results when
the album evidence, trusted credits, duration pack and matching policy agree.

After indexing, Kept automatically applies recommended offline title and artist
fixes to its own catalog. Original files stay untouched. **View changes** opens
**Manage library → History**. Undo a single field or use **Undo step** to
reverse title recovery or artist recovery for that run. Later edits stay in
place. The same undone proposals stay suppressed across rescans. Turn off
automatic filling under **Settings → Library → Library health** to review first.

**Library health** shows the last finished check of
available songs. Open a row to see its songs. A song with both a recommended
change and a change requiring review counts once under **Optional suggestions**.
A complete song has no outstanding title or artist gap detected by this check.
That does not confirm the spelling or recording identity.

In Manage library, **Tidy up library** checks available songs for missing
titles and artists. The summary counts songs and individual changes separately.
Filter by album or review group to compare current and proposed values.
Pause playback to audition a short local sample. Applying saves only the
checked fields in the current filter, across its pages, in one catalog
transaction. Undo from the result or **Manage library → History**.
In Dig, filter albums by recent additions, recent title or artist updates,
long breaks between plays or no plays in Kept. Recent updates includes
active catalog edits from the last 30 days. Pending changes are excluded.
Dismissals survive a new scan and can be restored. **Use allowed services**
starts a separate, optional lookup after confirmation.

Rescan older libraries with Kept Native to distinguish filename and folder
defaults from embedded tags. The scanner can retain a short matching lyric
heading as a spelling hint. A tagged copy or conflicting filenames on available
copies protect the recording. Hungarian spelling uses a bundled
[word list](title-recovery/data/NOTICE.md).

**Recommended** titles start checked. They use track numbering, album context,
a clear repeated filename pattern, or artist evidence. **Review** titles
start unchecked. These include uncertain splits, unresolved credits,
reversed order, residual video labels, spelling and encoding repairs.
These optional suggestions only change the catalog when selected and applied.

Artist recovery fills only missing credits. A recognized artist and title
pair in a clean filename can start checked. Weaker evidence, such as a
filename split corroborated by the existing title, needs review. When the
filename lacks an identifiable credit, the worker can leave the artist blank.
Accepting either field alone leaves the other available for review.

A second Rust pass checks tracks in the same album and folder. For an
album-based recommendation it requires the same trusted artist on at least
three distinct other titles, no conflicting credits, and an indexed match
for the existing title. Agreement alone stays unchecked. In mixed folders,
a unique indexed match to an artist independently recognized on at least
two other titles can appear for review only. These guesses never feed back
into the same pass or supply credits to the title parser.

Each review can use up to 20,000 artists credited on at least two available
songs, excluding missing and machine-suggested artists. This local index
lives only for the review. The Rust worker loads the bundled
[MusicBrainz index](title-recovery/data/NOTICE.md#offline-artist-recognition)
on demand. A name also seen as a song title needs stronger evidence.
A matched artist and title can support a split without identifying the
recording, edition or exact spelling. The index never supplies replacement text.

The worker uses only existing catalog data and bundled files. It reads no audio, sends no requests
and edits only the catalog. It considers available songs, checks each album
again before applying, and skips albums over 250 available songs to avoid
partial evidence. Confirmed and previously dismissed values retain the
catalog's usual protections.

The desktop builds ship `bin/title-recovery.wasm` with the worker on every
platform. No Rust installation or separate model is needed at runtime.
The cross-platform CI job runs the Rust tests and a synthetic SQLite review
through the built module on macOS, Windows and Linux.

#### Optional offline album index

Tidy up looks for `album-durations.sqlite` in the active profile shown by
**Settings → Show data folder**. No catalog download starts during a scan.
The optional installer runs separately, verifies SHA-256 checksums and
replaces the pack only after checking the new database. Close the current
review before replacing or removing it.

Build from the pinned [MusicBrainz tables](https://huggingface.co/datasets/tompipe/musicbrainz/tree/9357ae906ee193777b32f1c31ddb964d423b437f)
with Python 3.11+, DuckDB 1.5.1 and curl. Allow about 4 GB of downloads plus
temporary storage for sorting, the SQLite output and any previous pack.
Choose a cache directory outside the music folders. From the repository root:

```sh
python3 desktop/scripts/album-index.py "$PROFILE" --build "$CACHE"
```

For distribution, host the resulting data-only SQLite file and supply its
printed checksum separately. With a trusted pack URL and digest the installer
needs only Python and curl:

```sh
python3 desktop/scripts/album-index.py "$PROFILE" --url "$PACK_URL" --sha256 "$SHA256"
```

The title worker groups available songs by album, folder and disc. Rust
compares durations with a 1.5-second tolerance, requiring five distinct
lengths and at least five numbered or six unnumbered tracks. Groups of nine
or more may differ by one track. In unordered matches an ambiguous time
stays blank. The worker proposes only artist/title pairs shared across all
compatible editions, skips conflicts and shows the release name when it
agrees. These suggestions always start unchecked. A match does not establish
the exact master or recording ID. No media or library information is needed
to build or download the index.


### Desktop engines

The default desktop package ships only Kept Native on macOS Apple Silicon and Linux
x64 and ARM64. From a new profile, choose **Open my library** to scan local folders
or **More options → Explore without music** to start empty. All editions start exactly one music server.

| Build from the repository root | Standard | Compatibility |
| --- | --- | --- |
| macOS | `pnpm --dir desktop dist:mac` | `KEPT_EDITION=compat pnpm --dir desktop dist:mac` |
| Linux | `pnpm --dir desktop dist` | `KEPT_EDITION=compat pnpm --dir desktop dist` |

For a preview set `MUSIC_CHANNEL=preview`. Use a separate output directory or move
artifacts between builds because both editions share the same app identity.
The desktop workflow also offers a compatibility artifact on manual runs.
Tagged releases use the native build. For compatibility development run
`pnpm --dir desktop navidrome` then `KEPT_EDITION=compat pnpm --dir desktop dev`.

The compatibility edition respects a previous Navidrome selection. Choose
**Settings → Library → Music engine** to switch. Switching restarts Kept.
For the most complete transfer of server artwork, switch while the original
folders are connected and the old server has finished indexing.
The native edition rescans older profiles and uses the old database read-only
to recover complete playlists through known catalog links. It leaves the old
database intact. Pair phones again after switching engines. The queues are separate.

In Rust mode, use **Settings → Library → Scan for changes** after adding or removing files.
Folder changes and scans update the library during playback. An incomplete scan keeps existing
entries. Reconnect a missing drive and scan again. Edit, lock and undo metadata in Kept.
Without enabled library plugins, Rust owns the desktop queue and restores it paused.

Install or enable a library plugin in **Settings → Plugins**, restart Kept and connect
in **Settings → Online**. Both engines use the same profile's plugins and accounts.
With a plugin enabled, Kept manages one mixed queue. In Rust mode, the native mixer
plays consecutive local tracks and preloads the next decoder for gapless playback.
Reordering the queue updates the upcoming tracks without restarting the current one.
Spotify plays on the selected Spotify device. Switching providers can take time while
the previous player pauses and the next one starts. Disabling all library plugins and
restarting returns Rust to its separate native queue. Phone Control
follows the desktop player, while Library streams local music independently. The
standalone Pi player runs without the desktop plugin host.

Switching from Navidrome imports nonempty playlists when every song can be matched.
Repeated songs keep their positions. Kept retains the last complete copy if a playlist
disappears or becomes incomplete. Imports are one-way.
Under **Settings → Library → Local playlists**, save the current local queue, rename
or delete a list, or replace its contents with the queue. Rearrange tracks in the
queue first. These playlists are separate from imports. A queue containing provider
tracks cannot be saved as a local playlist.

Open **Share** and scan **Control** to drive the desktop player or **Library** for independent
playback on a phone. Keep Kept running. The Rust host account is restricted to loopback.
The phone listener serves the app and authenticated media on one port. Each QR code grants
a different permission and stays valid across restarts. Treat both codes as passwords.
**Settings → Library → Phone access → Disconnect all phones… → Disconnect and restart** revokes both links on every phone.
Use a trusted LAN or Tailscale. Ordinary HTTP does not encrypt credentials or music.

For isolated validation set `KEPT_LOOPBACK_ONLY=1` to keep all music and frontend listeners
on this computer. Use a disposable data directory with `--data-dir`.

`pnpm dev` also builds the frontend into the desktop output folder and builds the sandboxed preload bridge.

Normal Kept data lives in `~/.config/Kept` on Linux or `~/Library/Application Support/Kept` on macOS.
Older versions used `Music` and `Music Preview` (`desktop/profiles.js`). Apple Music also writes to
`~/Library/Application Support/Music` (`PlaybackSessions`), so the regular app moves only the entries it knows as its
own or Chromium's into `Kept.moving`, then renames that to `Kept`; an interrupted move resumes, a failed one is put
back, and a half-moved profile is neither opened nor offered for copying. A `Kept` folder only counts once it holds
Kept's data: an empty one, such as Electron makes for a launch that fails before picking a profile (a failed launch
now uses a throwaway folder instead), is renamed to `Kept.unused-<time>` and the move goes ahead. Unknown entries stay and are logged.
Music Preview is renamed whole. Nothing moves while a Kept has it open (versions before 0.6 have no lock: quit them
before updating), and each channel moves only its own folder. A window already open in the other channel keeps the
paths it started with until it is relaunched. Navidrome stores song paths relative to its music folder, so song IDs,
playlists and ratings survive the move.
The bundle IDs and the `app://music/` origin are intentionally retained after the Kept rename to preserve upgrades.
This includes Navidrome's database and `credentials.json`, `music.sqlite` listening history,
and Chromium storage. `profile.json` records the selected music folder and completed setup.
Create a new fresh profile from Settings instead of deleting an existing database. `Ctrl+Q` (`Cmd+Q` on macOS) quits.

## Library startup

Fresh native imports publish playable albums while indexing continues. After
the player accepts the final catalog, Kept checks titles and applies eligible
repairs. Sound analysis waits for the title check to finish, fail or be paused,
and queued metadata jobs take priority over sound jobs.

Kept skips sound analysis on Raspberry Pi and on systems with fewer than four
available logical CPUs or less than 4 GiB of RAM reported by the OS. Existing features and queued
work are retained. Kept updates album summaries from saved track data. The Sound
analysis settings show why analysis is unavailable.

Generated local covers are cached in the profile’s IndexedDB across launches.
The worker keeps up to 4,096 thumbnails and 256 large covers, evicting the
oldest saved images first. New titles and regenerated editions use separate
entries. Provider artwork stays in memory. If storage is unavailable, the
worker still draws the requested cover.

## Mac media keys

Kept publishes the active track to macOS Now Playing for local and Spotify Connect playback. Previous, Play/Pause, Next and supported seeks control the current Kept queue, including while its window is in the background. macOS decides which player receives media keys. If another app takes over, start playback in Kept again. Kept does not need Accessibility or Input Monitoring access.

On macOS, `pnpm build:preload` compiles the Node-API bridge with Xcode Command Line Tools and the headers from the Node installation. Other platforms and Mac builds without the bridge retain browser Media Session support.

## Playback on Raspberry Pi

In compatibility mode Kept disables Navidrome's square artwork precache on all platforms. The grid
requests original-aspect thumbnails, which use a separate cache entry.
On-demand resizing and caching stay enabled.

On Linux, a Raspberry Pi model in `/proc/device-tree/model` selects one local
artwork worker in bundled Navidrome and one background cover request in the
desktop grid. The Pi warms only the rows on screen and the buffer on either
side. Scrolling moves that window. Opening full search results stops new
grid warming requests. During a local audio stall the current request can finish.
Warming resumes on recovery, pause or playback failure. Visible tiles can still load.
Other devices and unreadable models keep Navidrome's normal worker settings
and the six-request grid pool. Browser clients keep their own normal pool.

On Pi, Kept also starts its bundled Navidrome with `GOMAXPROCS=1`. This lets
one thread execute Go code at a time across scans, cover resizing and serving
requests. Network and disk operations can still overlap. Imports may take
longer. The setting is local to the server process and its descendants.
Kept leaves the system and other platforms' Go settings alone.

On Linux, Kept uses /usr/bin/nice when available to start Navidrome at nice 5
or keep a lower existing priority. This covers initial artwork processing as
well as scans. The server also streams audio, so it still needs CPU during playback.

### Check for audio dropouts

1. Play a local track through the affected output. Run `pw-top` for one minute
   while you hear skips. Note how much the **ERR** counters increase for the
   player stream and the output device. Press **Ctrl+C** to quit. Existing errors
   can predate the test. If importing, repeat with the same track and output
   once the import finishes. For a repeatable comparison, use **Settings →
   Library → Advanced → Full rescan** before and after a change. A rescan may
   do less artwork processing than the first import.
2. While playing, run these read-only checks from the desktop user's terminal.

   ```sh
   ps -C navidrome -o pid,ni,comm
   pgrep -u "$(id -u)" -d, -x 'pipewire|pipewire-pulse|wireplumber' |
     xargs -r -I '{}' ps -L -p '{}' -o pid,tid,cls,rtprio,comm
   id -nG
   ulimit -r
   ```

   Check Navidrome's nice value in **NI**. The second command
   lists threads for the current user's running audio services. If it prints
   nothing, check which audio server the session uses. Look for data-loop threads
   with class **FF** or **RR** and a numeric realtime priority. The main thread
   can use ordinary scheduling. Check whether `id -nG` lists the group named
   by your system's audio policy. A zero from `ulimit -r` is inconclusive.
   [PipeWire](https://docs.pipewire.org/page_module_rt.html) can also request
   realtime scheduling through the desktop portal or RTKit.
3. If errors keep increasing and the data loops lack realtime priority, check
   the distribution's PipeWire setup. On the [Debian 13 Pi in issue #36](https://github.com/snaha/kept/issues/36),
   installing `rtkit` alone left a portal error. The system already had a
   `pipewire` group and an `@pipewire` realtime allowance in
   `/etc/security/limits.d/25-pw-rlimits.conf`. Adding the playback user to
   that group and rebooting enabled realtime scheduling on that device.

   Ask the administrator to verify the local policy before granting access.
   Group membership can give other programs run by that user realtime priority
   too. Leave permissions alone if the policy differs or realtime scheduling
   already works. After a change, reboot and repeat both checks with the same
   output. If skips persist, compare wired and Bluetooth outputs and check for
   thermal throttling.

## Preview profiles and portable folders

Preview builds use the **Kept Preview** application identity and an independent profile by default:
`<appData>/Kept Preview/profiles/default`. Later launches continue the last selected preview profile.

- **Fresh**: open the default Music folder, add custom folders alongside it, or explore an empty collection. Remove any unwanted folder before opening. Kept scans files in place; audio is not copied.
- **Copy existing**: quit normal Kept first, then copy its index, history, tags and preferences into a new preview profile. The copy remains independent.
- **Continue**: Settings → About → Preview profiles switches between saved profiles. Switching restarts the app.
- **Use existing directly**: an advanced option opens normal Kept data after a warning. Quit other versions first; preview database changes may not be compatible with older builds. Prefer a copy.

Each profile has a process lock and separate ports. Separate profiles can run together; two processes cannot write one profile.

The desktop renderer uses the stable `app://music/` origin. On the first upgrade, its old localhost-origin preferences, tags, browser history and custom background are migrated inside the same Chromium profile before loading the library UI. A startup screen appears immediately; a failed or timed-out import shows a recoverable notice and retries on the next launch. The HTTP frontend serves phone connections on the home network and remains available for local storage migration.

The **portable** archive contains the app, an empty `Data/` folder, a launcher and instructions. Extract everything to a writable directory and use **Open Kept.command** on macOS or **Open Kept.sh** on Linux. Opening the app directly uses the normal preview location instead of the adjacent Data folder. The Linux launcher runs the unpacked app directly, so FUSE is not required.

Keep `Data/` when replacing the app for an update. Duplicate the complete folder to compare versions with independent state. Audio remains in its original folder; music-folder paths and system permissions may need updating on another computer.

When upgrading a portable Music folder, replace the app and launcher together with Kept and Open Kept from the new archive, retain `Data/`, and remove the old launcher.

On Linux, replace the `App` folder and `Open Kept.sh` together, keeping `Data/`. Older portable releases used an AppImage instead of the App folder.

Supported launch options:

```sh
# An independent named profile. Names use letters, digits, underscores and hyphens.
pnpm --dir desktop exec electron . --profile fresh-demo
# Store a collection of profiles beside a portable build.
pnpm --dir desktop exec electron . --data-dir /absolute/path/Data --profile default
# Explicitly open the normal Kept profile; quit any other version first.
pnpm --dir desktop exec electron . --use-existing
```

`MUSIC_DATA_DIR` and `MUSIC_PROFILE` provide the equivalent defaults. Flags take precedence.
`--data-dir` names the profiles root; the active folder is `<root>/profiles/<name>`.
Fresh creates a new named folder, never clears an existing profile.

## Share a preview with GitHub Actions

### Request a temporary PR build

Every opened, reopened or updated PR runs validation. New commits cancel superseded runs. Add one label to request packages for the current revision after validation passes.

| Label | Downloads |
| --- | --- |
| `build:mac` | Apple Silicon |
| `build:linux` | Linux x64 and ARM64 |
| `build:all` | All three |

The label is a one-time request. Remove and reapply it to request another build. A new request replaces an in-progress run for the same PR. Labels left on the PR do not package subsequent commits. Check the commit shown in the download comment before installing. PR artifacts need a GitHub login and expire after seven days. Forks use the Actions run directly and have no signing secrets.

### Share a permanent link

Open **Actions → desktop → Run workflow**. Choose the branch, leave the channel on `preview`, and select `mac` (default), `linux` or `both`. Enable **Publish a preview download page** to share the build publicly. Leave it off for Actions artifacts only.

Share **[Kept Preview](https://github.com/snaha/kept/releases/tag/preview)**. The first publication creates this directory. Each newer published run replaces its download table with just the selected platforms. Share the versioned `preview-<commit>-<run>` link instead to pin a specific build. Both pages are public prereleases. Stable Latest stays separate. Use the app links in the table, since the directory tag itself stays at its initial commit.

PR downloads use the existing **Kept Preview** app identity and profile controls. Use Fresh or separate portable folders to keep experiments independent; normal Kept data remains separate. Packaging resolves the app bundle from build metadata, so it does not depend on a hard-coded `Kept.app` name.

```sh
gh workflow run desktop.yml --ref main -f channel=preview -f platforms=mac -f publish=true
```

The shared `pnpm --dir desktop validate` gate must pass before packaging. It includes typechecks, component/desktop/fixture tests, native playback, compatibility sharing when selected, production builds and the application journey at all four screen sizes. CI saves logs and screenshots on success or failure. See [build validation](../docs/testing.md) for setup, development shortcuts and the remaining device checks. Only selected platforms must succeed before publication. Stable releases come from `v*` tags matching `desktop/package.json` and build both platforms. Before tagging, write release notes in `docs/releases/<version>.md` and add at least one highlight to [the update history](../docs/releases/updates.json). Keep previous entries so users who skip releases see what changed. Give each entry a stable `version`, a short `category` and plain `text` of up to 240 characters. Optional `platform` values are `mac`, `linux`, `desktop`, `pi` and `web`. Reserve `critical: true` for urgent fixes that should bypass routine grouping and a previous reminder delay. About shows the newest item per category, up to four. Publication embeds the history in the release notes and checks that every supported installation has exactly one matching asset. When changing package names, update `shared/updates.js` and the package tests before tagging. Build metadata is visible in Settings and stamped into preview filenames. Rerunning publication can resume missing assets without replacing downloads already published for that commit/run.

After stable publication, **Update changelog** opens or refreshes one PR against `main`. It fills in missing versions in [the changelog](../CHANGELOG.md) using each tag’s release highlights and GitHub publication date. Existing entries stay intact. Review and merge the PR to publish the update. If a run fails, rerun **Update changelog** from Actions on `main` to catch up without rebuilding the app. Previews and drafts are excluded.


### Music folders

Settings → Library lists all selected music folders and provides Add, Remove and Scan for changes, with Full rescan and Replace under Advanced. Changing folders keeps the window, the server and the music going. Removing a location does not remove its audio files. Nested locations and aliases are deduplicated so the same root is not scanned twice.

The Navidrome adapter scans stable directory links in its own `music-folders/` directory; no links are written into the original music folders. Navidrome follows these links to scan and stream the originals. Profiles that still used a single folder directly move to links on their next start.

Build locally with `MUSIC_CHANNEL=preview pnpm --dir desktop dist:mac` or `MUSIC_CHANNEL=preview pnpm --dir desktop dist` on Linux. The generated `build-info.json` and `builder-config.json` are ignored; source package metadata is not rewritten.

Linux packages are built on runners matching the target architecture. The player runs
at ordinary priority and the inventory worker runs at reduced priority when possible.

### Lightweight macOS experiment

On Apple Silicon run `sh desktop/lite/build.sh` after the desktop validation gate.
Open `desktop/.local-app/Kept Lite.app` and choose a folder. This prototype runs
the standalone Rust player and the existing web frontend inside the system WebKit
view. It binds a random loopback port and uses a private, ephemeral browser session.
The SQLite catalog and queue live in a separate Kept Lite Prototype directory.
It has no Electron bridge, desktop metadata tools, plugin host or phone listener.
Closing the last window stops the engine. This is a local ad hoc build.

## macOS

**Stable GitHub releases require Developer ID signing and default to Apple notarization.** Private preview artifacts and older Mac downloads without credentials use an ad-hoc signature, with “not-notarized” in Mac download filenames and the Actions artifact name. On first launch, in the **Apple could not verify** warning, click **Done**, not **Move to Trash**. Then open **System Settings → Privacy & Security**, scroll to **Security**, choose **Open Anyway** for Kept (or Kept Preview), and authenticate with Touch ID or your Mac password. Open the app again if needed. These steps apply to DMG and ZIP downloads.

An unnotarized DMG displays these steps in its background and includes `read-me-first.txt`. The PR download comment, release page and portable README also explain them. This is the chosen distribution policy while Apple credentials are unavailable; it does not remove Apple's verification warning or apply to a malware-detection alert. The background source is `build/dmg-unnotarized-background.svg`; its regeneration command is in the SVG comment. Its icon positions match `scripts/build-configuration.mjs`. Notarized builds retain the ordinary installer layout.

The workflow only passes the release identity to stable version tags. Pull requests and preview jobs receive no release credentials. A stable GitHub build stops if the signing identity is missing. To explicitly publish signed builds without notarization, set the `mac-signing` environment variable `KEPT_MAC_SIGN_ONLY=true` and provide only `CSC_LINK`, `CSC_KEY_PASSWORD` and `APPLE_TEAM_ID`. These downloads retain the unnotarized notice. Leave this variable unset for notarized releases. Every packaged app passes `codesign --verify --deep --strict`; notarized builds also pass stapled-ticket validation and Gatekeeper assessment. The portable app is copied with macOS metadata preserved and verified again.

To build an unnotarized preview locally: `MUSIC_CHANNEL=preview pnpm --dir desktop dist:mac`. A Mac job reports notarization status only after successful packaging; PR/release notices use that result rather than assuming credentials imply success.

### Configure GitHub Actions once

Apple requires an active Developer Program membership for its notary service. An unexpired certificate in Keychain does not prove the membership is active. If membership has expired, renew it before configuring notarization; see [Apple’s access rules](https://developer.apple.com/help/account/access/resolving-access-issues).

Under **Settings → Environments**, restrict `mac-signing` to version tags (`v*`) and the trusted main branch. Store the following encrypted secrets in that environment. Keep `mac-preview` free of credentials. Manual stable Mac runs verify the DMG and both ZIP archives without uploading the downloads or publishing a release.

| Secret | Value |
| --- | --- |
| `CSC_LINK` | Base64-encoded `.p12` export of the Developer ID Application certificate **and its private key** |
| `CSC_KEY_PASSWORD` | Password chosen when exporting that `.p12` |
| `APPLE_ID` | Apple Account email associated with the Developer ID team |
| `APPLE_APP_SPECIFIC_PASSWORD` | App-specific password generated for that account at account.apple.com |
| `APPLE_TEAM_ID` | Team ID associated with the signing certificate |

On a Mac that already has the certificate, export the specific **Developer ID Application** identity from Keychain Access → My Certificates as a password-protected `.p12`. Do not export unrelated identities. Upload secrets through GitHub's secret form or `gh secret set`; never commit the certificate, private key or password. For the certificate alone, `base64 -i /private/path/kept-signing.p12 | gh secret set CSC_LINK --env mac-signing --repo snaha/kept` sends it directly without printing it. Enter the other secrets using the interactive `gh secret set NAME --env mac-signing --repo snaha/kept` prompts. Remove the temporary export after configuring CI.

Rerun the Mac job after adding the secrets. Old artifacts remain unnotarized and must be replaced by the new download. The workflow does not create an Apple Developer membership or signing credentials.

### Build on your own Mac

For a consistent Keychain identity, run `git config --local kept.macSigningTeam YOURTEAMID` once with the ten-character team ID from `security find-identity -v -p codesigning`. This setting covers linked worktrees. Both `pnpm --dir desktop dev:app` and `dev:app:quick` package a standalone copy signed with that team's Developer ID. The build verifies the signer before replacing the local app. After changing from an ad-hoc build, choose **Always Allow** for Kept Safe Storage on the first trusted launch. The signing key stays in Keychain.

Local Mac packages also use the configured team. Without a notary account they retain the unnotarized warning. Use a Keychain profile for a notarized build.

```sh
# Interactive prompts store credentials in Keychain; do not put passwords in shell history.
xcrun notarytool store-credentials kept-notary
APPLE_KEYCHAIN_PROFILE=kept-notary MUSIC_CHANNEL=preview pnpm --dir desktop dist:mac
```

`APPLE_KEYCHAIN` optionally selects the keychain containing that profile. Local packaging also accepts the Apple ID credentials above, or `APPLE_API_KEY`, `APPLE_API_KEY_ID` and `APPLE_API_ISSUER` for App Store Connect authentication. Partial credentials fail; a different authentication method is not silently substituted.

For development without a configured signing team, use `pnpm --dir desktop dev:app`. This creates `.local-app/Kept.app` with an ad-hoc signature for this Mac; it is not a download to share. Published builds target Apple Silicon; Intel Macs would require a separate Electron and Rust target.

Native release check: download the new DMG through a browser, drag Kept Preview to Applications, and launch it with quarantine intact. An unnotarized preview must show the expected warning and work after the documented Open Anyway approval. Repeat for the stable Kept app. A notarized build should show no “Apple could not verify” warning. Verify the existing preview library/settings remain available. Repeat with the extracted portable launcher using its adjacent Data folder. CI checks Gatekeeper and the staple; Finder's first-launch flow still needs this physical-Mac check.

### Rebuild the packaged Mac Stamp

The Mac icon uses 822 visible pixels on a 1024 px canvas. The current cross-platform Stamp has 992 visible pixels, so scaling its canvas to 848 px before centering restores that margin. If the source margins change, remeasure them first.

Run from the repository root on macOS with ImageMagick installed. Generate each size from the master and use Apple's icon compiler to preserve the Retina sizes.

```sh
work=$(mktemp -d)
mkdir "$work/stamp.iconset"
magick desktop/build/icon.png -resize 848x848 -gravity center -background none -extent 1024x1024 "$work/master.png"
for size in 16 32 128 256 512; do
  base="$work/stamp.iconset/icon_${size}x${size}"
  sips -z "$size" "$size" "$work/master.png" --out "$base.png"
  sips -z "$((size * 2))" "$((size * 2))" "$work/master.png" --out "$base@2x.png"
done
iconutil -c icns "$work/stamp.iconset" -o desktop/build/icon-mac.icns
```
