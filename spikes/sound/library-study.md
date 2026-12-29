# By sound in Kept 0.10.0

## Native engine

### Desktop

Install the native desktop app and choose **Dig → By sound**. Apple Silicon Mac, Linux x64 and Linux ARM64 builds include CLAP, ONNX Runtime, the Rust encoder and the decoder. No Python, model download, account or API key is required at runtime. The bundle occupies approximately 627 MiB before compression.

Kept starts indexing the current local catalog after it settles. Automatic analysis is disabled on Raspberry Pi, below four available logical CPUs or below 4 GiB of RAM. Use a desktop host or an exported index there. A private database named `sound-clap-v2.sqlite` lives alongside the profile’s Rust catalog. Music is opened for reading. Detached recordings disappear from search immediately. Kept retains their local analysis for 30 days so reconnecting a drive can reuse it. On a first scan, Dig holds the latest query until ten songs are searchable or a smaller library finishes. Adding music keeps previously indexed collections searchable. If indexing pauses, waits to retry or ends early, available results remain usable. Progress shows analyzed and searchable counts separately. The time estimate uses the observed pace of ten-second audio windows and restarts after playback or a catalog change. Kept keeps existing results usable as more recordings are indexed. Search again to include newly available tracks. A scan that removes or replaces a source causes Kept to recheck in-flight results against the new catalog.

The background process yields to native playback and the desktop analysis pause setting. It resumes after playback or a manual pause ends. Scans reuse completed analysis, recalculate activity levels across the updated collection and retry temporary failures. Unsupported files are skipped until their size or modification time changes. Keep the profile database private. It contains hashes and audio-derived features.

For development, run `pnpm --dir desktop ffmpeg` and `pnpm --dir desktop build:sound` before starting Kept. Building requires Rust 1.92+, Python 3.13 with venv and an internet connection for dependencies and the pinned model. KEPT_SOUND_CHECKPOINT selects an existing directory containing the complete pinned checkpoint. KEPT_SOUND_PYTHON selects an already provisioned interpreter. Distribution builds run the model step automatically. The build checks hashes and compares both exported encoders and the assembled helper with PyTorch. The packaged smoke test takes the engine executable and resources directory as arguments.

### Clients and standalone hosts

Kept’s desktop, phone listening and control views share that host’s index and authenticated search endpoint. Browsers need no model. External music servers that do not advertise this capability keep their existing Dig experience.

| Host configuration | Search | More like this moment |
| --- | --- | --- |
| Local encoder and index | Free text, saved phrases and traits | Up to 15 seconds before the playhead |
| Index with a paired encoder | Same, with new queries sent to the paired machine | The paired machine reads its own matching file |
| Index alone | Saved phrases and traits | Approximation using indexed windows |

Songs favors sustained matches. Sections ranks individual ten-second windows. Coverage estimates the share of time above a relative threshold in the collection. It does not measure confidence. The three lanes estimate vocal, drum and bass activity. Exact copies share analysis.

### Optional manual pack for standalone use or pairing

