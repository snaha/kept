# A lightweight Kept player for Raspberry Pi

**Build a Pi player that stays alive without a browser.** Target the Pi 4 running 64-bit Raspberry Pi OS first, matching [the field report](https://github.com/snaha/kept/issues/36). Keep desktop Kept intact. Prototype Rust for the always-running player and scanner. Keep Navidrome available for households that use its clients.

## Choose where the work runs

| Mode | On the Pi | Elsewhere | Tradeoff |
| --- | --- | --- | --- |
| Receiver | Native playback, buffer, transport controls, current queue | Existing Kept desktop owns the library, analysis, recommendations and agent bridge | Smallest Pi footprint. Needs an available host for new selections |
| Standalone | Player, local media, SQLite projection, incremental scanner, static web UI server | Phone or laptop renders the existing Svelte UI. Heavy analysis can sync from desktop | Plays from USB without an always-on computer. Requires extracting desktop services |
| Attached screen | Same standalone engine plus an optional kiosk client | Optional companion | Preserves the album wall. Browser memory returns while open |

Start with the receiver to prove independent playback. For a USB-only appliance, follow immediately with a read-only local catalog. If the screen must always show the wall, prioritize artwork and renderer work alongside audio isolation. Closing a window only saves memory when the browser processes actually exit.

## Evidence and limits

The original Pi 4 report measured about 240% CPU from Navidrome during artwork work, falling to about 1% at idle. A PipeWire scheduling change eliminated observed xruns in a 60-second follow-up despite heavy load. Those observations predate [current Pi settings](../../desktop/README.md#playback-on-raspberry-pi), including one Go execution slot, one artwork worker, lower process priority, limited warming and disabled square precaching. Treat scheduling, import cost and resident memory separately.

I used the [Pi simulation](../testing.md#raspberry-pi-playback-simulation) at 7cd2527 with its built frontend, real Navidrome 0.64.2 and synthetic desktop bridge. I ran the three scenarios individually in the existing ARM64 Linux image kept-pi-eval, SHA256 fe7f24e50fbf48c6834d20ec4ff150e91146f2c8bc6406873079bc7275d657ed, with the current test entry point, 2 GiB and no swap. I sampled Linux smaps_rollup every two seconds, summing proportional set size (PSS) across chromium processes separately from navidrome. The test driver and other processes are excluded. Sampling adds overhead. These are observed maxima from one run each, not device forecasts or simultaneous totals.

| 30-second scenario | Chromium MiB | Navidrome MiB | Max clock gap | Slowest range | CPU seconds, container |
| --- | ---: | ---: | ---: | ---: | ---: |
| Playing one track, 1 CPU quota | 481 | 84 | 136 ms | 9 ms | 9.82 |
| Import 239 albums, 4 CPU quota | 527 | 105 | 54 ms | 483 ms | 20.56 |
| Import 239 albums, 1 CPU quota | 524 | 120 | 336 ms | 36 ms | 20.70 |

Idle playback has only four late memory samples. Imports have 15 and 16 browser-present samples respectively. All scenarios met the existing thresholds with zero reported waits and errors. The 483 ms range nearly hit the 500 ms threshold. Repeat before interpreting it. Clock gap includes startup offset and is not an audible dropout measurement. This test runs headless Chromium on Apple Silicon via Docker, not Electron or a physical Pi. It omits real Bluetooth, thermals, desktop workers and the full catalog. It supports prioritizing a separate player process. It cannot predict an exact memory saving.

### A small native experiment

I built a static Linux ARM64 musl scanner with Rust 1.92, Lofty 0.22.4, size optimization, LTO, stripped symbols and one codegen unit. It walked the same 240 synthetic MP3s created by the Pi test, checked title, artist and duration, and counted distinct album tags. Five fresh processes on a one-CPU quota with warm files took 7.02, 6.22, 6.01, 9.70 and 5.71 ms inside the program. The binary was 961,800 bytes. Linux reported 1,040 KiB peak RSS in each process. The fixture varies album tags on a repeated encoding with separate JPEGs. This excludes launch, cover decoding, persistence, hashing, serving and playback. The scanner exits on invalid input and is only a disposable measurement probe. Its RSS and timing cannot be compared directly to server PSS and scan completion.

## Engine choices

| Choice | Where it fits | What to verify |
| --- | --- | --- |
| Rust | Preferred for the audio service and scanner. Direct control over allocation and mature ARM64 support | Verify seeking, codec support and gapless transitions on real hardware |
| C++ via [Music Player Daemon](https://mpd.readthedocs.io/en/stable/user.html) | Fastest way to test an existing native output engine with PipeWire or ALSA | Use a private local connection. Test a mirrored current/next pair, avoid an independent scanner or shuffle owner, measure installed dependencies and reconnect behavior |
| Go | Credible option for a small remote control service or server | Navidrome already uses Go. [GOMEMLIMIT](https://pkg.go.dev/runtime) is soft. Compare equivalent work and memory under pressure before blaming the language |
| C or Zig | Useful for a specific codec or hardware adapter with measured constraints | Additional integration and maintenance. No evidence that rewriting catalog policy here helps |
| TypeScript | Existing UI, tool definitions, desktop integrations and reference behavior | Share contracts and fixtures across languages. Keep a Node runtime off a minimal receiver unless a required plugin justifies it |

## The first implementation experiment

1. **Separate audio ownership.** The current [window](../../frontend/src/lib/control-host.svelte.ts) owns the live queue. Give each playback session one authoritative player. The Pi keeps the current item, next item, ordered queue, history, session and revision. The phone subscribes and sends conditional commands. Closing it must leave playback untouched. Keep connected sources capability-gated.
2. **Compare two outputs.** Use MPD behind a private adapter as the baseline and a Rust decoder with PipeWire output as the candidate. Start wired, repeat over Bluetooth. Prebuffer the next track. Keep disk, network, JSON, locks and logging out of the audio callback. Bound the decoded buffer. Two seconds of stereo float32 at 48 kHz is about 750 KiB.
3. **Move work off the playback path.** On standalone devices serve local audio directly to the decoder. Resume from a verified SQLite snapshot. Scan changes in one low-priority worker, reconcile missing volumes conservatively, and preserve provider aliases. Respect the existing [playback gate](../../desktop/resource-policy.js). Generate only visible cover sizes, cache by content and size, and test [shrink-on-load](https://www.libvips.org/API/current/libvips-resample.html) against its dependency cost. Defer embeddings and mass hashing during playback.
4. **Preserve integration.** Reuse the [agent contracts](../../shared/tool-contracts.js) on the companion and a small authenticated transport API on the Pi. Return the observed device revision. Keep a local queue playable when the companion disappears. For receiver mode, buffered audio can outlast short interruptions only. Keep the OpenSubsonic path optional. Never expose a raw player control socket to the LAN.
5. **Prove the result.** Test the current app, native receiver, standalone and kiosk on the same board, storage, output and fixture. Record installed size including libraries, steady and peak PSS, idle CPU, first audio, seek p95, PipeWire error deltas, thermal throttling and power. Test a cold import, scrolling, 30 minutes of playback under load, disconnects, queue retries and restart. Use zero new xruns and preserved queue occurrences as release gates. Proposed first targets are under 32 MiB steady PSS for the receiver and under 96 MiB for standalone without the screen, including child services. These are engineering budgets, not measured results.
