# ARM64 playback comparison

The Rust server can drive the existing Svelte player without running Navidrome. Its largest measured benefit is backend memory. The entire browser still runs, and the standalone app does less work than a full desktop profile.

## Measurements

One 30-second sample per server and workload. The suffix is the container CPU quota. Memory is the music server's peak resident set (Linux VmHWM). CPU time includes the browser, proxy, test runner and music server during the browser sample. All timings other than CPU seconds are milliseconds.

| Workload | Server | Ready | Scan | Peak MiB | CPU s | Max range | Max clock gap | Long frames | Cover IDs |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| idle-1 | navidrome | 3169 | — | 82.7 | 9.68 | 9 | 116 | 0 | 1 |
| idle-1 | rust | 58 | — | 5.0 | 9.41 | 13 | 83 | 0 | 1 |
| import-1 | navidrome | 3769 | 1338 | 100.4 | 21.18 | 137 | 303 | 3 | 54 |
| import-1 | rust | 42 | 208 | 7.5 | 11.50 | 15 | 187 | 7 | 54 |
| import-4 | navidrome | 3575 | 1148 | 120.0 | 21.32 | 402 | 73 | 0 | 59 |
| import-4 | rust | 44 | 206 | 6.9 | 12.21 | 29 | 120 | 0 | 54 |

All six samples passed with no waits or media errors. On the one-CPU import the server used about 93% less peak RSS and the container used 46% less CPU time, but the browser recorded seven long frames versus three. A four-CPU import also showed a larger maximum clock gap on Rust. The memory difference is clearer than the smoothness result.

[Per-sample records](benchmark.json) include every range and playback gap, loaded tiles and errors. The Rust executable was 2,370,152 bytes. The Linux ARM64 Navidrome 0.64.2 binary was 69,744,696 bytes. The latter also contains its own UI and many services outside this experiment. Kept's compressed ARM64 prototype archive, including the Svelte frontend and launcher, was 1,966,383 bytes.

## How to interpret this

- Ready runs from process launch until a single fixture track is indexed. It includes a fresh Navidrome data folder. Rust has no persistent database. Neither value measures first audible audio or restart on a large library.
- The import adds 239 albums to the playing track, each with a distinct 1200 px sidecar JPEG and a copy of the same encoded synthetic MP3 with a different album tag. There is no audio transcoding. The same browser counts visible tiles and checks fresh 1 KiB ranges. Different cover counts reflect the observed requests. The Rust backend uses JPEG decoder scaling and lacks Navidrome's persistent image cache.
- A Rust scan completed before the harness's first follow-up status request in an early trial. The Rust run now observes the active state in the startScan response. Navidrome retains its existing follow-up status request. Both then poll every 200 ms. Scan is the time to observe completion, rounded up by polling. The probe checks a range between observed start and observed completion. That interval can outlast actual disk work. It cannot prove a read overlapped decoding.
- Long frames exceed 50 ms. Maximum gap is wall time minus media clock progress, including startup offset. It is not a hardware underrun count. This is a feasibility comparison, not a latency guarantee. A single run cannot establish tail performance or isolate language effects.
- The benchmark uses a simulated desktop bridge and Chromium with Pi cover warming limits. The standalone browser has no desktop bridge and uses normal browser warming. The archive was separately extracted in an offline ARM64 container, started on a synthetic library, and checked in Chromium for a rendered album and the play control.

## Reproduction

Use the [paired harness command](README.md#build-and-verify) on a native ARM64 Docker engine. These measurements used the repo's run.mjs and probe.mjs with the production frontend, in separate offline containers on Apple Silicon. Each had CPU IDs 0–3, a 2 GiB limit and no swap. The cached Debian image was sha256:fe7f24e50fbf48c6834d20ec4ff150e91146f2c8bc6406873079bc7275d657ed. The launcher used the existing nice policy. The baseline was recorded in the initial comparison, then all Rust scenarios were rerun after enabling TCP_NODELAY and fixing scan observation. The table uses that last complete Rust set. A prior Rust idle run had a 309 ms maximum gap during concurrent host work.

Before replacing the desktop backend, repeat on a physical Pi with a cold and warm cache, a mixed-format USB library, embedded artwork, PipeWire counters, Bluetooth and wired output. Measure whole-system memory and thermal throttling alongside server RSS. Native playback after the browser closes remains a separate milestone.
