# Build validation

Run the same gate locally and in CI:

```sh
pnpm --dir desktop validate
```

Use Rust 1.88 or later and FFmpeg with libopus and libvorbis for synthetic audio.
Linux needs pkg-config and libasound2-dev. Set `KEPT_TEST_COMPAT=1` to include
the Navidrome fixture. CI and compatibility builds always exercise it.

Install both packages with `pnpm install --frozen-lockfile` in `frontend` and
`desktop`, then install the browser once:

```sh
pnpm --dir frontend exec playwright install chromium
```

Linux CI uses `playwright install --with-deps chromium`. The journey CLI is pinned
in the frontend lockfile; no global agent-browser install is needed. Validation
uses that same Chromium for components and journeys. `MUSIC_TEST_BROWSER` can
select an installed Chromium executable. Use Node with built-in SQLite and FTS5;
CI uses Node 22. The preflight reports missing FTS5 or browser setup as a failure,
never a skipped test. Some locally compiled Node distributions omit FTS5.

## Required automated checks

| Stage | What it establishes |
| --- | --- |
| Typecheck | Svelte and TypeScript contracts |
| Component tests | DOM behavior, async ownership, playback state, sharing, transport and capability fallbacks |
| Desktop and helper tests | Main lifecycle, request boundaries, real SQLite/workers, profiles, queue identity and packaging helpers |
| Fixture contracts | Synthetic desktop bridge and fixture startup/shutdown on signal or parent disconnect |
| Real Rust engine | Inventory, Opus decoding and seeking, Vorbis transitions, queue persistence, parent exit and playlist order |
| Compatibility | Actual SDK login over HTTP, restricted share creation/update/login, administrator collision protection, redirect refusal without `randomUUID` |
| Production builds | Preload and frontend compile successfully |
| Application journey | Real built frontend at 1920×1080, 1440×900, 1024×768 and 390×844: library/search, playback, queue/history, focus, Settings, styles, layouts and refresh preservation |

The gate starts its own fixture on a free loopback port, with temporary SQLite
state and a uniquely named browser session. It serves `desktop/dist`, the output
of the build in that run. Playback uses real HTML audio and a silent WAV; no real
music, user profiles or running app are touched. The real Navidrome fixture also
uses temporary state and loopback ports. Servers, processes and browser sessions
are closed afterward.

Each invocation writes `.audit-results/validation-<timestamp>/`: stage logs,
journey screenshots and failure snapshots, plus `results.json` with the commit,
dirty files, source hash, timing, automated outcome and pending manual checks.
The first failed stage stops the run and returns a nonzero exit code. Later
stages have not run; a partial run is never a full pass. Setting a single
`MUSIC_AUDIT_VIEWPORT` is rejected by the full gate.

`pnpm --dir desktop dev:app`, `dist:mac` and `dist` require validation before
creating the app/package. CI runs this same gate in its required `checks` job
and uploads evidence even on failure. The dependent packaging jobs use
`dist:mac:package` and `dist:linux:prepared` after that gate, avoiding a duplicate browser
run per platform. Linux CI first builds the native engine, decoder and sound helper
inside Ubuntu 22.04 on each architecture. It checks packaged glibc requirements
for those binaries and ONNX Runtime. Local `dist:package` uses the host toolchain. Those package-only helpers do not establish validation.

For iteration, `dev`, `dev:hot`, `build:frontend`, `build:preload` and
`dev:app:quick` remain explicit development/compile shortcuts. Their success is
not a validated build. Individual test commands and the interactive
[`audit:serve` workflow](../frontend/tests/agent/README.md) remain available for
diagnosing failures.

## Raspberry Pi playback simulation

On an idle native ARM64 Docker host with CPUs 0–3 available, cgroup v2 and
at least 2 GiB available to the container, install the frontend dependencies
as above and run this optional performance gate from the repository root.

```sh
pnpm --dir desktop test:pi
```

Use a local Docker engine with access to the host temporary directory.
The build downloads the pinned Linux Navidrome from the desktop fetch script
and installs Debian's Chromium and FFmpeg. Each sample runs in a fresh offline
container with 2 GiB memory, no swap and the same four CPU IDs. The runner
uses the production frontend, synthetic desktop bridge, Pi policy and real
server launcher. Only the device model is simulated for policy selection.
The browser uses default motion settings and browser history storage. It
clicks **Play current view** on one synthetic MP3. The import
cases add 239 albums with distinct 1200 px covers once playback starts.
The fixture requests a single scan and disables Navidrome's file watcher
to avoid scheduling a second scan for the same files.

