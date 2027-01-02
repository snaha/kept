# Kept changelog

[Download the latest stable release](https://github.com/snaha/kept/releases/latest) · [Browse all releases and previews](https://github.com/snaha/kept/releases)

Stable releases appear in descending version order. Each version links to its downloads and release notes. Dates are GitHub publication dates in UTC. Kept was called **Music** before v0.7.0.

## [v0.12.0](https://github.com/snaha/kept/releases/tag/v0.12.0) · 2027-01-02

### What's new

- Download updates inside Kept with progress, pause and resume. The browser download stays available.
- On installed Apple silicon Macs, reuse compatible By sound models and verify the reconstructed app. Pause playback and choose **Restart & Update** when ready. Kept restores the previous app if the new one fails to start.
- Review linked Spotify adapter updates separately in **Settings → About**.
- After enabling paired updates on your Raspberry Pi, check and approve its updates from your Mac over HTTPS.

Install 0.12.0 once using the existing download and installation steps. The new controls apply to future releases. Linux desktop packages still use the system installer. See the Pi README for the one-time setup.

Files ending in `.patch` are for Kept’s updater only. Choose the DMG or full ZIP for manual Mac installation.

## [v0.11.2](https://github.com/snaha/kept/releases/tag/v0.11.2) · 2027-01-02

### What's new

- **Load large queues faster.** Kept uses less memory when you load all songs and keeps playback controls available as the queue fills.
- **Control playback from your phone.** Kept prepares a copy of the queue when a phone connects and stops sending it when the last phone disconnects.
- **Keep Spotify in sync after skipping.** Kept checks playback after rapid skips and warns you if it can’t confirm a pause.

For the Spotify fix that recognizes the same recording under a different release title, update the Spotify adapter in **Settings → Plugins** and restart Kept when prompted.

The Mac app is signed with Developer ID and has not been notarized by Apple. The new bundle identifier may prompt macOS to ask for Keychain access again.

## [v0.11.1](https://github.com/snaha/kept/releases/tag/v0.11.1) · 2026-12-31

### What's new

- **Choose where Spotify plays.** Kept suggests this Mac when it finds a unique match. Switch devices from the player or Settings → Online.
- **Shuffle the full selection.** Open Queue and history → Playback options → Shuffle queue. Turn on Avoid duplicate songs to hear each track ID once per source. Local and Spotify copies count separately.
- **Browse large playlists more smoothly.** Kept prepares upcoming songs as you listen and renders nearby queue rows as you scroll.

The Mac app is signed with Developer ID and has not been notarized by Apple. The first launch may ask for access to Kept Safe Storage. Choose Always Allow if you want macOS to remember your approval for future builds signed by the same developer.

## [v0.11.0](https://github.com/snaha/kept/releases/tag/v0.11.0) · 2026-12-30

### What's new

- **Find the right update.** Open Settings → About to see what’s changed since your version and get a download for your installation. Installation is always manual.
- **Keep reminders quiet.** A dot on Settings lets you know when an update is worth a look. Choose Recommended, Every release or Manual only. You can also skip a release or ask for a reminder in a week.

Stable desktop builds and the standalone Pi interface check GitHub for updates once a day by default. Checks send no library information. Select Manual only to stop background checks.

## [v0.10.3](https://github.com/snaha/kept/releases/tag/v0.10.3) · 2026-12-30

### What's new

- **Control Kept from your Mac’s media keys.** Play, pause and skip through your local or Spotify queue while another app is in front. Kept uses macOS Now Playing without requesting Accessibility access.
- **See what’s playing in Control Center.** Check the current track and jump to a different position when the player supports seeking.

If the keys control another app, start playback in Kept again. macOS chooses which player receives media commands.

## [v0.10.2](https://github.com/snaha/kept/releases/tag/v0.10.2) · 2026-12-30

### What's new

- **Pair a Raspberry Pi with your Mac.** Kept on the Mac checks for changes every minute and shares sound analysis for matching files over the Pi’s existing HTTPS connection. Music files stay on their devices.
- **Search in your own words.** With Kept open on your Mac, type a new phrase in Dig → By sound on the Pi. The Mac processes the phrase and the Pi ranks the matches locally.
- **Keep listening offline.** Saved sounds, timelines and similar sections stay available when your Mac sleeps.

### Getting started

Update both devices. Pairing requires the Pi’s HTTPS proxy and public certificate. Follow the [Pi setup guide](https://github.com/snaha/kept/blob/v0.10.2/engine/pi/README.md#pair-by-sound-with-your-mac), then open Settings → Library on each device. If macOS blocks the connection, allow Kept in System Settings → Privacy & Security → Local Network.

## [v0.10.1](https://github.com/snaha/kept/releases/tag/v0.10.1) · 2026-12-29

### What's new

- **Follow indexing in Dig → By sound.** See progress within the current song, how many songs are searchable and an estimate of the time remaining. Playback pauses indexing and the estimate recalculates when work resumes.
- **Start with more results.** Type a search while Kept first indexes your library. Your latest search runs once ten songs are searchable, or when a smaller collection finishes. Pausing analysis keeps existing searchable songs available.
- **Faster local analysis.** Kept skips unnecessary calculations and can use up to four CPU threads while indexing. It analyzes the same audio windows with the same model.

### Upgrading

Kept reuses your existing 0.10.0 sound index. If your library is already indexed, the progress display appears the next time Kept has new music to analyze.

## [v0.10.0](https://github.com/snaha/kept/releases/tag/v0.10.0) · 2026-12-28

### What's new

- **Search by sound in Dig.** Describe music, look for a sound across a song or jump to a matching section. Explore the results from Kept’s native player or a connected browser.
- **Find similar moments.** Pause and search from the preceding 15 seconds with a local or paired encoder. Without an encoder, Kept offers saved searches and an approximate match from indexed sections.

### Upgrading

Apple Silicon Mac and Linux x64 and ARM64 desktop packages include the encoder and model. This adds about 627 MiB before compression. Open **Dig → By sound** in a native local library. Kept builds a private index in the background on systems with at least four available logical CPUs and 4 GiB of RAM. Automatic analysis is disabled on Raspberry Pi. Search is available as recordings become ready. Playback and the existing analysis pause control suspend indexing.

A connected browser uses the host’s model. Standalone Raspberry Pi builds still need a prepared index. They support offline saved phrases and can use a paired computer for new phrases and precise moments. See the [setup guide](https://github.com/snaha/kept/blob/v0.10.0/spikes/sound/library-study.md). MOSS remains a separate Mac experiment.

## [v0.9.2](https://github.com/snaha/kept/releases/tag/v0.9.2) · 2026-12-28

### What's new

- **Choose a mood in Dig.** The mood picker now follows Kept’s theme and marks the active choice. Reset sits beside the picker.
- **Switch views more easily.** Dismiss the Display menu with Escape or a click outside it.

### Experimental sound search

The source checkout includes a Mac prototype for searching by sound, exploring matching sections and finding similar moments during playback. It requires a separately prepared local index and the compatibility engine. The downloads below do not include this prototype.

### Upgrading

Quit Kept before installing. For portable installations, keep the Data folder and use the included launcher.

## [v0.9.1](https://github.com/snaha/kept/releases/tag/v0.9.1) · 2026-12-25

### What's new

- **Play the first albums sooner.** During a fresh import, Kept saves artwork as each album becomes playable. A missing cover no longer stops the scan. Title checks and queued metadata jobs take priority over sound analysis.
- **Follow playback from the player bar.** Open the current album or playlist from the desktop player bar and the view follows the music. Open a collection from the library, search its tracks or edit its cover to keep that collection in view.
- **Reuse generated covers.** Kept saves local cover designs across launches. Changing the title, style, tint or edition creates a new print.
- **Run Kept on a Raspberry Pi.** Standalone downloads now include the player and browser interface for both 64-bit and 32-bit Raspberry Pi OS. The Pi keeps playing when you close the browser.
- **Linux** users on Wayland now see the Kept icon in the taskbar.

### Upgrading

Quit Kept before installing. For portable installations, keep the Data folder and use the included launcher.

To leave room for playback, the desktop app skips new sound analysis on Raspberry Pi and on computers with fewer than four available logical CPUs or less than 4 GiB of RAM reported by the operating system. Kept retains existing results and queued work. Open **Settings → Library** to see the analysis status.

## [v0.9.0](https://github.com/snaha/kept/releases/tag/v0.9.0) · 2026-12-24

### What's new

- **Play music sooner.** Choose one or more folders and start listening as albums appear. Kept builds the catalog first, then starts analysis in the background. The import summary stays visible until you dismiss it.
- **Recover missing titles and artists offline.** Kept uses filenames, track order, album context and a built-in artist index. It applies supported changes automatically in your library and leaves your music files untouched. Title changes that remove words are left for review.
- **See what changed.** Open **Settings → Library** to check library health. In **Manage library**, accept or reject suggestions in bulk or review individual fields. Use **History** to undo a single change or a whole recovery step.
- **Rediscover updated albums.** Open **Dig** to revisit music that Kept helped identify.

### Upgrading

Quit Kept before installing. On first launch, Kept may rescan connected folders to distinguish titles stored in file tags from filenames. You can keep listening during the scan.

For portable installations, keep the Data folder and use the included launcher.

## [v0.8.2](https://github.com/snaha/kept/releases/tag/v0.8.2) · 2026-12-22

- Reinstalling a plugin restores unexpired playlists and track lists when the same account reconnects. A temporary loss of access to your saved sign-in keeps the cache private until you reconnect.
- Choose **Also clear cached library** during removal to discard the cache, even for a disabled plugin. Sign out first to clear saved credentials too.
- When Spotify limits library requests, Kept shows what’s affected and when it will retry. Sync resumes automatically while Kept is open and online.
- A slow cache read can now restore playlists even if other parts of the library have already refreshed.

**Upgrading** — If an earlier version already deleted your cache, missing playlists need a successful sync with the service.

## [v0.8.1](https://github.com/snaha/kept/releases/tag/v0.8.1) · 2026-12-22

- Fixed opening and searching listening sessions with stale shuffle positions. Original play records stay intact.
- For albums already linked to Navidrome, Kept looks for the original folder artwork before using an embedded disc image. Existing saved covers stay in place.

## [v0.8.0](https://github.com/snaha/kept/releases/tag/v0.8.0) · 2026-12-22

- The built-in Rust engine took over local playback on Mac and Linux. Standard downloads no longer bundle Navidrome. Supported local tracks play gaplessly.
- Local and streaming tracks can share a queue. Spotify requires a separate plugin, a signed-in account and a Spotify Connect device.
- Added library rescans during playback and controls to edit, lock and undo metadata changes.

**Upgrading** — Back up your profile and reconnect your music drives before first launch. Kept reads the old Navidrome database to recover playlists whose tracks it can match. Check playlists and artwork before removing an older installation. Pair phones again after switching engines.

## [v0.7.0](https://github.com/snaha/kept/releases/tag/v0.7.0) · 2026-11-15

- Music became **Kept**, retaining existing profiles and libraries.
- Added Cover Flow, optional glossy sleeves and a shortcut to reveal the playing album and return to your previous view.
- Improved phone controls, including first-tap playback in mobile Safari. Rescan progress stays visible and nearby covers load first.

## [v0.6.1](https://github.com/snaha/kept/releases/tag/v0.6.1) · 2026-10-11

- Added an ARM64 Linux desktop build for computers including Raspberry Pi 3 and newer models running a 64-bit OS.

## [v0.6.0](https://github.com/snaha/kept/releases/tag/v0.6.0) · 2026-10-11

- Combined multiple music folders into one searchable library without moving files.
- Added an editable queue and persistent listening history. Replaying a previous session restores its queue.
- Redesigned album details, the player and keyboard navigation in Settings.

## [v0.5.0](https://github.com/snaha/kept/releases/tag/v0.5.0) · 2026-09-29

- Updated the phone-sharing QR code to match the dark interface and enlarged the instructions.

## [v0.4.0](https://github.com/snaha/kept/releases/tag/v0.4.0) · 2026-09-30

- Switch between playing in order, shuffling an album and choosing randomly from visible music without interrupting the current song.
- Previous and Next follow playback history. Added a choice between native window controls and a borderless window.

## [v0.3.0](https://github.com/snaha/kept/releases/tag/v0.3.0) · 2026-09-30

- Albums appear during the first scan, with a running song count. Cover art loads in the background.
- Added new background options, including a random pattern picker.

## [v0.2.1](https://github.com/snaha/kept/releases/tag/v0.2.1) · 2026-09-30

- Reworked the top bar and menus for phones. Fixed the share QR code to use the computer’s local network address when the web app runs on localhost.

## [v0.2.0](https://github.com/snaha/kept/releases/tag/v0.2.0) · 2026-09-30

- Added a Settings drawer, custom background images and a corner shortcut to open the song list.
- Random playback draws from the albums shown in the grid.

## [v0.1.1](https://github.com/snaha/kept/releases/tag/v0.1.1) · 2026-09-30

- Fixed a Mac shutdown issue that prevented updates from replacing the running app.

## [v0.1.0](https://github.com/snaha/kept/releases/tag/v0.1.0) · 2026-09-29

- First Mac release of Music. The desktop app bundled Navidrome, scanned the Music folder and supported phone access through a local network QR code.
