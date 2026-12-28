# Local Dig sound search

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