Use a trusted local copy of [CLAP HTSAT unfused](https://huggingface.co/laion/clap-htsat-unfused), including its processor and tokenizer. Check the checkpoint’s terms before redistribution. Set CHECKPOINT to that directory, MUSIC to the library and PACK to a new private directory outside the library. Run the following from the checkout with Python 3.11+, NumPy, SciPy, PyTorch, Transformers 4.x, ONNX and ONNX Runtime installed. The build also needs Cargo (tested with Rust 1.92), ffmpeg and ffprobe. The tested Python combination used PyTorch 2.10 and Transformers 4.53.1. Use an ONNX Runtime wheel containing the shared library for the host. The Rust helper uses the 1.22 API.

```sh
python3 spikes/sound/prepare.py "$PACK" --music "$MUSIC" --checkpoint "$CHECKPOINT"
"$PACK/with-sound" pnpm --dir desktop dev
```

Repeat --music for additional folders. Add --prompt "your phrase" for each extra offline search. To reuse an existing prototype index, replace the music and checkpoint arguments with --indexed "$LAB". Keep the referenced directories and ffmpeg installation in place. The wrapper can also launch a native Kept executable directly. Quit any running instance of the same profile first and select the indexed folders in Kept.

Preparation reads the recordings, computes full-precision embeddings on Metal or CPU, exports the two ONNX encoders and builds the local helper. It can take substantial time and memory. Run it outside listening sessions. Search uses Rust and the optional helper. Python is only needed for preparation and the optional pairing service.

Only current catalog files with matching bindings, sizes and modification times qualify. The manual pack takes precedence over automatic indexing. To update a manual pack after adding or changing music, prepare a new pack and restart with its wrapper. Keep the pack private. It contains paths, hashes, prompts and derived audio data. Only run executables built locally from trusted sources.

### Use a prepared index on a Pi

For full automatic updates on a low-power device, open the desktop host’s listening or control URL from the Pi. The desktop owns the model and index.

For a standalone Pi, use the manual pack’s sound.sqlite or export a consistent snapshot of the desktop database. Set DESKTOP_INDEX to sound-clap-v2.sqlite and COPY to a new file in a private directory. Use the export command even if the desktop is running so committed changes in the write-ahead log travel with the snapshot.

```sh
python3 spikes/sound/portable-index.py "$COPY" --snapshot "$DESKTOP_INDEX"
```

Transfer only the exported database to a protected directory on the Pi. Repeat the export and binding after library changes. Standalone snapshots do not sync automatically.  The index omits plaintext paths and titles but still contains sensitive hashes and features. If the files have moved, put a JSON array of absolute local filenames in FILES on the destination. Use Python 3.11+ and the standalone portable-index.py script to verify the local bytes by SHA-256 and write a new index. Set COPY to the transferred database and INDEX to a new file outside the music folder.

```sh
python3 portable-index.py "$INDEX" --from-index "$COPY" --files "$FILES"
KEPT_SOUND_INDEX="$INDEX" ./start.sh "$MUSIC"
```

The second command runs from the extracted Pi bundle. Alternatively put sound.sqlite beside the engine database before startup. Do not replace a live database. For offline use, start with the saved phrases. These reuse full-precision window scores and still rank against the active catalog. Free-form and reference searches can load the full matrix. Each cache limits vector data to 80 MiB on 32-bit hosts or 512 MiB on 64-bit hosts. Larger collections can exceed this budget. The timeline, catalog and encoder use additional memory.

### Optional private pairing

Use an optional manual pack with the same recordings as the Pi and a trusted SSH connection with Unix socket forwarding enabled. Create a fresh owner-only temporary directory on each host with mktemp -d. Choose short absolute socket filenames inside them. Set LOCAL_SOCKET to the encoder-side filename and PI_SOCKET to the Pi-side filename. Start the encoder on the computer holding the pack and original files, then run SSH in another terminal on that computer.

```sh
"$PACK/with-sound" python3 spikes/sound/assist.py "$LOCAL_SOCKET"
ssh -N -o ExitOnForwardFailure=yes -R "$PI_SOCKET:$LOCAL_SOCKET" "$PI_HOST"
```

Start the Pi host with both variables set.

```sh
KEPT_SOUND_SOCKET="$PI_SOCKET" KEPT_SOUND_INDEX="$INDEX" ./start.sh "$MUSIC"
```

The helper receives a phrase or recording key and timestamp and returns an embedding. Audio stays on the encoder computer. The Pi still ranks locally. Keep both processes running while paired. If the connection drops, reconnect or restart without KEPT_SOUND_SOCKET for offline mode. Stop SSH and the helper and remove the temporary sockets after use.

## Legacy Mac compatibility experiment

This experiment runs in an unpackaged Mac compatibility checkout with local Navidrome playback. Use a separate test profile. Stop Kept before building or changing the index. Use a fresh private directory when changing checkpoints or processing. Keep model files, paths, index data and logs under ignored fixtures.

From the repository root, set `export LAB="$PWD/spikes/sound/fixtures/local/traits"` and create `"$LAB/tmp"`. Use an Apple Silicon Python 3.11+ environment with NumPy, SciPy, PyTorch with Metal and Transformers 4.x. Install ffmpeg and ffprobe. Stage [CLAP](https://huggingface.co/laion/clap-htsat-unfused) in `$LAB/general`. Save an array of absolute paths to local recordings as `$LAB/input.json`.

```sh
python3 spikes/sound/index-passages.py < "$LAB/input.json"
python3 spikes/sound/timeline-signals.py
python3 spikes/sound/passage-index.py
python3 -c 'import sys; print(sys.executable)' > "$LAB/interpreter"
pnpm --dir desktop navidrome
KEPT_EDITION=compat pnpm --dir desktop dev
```

Choose the indexed folders in Kept. Only files present in the local catalog and index can appear. Exact copies share analysis. For optional Apple Music Understanding annotations, copy full/files.json to display.json under LAB, run the compiled measure.swift with LAB as its argument and repack with passage-index.py.

Songs favors sustained matches. Sections ranks individual ten-second windows. Coverage measures time above a relative threshold across the indexed collection. It is an estimate, not confidence. The activity lanes estimate vocals, drums and bass. More like this moment uses up to 15 seconds before the playhead.

For optional on-demand analysis, stage the [MLX conversion](https://huggingface.co/rtikw/MOSS-Music-8B-Instruct-4bit/tree/6b3e335a0e6ee62ea102d8d11521a7b435012618) in mlx-moss and the [port](https://github.com/dthinkr/MOSS-Music/tree/d87d73aaa640a6d31fe85726562496998879f042) in moss-src under LAB with its Python dependencies installed. The sandboxed worker requests instrument and texture flags offline. Model weights and recordings are never bundled.
