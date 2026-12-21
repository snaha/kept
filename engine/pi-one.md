# Kept on Raspberry Pi 1

Use the **arm-unknown-linux-gnueabihf** target for the original ARMv6 board. The 64-bit and ARMv7 builds are incompatible. The test board ran Raspberry Pi OS Bookworm, 32-bit hard-float, on a single 700 MHz core with 427 MiB usable RAM. The executable was cross-compiled using Rust 1.92, LTO, size optimization, system ALSA and system SQLite. This profile requires libsqlite3.so.0 and libasound.so.2 at runtime. See [Rust ARM targets](https://doc.rust-lang.org/rustc/platform-support/arm-linux.html).

## Build

On a build machine with an ARMv6 hard-float GNU linker, target pkg-config files for ALSA and SQLite, pnpm and the frontend dependencies installed, run

```sh
rustup target add arm-unknown-linux-gnueabihf
engine/bundle.sh arm-unknown-linux-gnueabihf
```

The archive is under engine/target. A generic ARMv7 distribution sysroot is unsuitable. For this build Zig cc targeted arm-linux-gnueabihf.2.31 and arm1176jzf_s, with the board's own ALSA and SQLite shared libraries. The archive excludes credentials, TLS keys, database, media and service configuration. The build uses precompressed web assets, smaller on-demand JPEGs, one background artwork request and a same-origin login. Run the browser on another device. Music output belongs to the Pi.

## Local network installation

The engine binds to loopback. A separate [stunnel server](https://manpages.debian.org/unstable/stunnel/stunnel.8.en.html) terminates HTTPS on the selected Wi-Fi address and forwards to loopback. The login page and static files load before authentication. Library reads, audio, artwork and commands require the configured credentials. Use only on a trusted LAN. Do not forward the port from a router.

The deployed prototype uses two unprivileged services managed by systemd, kept-pi and kept-pi-https. To check them or stop both, use

```sh
systemctl status kept-pi kept-pi-https
sudo systemctl stop kept-pi-https kept-pi
```

The application directory is under the service user's local data directory. It contains app, data, private, deps, launch and tls.conf. Only the data subdirectory needs write access while running. The app serves the user's Music directory read-only. The launcher reads a private password file and sets KEPT_AUDIO=native. The deployed TLS proxy uses the distribution stunnel executable unpacked into deps. Update that copy when updating stunnel. The configured IP must remain assigned. Reserve the board's address or update both the certificate and the TLS listener when it changes.

The private sign-in link and QR code contain credentials. Verify the self-signed certificate fingerprint via a trusted channel before logging in. The certificate lasts one year. To revoke access, replace the private password with a new random value and restart kept-pi. Existing links will stop working. A service restart also stops playback and restores the queue paused. Reopen the same HTTPS address to control playback after closing the browser. The appliance has no automatic filesystem watcher. Trigger a scan after copying music or restart the engine while idle.

## Physical benchmark

The synthetic fixture contained a five-second stereo FLAC followed by a 192 kb/s stereo MP3. The playback worker used the default onboard headphone device with software volume zero. System mixer settings were unchanged. The observer checked the kernel PCM state and measured process CPU ticks and resident high-water mark. No browser was running on the Pi. After 15 seconds without controls, 239 additional folders of tagged MP3s with external JPEGs were added. Covers were not requested. The observer waited another 15 seconds and restarted the isolated test engine with the same database.

| Metric | First build | Tuned build |
| --- | ---: | ---: |
| Ready with two tracks | 377 ms | 325 ms |
| Output observed running after play | 182 ms | 194 ms |
| Playback CPU, one core | 17.4% | 17.2% |
| Playback plus import CPU over 15 s | 25.7% | 24.8% |
| Import observed complete | 1,978 ms | 1,361 ms |
| Peak engine RSS through import | 7.9 MiB | 8.1 MiB |
| Restart with 241 cached tracks | 2,611 ms | 1,424 ms |
| ALSA underruns logged | 1 | 0 |

The tuned build requests an 8,192-frame ARM output buffer, yields between files and groups cache lookups in a read transaction. Both runs advanced to the second track, reused 241 of 241 records on restart, restored the queue paused and reported no thermal throttling. The tuned executable was 3,540,796 bytes. The subsequent M4A scanner fallback brought it to 3,541,212 bytes. When MP4 tags fail to parse, the scanner checks for a decodable sample and duration and uses the filename and folder as metadata. The separate TLS proxy, OS and client browser are excluded from engine RSS and CPU. The initial benchmark and the tuned run each used a fresh database. Cache warmth, concurrent activity and the polling interval can affect the measurements. The absence of logged underruns in one short sample does not establish uninterrupted audible playback. Listen with the intended output and repeat during actual library changes.

## USB and Wi-Fi contention

A separate read-only FAT32 USB test on the updated build indexed all 249 MP3s from a private collection in 6.86 seconds on the first scan. With an active SSH copy over Wi-Fi, playback advanced only 9.45 seconds in 30 seconds and ALSA logged three underruns. Reducing the SSH and rsync scheduling priority alone still left one underrun. With the transfer paused before playback, the player advanced 30.05 seconds in 30 seconds, used 19.1% CPU and peaked at 7,800 KiB RSS with zero logged underruns. Restart took 510 ms and reused all 249 records. All tests used muted software output.

An external transfer helper that paused the copy when it detected the audio device opening improved progress to 30.06 seconds, but one underrun remained. That early helper was specific to the installation session. Use the playback-aware sender below for new uploads. The engine does not manage external file transfers or automatically mount removable media.

### Copying while the Pi plays

The original Model B shares its USB bus between the external drive and the Wi-Fi adapter in this setup. During an unrestricted SSH upload, the microphone comparison and ALSA logs showed two interruptions of roughly 173 and 184 ms. Reducing the sending rate on the computer keeps the Pi from receiving large bursts. Lowering the receiver’s scheduling priority alone was insufficient in the earlier tests.

The Rust transport runs on the sending Mac or Linux computer. The Pi engine reports a single playback flag over a private Unix socket. Enable that socket with a systemd drop-in for kept-pi, then reload systemd and restart the service. Run SSH and the engine under the same Pi account. The SSH server must support stream-local forwarding.

```ini
[Service]
RuntimeDirectory=kept-pi
RuntimeDirectoryMode=0700
Environment=KEPT_COPY_SOCKET=/run/kept-pi/playback.sock
```

Build once from the repository root on the sender with Rust 1.88 or later. The transport uses only the Rust standard library, OpenSSH and rsync. Set `PI_HOST` to the SSH destination and `MUSIC_ROOT` to the source directory. The destination Music directory must already be writable.

```sh
mkdir -p engine/target
rustc --edition 2024 -C opt-level=z -C panic=abort -C strip=symbols -C lto \
  engine/pi-copy-ssh.rs -o engine/target/pi-copy-ssh
rsync -rt --ignore-existing -e ./engine/target/pi-copy-ssh \
  --rsync-path='nice -n 15 rsync' "$MUSIC_ROOT/" "$PI_HOST:Music/"
```

The example skips existing files and preserves timestamps. Pause or stop to lift the speed limit. Playback restores the 128 KiB/s ceiling. Override it with a positive integer in `KEPT_COPY_KIB` on the sender. The helper logs elapsed milliseconds, mode changes and cumulative bytes to stderr. Run one copy at a time and scan after copying. Other programs’ traffic is unaffected.

The sender forwards a temporary private socket through the rsync SSH connection. It checks a one-byte reply every 64 KiB or 250 ms of active sending, whichever comes first. This limits how much work can queue ahead of a resume. A missing, malformed or stale reply keeps the cap engaged. The sender retries a broken status connection after five seconds. Neither an application password nor a separate monitoring process is required. With an older Pi engine or unavailable socket, copying remains capped.

To run the standalone transport tests, use `rustc --edition 2024 --test engine/pi-copy-ssh.rs -o engine/target/pi-copy-test && engine/target/pi-copy-test`. Cargo tests cover the engine’s status socket.

### Microphone verification under Wi-Fi load

The first five-minute trial started with an unrestricted upload and switched to a 320 KiB/s ceiling after the two interruptions. The Pi logged no further recoveries on that run. The second five-minute trial used the rsync helper at 256 KiB/s from the start. Playback read from the read-only USB drive while a separate copy went to the SD card. The drive read counter increased after evicting the selected tracks from the file cache. Two browser sessions opened 31 album views in total. The test switched tracks eight times, performed 21 successful seeks and ran two library scans.

The second trial had zero ALSA recoveries. A USB microphone at the headphones captured the output at 16 kHz. Normalized cross-correlation with the local references matched all 900 quarter-second windows outside the command intervals at a threshold of 0.13. No persistent timing jump was detected there. One page reload timed out on a player request and delayed a seek. The retry succeeded, as did ten further refreshes. The recording was processed in memory. This test cannot exclude brief artifacts, especially near intentional transitions.

### USB playback and mobile browsing

With a 21 MiB Wi-Fi upload, a 390×844 browser session opened albums, reloaded the page, sought twice, switched tracks twice and paused and resumed playback from read-only USB. The browser connected through an SSH tunnel. The Pi used the service audio priority. At 192 KiB/s the driver recovered three times and the microphone showed unrequested timing changes. At 128 KiB/s all 91 measured one-second playback windows matched the source in a 95-second capture. Only the two seeks shifted adjacent same-track windows by more than 45 ms. A second run using the rebuilt sender matched 89 of 91 windows. One weak match was at a seek and the other had the same offset as both neighbors. Neither run logged driver recoveries. This check can miss shorter glitches and does not measure physical touch latency.

### Earlier Rust transfer benchmark

A first version sent playback changes without limiting outstanding data. One resume took 750 ms and logged two driver recoveries. It also kept the forwarded socket open after the remote rsync exited. The final transport requests status during the upload and releases the forward after 250 ms without input.

The 16-cycle microphone run played a repeating nine-second MP3 from the SD card while uploading a separate private collection over Wi-Fi. We alternated four seconds paused and four seconds playing using the same control and capture method as the [pause benchmark](#pause-and-resume-under-wi-fi-load). The first confirmed state arrived in 4.76 seconds. Measured sender throughput was 178 KiB/s while confirmed playing and 993 KiB/s while confirmed idle. Two additional periods of unavailable status automatically kept the cap active. These rates count bytes submitted to SSH, including protocol overhead.

Median audible resume was 150 ms and the slowest was 200 ms. No driver recoveries or capture warnings were recorded. One pause edge disagreed with the reference timing by about 121 ms, so the exact pause latency for that cycle is uncertain. The Pi engine peaked at 7,188 KiB RSS. Its ARM binary grew by 9,464 bytes to 3,659,740 bytes. This eliminates the earlier separate Python monitor, sampled at about 13 MiB RSS, and a second SSH session. The standalone Mac transport was 355,440 bytes and used about 2 MiB RSS.

A further five cycles during the same upload had no recoveries. Median and maximum resume times across all 21 cycles were 150 and 200 ms. Across all completed intervals of known status, throughput averaged 176 KiB/s playing and 1,033 KiB/s idle. All 46 uploaded files matched the original SHA-256 checksums. Rsync exited normally and the sender removed its local socket.

### Earlier Python transfer test

An initial automatic trial at 256 KiB/s logged a recovery at a track boundary. The revised helper uses 192 KiB/s during playback and polls less often when playing. To repeat the test, start a long upload to a temporary SD folder, play from a read-only USB library and toggle pause and resume in the browser. Compare consecutive sender byte counts and timestamps against the microphone and the service journal. Check the queue continues advancing after closing both browsers.

With the revised helper, four nine-second pauses averaged 778 KiB/s uncapped. The measured playing intervals averaged 165 KiB/s. These are rates into SSH, including rsync protocol bytes. The first status arrived after 12 seconds. The temporary monitor used about 13 MiB RSS and averaged 1.8% CPU in a sample taken during playback.

The five-minute workload included 31 album views across two browsers, eight track switches, 21 seeks and two library scans. The microphone matched 816 of 818 quarter-second windows outside pauses and command intervals. The two weak matches spanned a fade and automatic advance, with an estimated 75 ms between tracks. The driver logged one recovery during pause. The Mac capture device also reported a buffer overrun around that pause.

A further 95 seconds with buffered microphone capture included two more pause and resume cycles and closing both browsers. All 288 checked windows matched, with no persistent timing step. Both logged recoveries occurred at or during pause, when the device still processes silence. No recoveries were logged during steady music in either revised test. All 41 uploaded files matched the expected sizes. The transfer ran for 421 seconds including startup and a final uncapped stretch after the microphone check.

## Pause and resume under Wi-Fi load

The 32-bit ARM output now drains already-rendered frames, prepares the PCM device and parks the existing writer. Resume wakes that worker with the device still configured. A paused seek holds only its latest replacement queue until resume. Removing the active track wakes the parked worker for shutdown.

For a physical regression check, use a temporary library and a repeating nine-second MP3 made from the seeded test loop below. Copy music to a separate SD folder with the automatic sender. Check its log for uncapped pauses and capped playback. Alternate four seconds paused and four seconds playing over an established HTTPS connection. Sample the headphone PCM status every 250 ms, check the service journal and record the headphone output through a microphone. Match the signal against the source in 10 ms steps using the input capture timestamps. Measure from sending the resume command to the first returning music. This includes Wi-Fi and device latency.

| Pi 1 measurement | Previous | Parked writer |
| --- | ---: | ---: |
| Pause and resume cycles | 6 | 10 |
| Logged recoveries | 4 | 0 |
| Median audible resume | 225 ms | 145 ms |
| Slowest audible resume | 270 ms | 190 ms |

Both trials used the same Wi-Fi upload, with no microphone capture warnings. The revised run had 133 samples in PREPARED state and none in XRUN. Twelve paused seeks left the process at 16 open file descriptors. Removing the paused occurrence closed the device, then playback advanced after eight rapid pause and resume pairs. The ARM executable grew by 1,504 bytes. These small samples describe this setup, and Wi-Fi contention can change the timing.

## Gapless playback

The existing player thread opens one successor and queues it on the same Rodio sink five seconds before the earlier of the catalog and decoder end estimates. Seeking subtracts the starting offset from that deadline. An unknown decoder duration triggers early preparation. Only actual end-of-stream advances playback. Matching audio goes straight to the sink. Other formats are converted to the output rate and channel count before the mixer joins them. No crossfade, whole-track cache, additional worker or new dependency is required. The player updates the SQLite cursor when the renderer takes the next source. Queue edits and scans can revoke a prepared source before that point. An unavailable successor is retried when the current track finishes.

For a physical comparison, generate a three-second seeded noise loop filtered to 400–4,400 Hz at 44.1 kHz stereo. Encode that same loop as MP3, FLAC and WAV, and make a 48 kHz mono FLAC variant. Use an isolated library on the SD card, place the headphones against a microphone and capture at 16 kHz. Repeat the sequence four times. Compare 250 ms microphone windows with the repeated reference by normalized cross-correlation. Measure the change in alignment between windows centered 200 ms before and after each boundary. Also check the window spanning each boundary, the queue index and the ALSA recovery log. For a baseline with accumulating gaps, track the offset from each successive track center.

On the Pi 1, each fresh process played the same twelve three-second stereo files from the SD card. These figures are from one paired run, using process CPU ticks and peak resident memory. Timing shifts are absolute microphone alignment differences across 11 boundaries.

| Measurement | Previous | Gapless |
| --- | ---: | ---: |
| Median shift | 18.56 ms | 0 ms |
| Largest shift | 18.75 ms | 0.19 ms |
| Process CPU | 14.7% | 16.1% |
| Peak RSS | 6,996 KiB | 7,080 KiB |
| ARM executable | 3,639,684 bytes | 3,648,772 bytes |

An initial prototype shifted by up to 4 ms when switching between mono and stereo at different rates. After normalizing before the handoff, the 11-boundary mixed-format repeat had no measurable shift. In a separate 40-track run with 12 scan requests and 211 state reads, all queue indices appeared in order, all 39 boundary windows matched the reference above 0.13 correlation and no ALSA recoveries occurred. Median shift was zero, maximum 0.19 ms, CPU 19.2% and peak RSS 7,900 KiB. A six-track check with two nine-second MP3s exercised delayed preparation. Its five file boundaries also stayed within 0.19 ms. These tests measure continuity within the microphone setup’s resolution. They cannot establish bit-perfect output or remove silence encoded in a file.

### USB handoff under Wi-Fi load

A variable-bit-rate MP3 exposed a case the synthetic files missed. The decoder estimated 296 seconds, but the catalog reported 268 and the file ended around 268.3. Scheduling only by the decoder duration meant the next file was still unopened at the transition. ALSA reported no underrun because the mixer supplied silence.

To reproduce, use a read-only USB library and a track whose decoder estimate exceeds the actual duration by more than five seconds. Upload music to the SD card using the Rust sender. Seek to about 13 seconds before the real end and check how many USB music files the engine has open four seconds before the switch. Align microphone audio to decoded samples on each side. Account for decoder-specific MP3 padding by comparing the reference and engine decodes of the same files before attributing an offset to the handoff.

In a focused repeat on the Pi 1, the file count increased from one to two. The estimated excess between tracks fell from about 28 ms to within 1 ms of the decoded reference. The ARM binary grew by 512 bytes. Inaccurate durations from both sources can still delay preparation.

The five-minute repeat played ten MP3s directly from USB while the Rust sender copied 46 files over Wi-Fi. Two browser sessions at phone and desktop widths made 31 album visits, eight manual track changes, 21 seeks, two pause/resume cycles and two scan requests. Both sessions closed for the final 56 seconds. The sender averaged 164 KiB/s during confirmed playback and 696 KiB/s during the two uncapped pause intervals. The engine averaged 23.9% of the single core and peaked at 8,152 KiB resident.

All 818 quarter-second microphone windows outside pauses and the control exclusion periods (0.75 seconds before through 1.5 seconds after each command) matched the source at a normalized correlation threshold of 0.13. The automatic transition stayed within 1 ms of the decoded reference. No capture warnings, unexpected timing steps over 12 ms or ALSA recoveries were observed. This check can miss very short glitches and does not measure silence during manual changes.

## Headphone underrun recovery

The 32-bit ARM Linux build now feeds Rodio's mixer into an ALSA writer. CPAL 0.16 could repeatedly report POLLERR on a stalled headphone PCM without recovering it. The writer retries interrupted writes through ALSA, preserves unwritten frames and stops on persistent failure so the next play command can reopen the device.

To reproduce on an idle Pi, launch a separate engine on loopback with an empty temporary database and a synthetic 45-second stereo MP3. Set its software volume to zero and replace its queue with 958 copies of the track. Verify the headphone PCM is running. Suspend only the disposable engine process with SIGSTOP for 750 ms, confirm XRUN in the kernel PCM status, then send SIGCONT in a cleanup handler. After two seconds require RUNNING and more than a second of position advance. Repeat three times, then check pause, resume and next. Terminate the test engine and remove the temporary database.

All three forced stalls recovered on the original Model B. Playback consumed 19.4% of one core over the next ten seconds. Peak RSS was 7,636 KiB and the executable was 3,489,860 bytes. The forced gaps are audible in principle. This muted test verifies recovery and forward progress only.

## Web traffic during playback

Set `LimitNICE=-10` in the engine's systemd service under `[Service]` to allow the 32-bit ARM PCM thread to request nice −10. Web requests, scanning and the TLS proxy retain ordinary scheduling priority. Without this allowance the player logs a warning and continues at normal priority.

On the Model B the original stream recovered ten times during the observed session. After raising the live PCM thread's priority, more than three minutes including a track change and a full queue refresh passed without a new recovery. This short observation cannot isolate the cause of the earlier stalls.

A private 958-entry queue took 1.38 seconds over Wi-Fi in one uncompressed request. Subsequent small state updates on an established HTTPS connection took 9–21 ms. The revised player compresses large responses for gzip-capable clients. With an isolated copy of the queue on the Pi, two loopback reads dropped from 256,172 bytes to 51,701 bytes with identical decoded JSON. Loopback latency rose from 120–141 ms to 191–192 ms. Network savings depend on Wi-Fi speed.

## Preparing artwork off the Pi

Large original images can delay playback controls on a single-core board. Use Python 3 and FFmpeg on the machine with the original library. Pass the music directory and a private staging directory outside it.

```sh
python3 engine/prepare-covers.py "$MUSIC_ROOT" "$STAGING"
rsync -rt "$STAGING/thumbnails/" "$PI_HOST:.local/share/kept-pi/data/thumbnails/"
```

Preserve relative paths and modification times when copying the music. The engine checks prepared artwork for sized requests using the relative filename, byte length and modification time in seconds. Unsized requests still serve the original. After a scan the engine generates missing JPEG and non-interlaced PNG previews serially in the background. Preparing them on the Mac is optional. If a replacement preserves both the size and timestamp, remove its cached version before regenerating. A missing preview can also be generated on demand. If decoding fails, originals over 256 KiB are withheld from sized requests. PNG files with an edge over 8,192 pixels and interlaced PNG files need offline conversion for large previews. Schedule transfers while idle.

On the Model B the original web login produced two 4.26 MB cover transfers lasting about 17 seconds each and repeated five-second player timeouts. After preparing 39 images, the largest measured cover transfer in the desktop pass was 22,779 bytes. The browser opened six albums and advanced six tracks on desktop, then repeated at 390 × 844 with a warm image cache. All 214 sampled player requests returned HTTP 200. ALSA reported no recoveries in the post-cache test. This measured browser requests and hardware state without capturing sound or using a physical phone.


## Repeated controls

Six Next commands 80 ms apart on a 958-entry queue caused 638,976 bytes of process writes before separating the playback cursor from the queue. The repeated test after the change wrote 49,152 bytes, measured via the engine's Linux process I/O counters. These counters include SQLite writes and do not measure physical SD flash wear. The six command responses took 41–47 ms on the second pass. A fresh process uses a new queue revision so a connected controller can replace its stale snapshot after a restart. Volume slider changes awaiting transmission collapse to the latest value between transport commands.

In a second live check, separate 1440 × 900 and 390 × 844 browser sessions alternated between opening albums and advancing tracks during a full, unchanged scan. Both controllers retained the same queue revision. All 45 player requests succeeded and the largest transfer was 405 bytes. The two clients also synchronized pause, a ten-second seek and resume. A changed track triggers a new queue snapshot in the synthetic restart and rescan test.

For the automatic preview check, a second isolated engine on the same board indexed a synthetic track and a 2,000 × 2,000 solid-color PNG while the main service continued to play. The preview appeared in about 2.1 seconds and two cached reads took 23 and 15 ms. The synthetic image compresses particularly well. A separate FFmpeg conversion on the Pi took about 14 seconds.

## Seeking and remaining checks

An isolated recovery coincided with restoring playback around 173 seconds into a track. Three immediate retries on that build did not reproduce it. The player now seeks a replacement decoder on the control thread before swapping sinks, leaving the PCM writer available to render. Three subsequent long seeks, a paused ten-second rewind, resume and two browser track changes completed without a logged recovery on the new build. This is a short test. Check the physical output for clicks, gaps and timing during extended listening.
