# Native playback and SQLite on ARM64

**The engine kept playing with no browser process.** In each of three scenarios Chromium opened the production Svelte frontend, signed in and clicked Play current view. The harness waited for decoder progress, terminated Chromium during a four-second FLAC and waited for process exit. It observed the same queue continue into a 100-second MP3 in every case. The second track reached about 26.5 seconds by the end of the observation. Two fresh browser profiles also reconnected to an active queue in a separate check of the extracted archive.

## After Chromium exited

| CPU limit and workload | Peak engine RSS | CPU seconds | Browser exit in track 1 | Track 2 reached | Cached tags on rescan |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 CPU, playback only | 10.3 MiB | 0.78 | 0.26 s | 26.51 s | 2/2 |
| 1 CPU, import | 9.0 MiB | 0.81 | 0.24 s | 26.57 s | 241/241 |
| 4 CPUs, import | 8.3 MiB | 0.86 | 0.24 s | 26.57 s | 241/241 |

CPU seconds include the engine and Node observer during approximately 30 seconds after exit. Peak RSS is Linux VmHWM for the music server since launch, including initial browser requests. These are separate containers, so a lower peak in a busier run should not be read as a scaling trend. The import added 239 folders with distinct 1200 px sidecar JPEGs while the queue played. With no browser, there were no requests to render the new covers. The observer saw the completed imports after 58 and 56 ms respectively, with a 50 ms poll interval. The subsequent warm scans reused all 241 tag records.

The timing test uses the real Rust decoder and Rodio sink, drained at 48 kHz stereo by a clocked test thread. No physical audio device is available in this container. In a separate Linux test the production ALSA output sent a synthetic FLAC through a file PCM backed by the ALSA null device. The resulting raw file contained nonzero audio samples. That check verifies the output path but does not measure real-time delivery. The clocked test cannot establish audible continuity, Bluetooth behavior, CPU cost of the hardware driver or PipeWire underruns.

## With the browser still playing

| CPU limit and workload | Peak engine RSS | CPU seconds | Scan observed | Max clock gap |
| --- | ---: | ---: | ---: | ---: |
| 1 CPU, playback only | 9.0 MiB | 10.01 | — | 172 ms |
| 1 CPU, import 1 | 14.6 MiB | 10.13 | 1,640 ms | 214 ms |
| 1 CPU, import 2 | 12.8 MiB | 10.56 | 279 ms | 338 ms |
| 1 CPU, import 3 | 12.8 MiB | 10.76 | 609 ms | 261 ms |
| 4 CPUs, import | 11.8 MiB | 10.35 | 210 ms | 98 ms |

All five browser runs passed with zero waits and errors. The one-CPU median scan observation was 609 ms, versus 208 ms in the previous single in-memory sample. With 200 ms polling and wide variation, these samples do not isolate SQLite overhead. Browser reads, scheduler contention, directory enumeration and SQLite writes are included. A dedicated storage benchmark would be needed to separate their contributions.

Compare the earlier [in-memory and Navidrome results](benchmark.md). The browser workload uses the same Pi cover policy, Chromium bridge, 240-track fixture and range probes. Browser CPU seconds start before launching Chromium. The native workload above has an extra short track, no grid updates after exit, different polling and a different CPU measurement window. Treat them as two product modes. Their difference cannot be attributed solely to the decoder.

## Persistence and reproducibility

The [restart test](../frontend/tests/engine/standalone.mjs) verifies that an unchanged pair of files reuses both tag records on restart, replacing one file reuses only one, and duplicate queue entries, selected occurrence and volume survive. The engine starts paused. SQLite stores parsed tags and playback state. Startup still walks the directory and builds the in-memory view.

The [ARM64 harness](../desktop/tests/pi/native.mjs) used Docker on Apple Silicon, CPU IDs 0–3, a 2 GiB limit and no swap. Runs used the existing offline Debian image sha256:fe7f24e50fbf48c6834d20ec4ff150e91146f2c8bc6406873079bc7275d657ed and the Linux GNU release executable. Browser and native samples ran sequentially, with some concurrent host development work. See the [reproduction command](README.md#build-and-verify) and [raw results](native-benchmark.json). The engine binary is 5,729,432 bytes. The archive with the frontend and launcher is 3,265,373 bytes. ALSA is supplied by the host.

Before drawing conclusions about a specific board, use the [physical Pi checklist](../desktop/README.md#check-for-audio-dropouts). Compare wired and Bluetooth outputs. Check that the selected output continues after closing the browser, that the next occurrence plays and that reopening the browser shows the right title, seek position and volume. Repeat during an import, monitoring PipeWire error deltas and thermal throttling.