| Sample | Aggregate CPU quota | What it checks |
| --- | --- | --- |
| Idle | 1 | Playback without a competing scan |
| Import | 4 | Scanning and loading covers with headroom |
| Import | 1 | Shared CPU quota exhaustion under load |

Each sample prints a JSON record. `gaps` measures elapsed milliseconds minus
media clock progress once a second for 30 seconds. A small initial offset is
normal. The 500 ms maximum is a regression threshold for accumulated drift.
The original constrained import lost over 600 ms even without a waiting event.
This threshold does not represent acceptable audible latency. The command
also fails on incomplete playback, media errors, buffering after playback
starts, unloaded tile images, excessive warming or an incomplete scan.
The cover budget counts distinct cover IDs with successful image responses.
It allows two revisions per mounted tile and one player cover. A slow scan
can refresh the grid more often. Check for extra revisions before attributing
a budget failure to speculative requests. Check image identity separately.

Chromium may buffer the whole track. To check end-to-end responsiveness during
playback, the browser also requests fresh 1 KiB ranges every two seconds.
Each must return partial content within 500 ms. The record includes these
round-trip times in `ranges`. Imports add one request when Navidrome reports
an active scan. At least one request must start during the observed scan.
`scanMs` runs from the scan request to the first completed 240-track status.
`rangesDuringScan` counts requests started before that observation. Status
polling has a 200 ms interval, so these are approximate boundaries.
`longFrames` counts frame intervals over 50 ms. `cpuSeconds` covers the
container from browser launch through the sample, excluding fixture creation.
Compare these diagnostics on the same host and image. Record the Docker
image ID printed at startup alongside the results.

For calibration on a new host, use a disposable worktree at the suite's
revision and install the same dependencies there. Run the suite, then
restore just the pre-fix launcher in that worktree with
`git restore --source=eecebde -- desktop/service-lifecycle.js` and rerun.
Check whether the old constrained import exceeds 500 ms. If both builds
pass, report the measured gaps and treat that host's ability to detect
the original slowdown as unverified. If both builds fail, check competing
workloads, scan duration and range timing before drawing conclusions about
the change. All three samples run even if an
earlier one fails. A failed sample makes the command exit nonzero.

Run separately from normal CI and other heavy workloads. Quota exhaustion
can pause the whole container. A Pi has different CPU speeds, thermals and
audio scheduling. Keep the [native playback check](../desktop/README.md#playback-on-raspberry-pi)
for PipeWire errors, audible skips, seeking and Bluetooth output.

## Close the remaining gaps

An automated pass is required for every candidate build. It does not turn the
following hardware or human observations into passes. Record each result against
the same candidate and put evidence alongside its validation report.

| Check | Repeatable procedure and expected result |
| --- | --- |
| Visual review | Inspect the four-size screenshots against approved references using the [UX checklist](../frontend/UX-AUDIT.md). Record clipping, overlap, focus and readability results. Capturing images is not approval; do not update references automatically. |
| Packaged app / OS | Launch the built package with a fresh isolated profile. Add a synthetic music folder through the native chooser, wait for indexing, search/play, pause, restart and check history and roots. For portable builds repeat without the source checkout. |
| Home-network phone | On a real iPhone/Safari and/or Android/Chrome, scan Share while both devices use ordinary home Wi-Fi. Confirm login without a certificate prompt, browse, start a track by touch and hear audio. Check pause/next/seek, lock/background and resume. Record OS/browser and any playback interruption. The phone owns its own queue; this does not test remote control of the Mac. |
| Tailscale | With both devices connected to Tailscale and the phone off home Wi-Fi, open the Mac's Tailscale-address share link. Repeat login and audible playback. A loopback test cannot establish firewall or routing reachability. |
| Performance / continuity | On the physical phone, record frame timing while scrolling and while library updates occur during playback. Check the 60 fps target and listen for dropouts. Desktop viewport emulation and a silent WAV cannot establish device performance or sound quality. |

Run the native/device checks before a release and whenever the corresponding
boundary changes; mark unavailable checks **untested** with the device/action
still needed. The [coverage ledger](regression-coverage.md) identifies which
promises remain at those boundaries. Local HTTP on a trusted home network is an
accepted product tradeoff; these checks do not claim to encrypt ordinary Wi-Fi.
