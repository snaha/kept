"""Build a private offline By sound pack. Inputs and installed Kept profiles stay untouched."""

import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
MODEL = HERE.parents[1] / "engine" / "sound-model"
AUDIO = {
    ".mp3",
    ".flac",
    ".m4a",
    ".m4b",
    ".aac",
    ".ogg",
    ".oga",
    ".wav",
    ".aif",
    ".aiff",
    ".opus",
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument(
        "--music",
        type=Path,
        action="append",
        help="Root to scan read-only. Repeat for multiple folders.",
    )
    parser.add_argument("--checkpoint", type=Path, help="Local CLAP unfused checkpoint")
    parser.add_argument(
        "--indexed",
        type=Path,
        help="Reuse a previously built LAB with full/ and general/",
    )
    parser.add_argument("--prompt", action="append", default=[])
    args = parser.parse_args()
    roots = [p.resolve(strict=True) for p in (args.music or [])]
    if bool(roots) == bool(args.indexed) or (roots and not args.checkpoint):
        parser.error("Use --music with --checkpoint, or --indexed")
    if any(not root.is_dir() for root in roots):
        parser.error("Expected music directories")
    out = args.output.resolve()
    if out.exists() or any(out.is_relative_to(root) for root in roots):
        parser.error("Choose a new private directory outside the music folders")
    import onnxruntime

    ort = next(
        p
        for p in (Path(onnxruntime.__file__).parent / "capi").glob("libonnxruntime.*")
        if p.name.endswith(".dylib") or ".so" in p.name
    )
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg or not shutil.which("ffprobe"):
        parser.error("Install ffmpeg and ffprobe")
    os.umask(0o077)
    out.parent.mkdir(parents=True, exist_ok=True)
    env = dict(
        os.environ,
        HF_HUB_OFFLINE="1",
        TOKENIZERS_PARALLELISM="false",
        PYTHONDONTWRITEBYTECODE="1",
    )
    with tempfile.TemporaryDirectory(dir=out.parent) as tmp:
        pack = Path(tmp) / "pack"
        pack.mkdir()
        (pack / "general").symlink_to(
            (args.indexed / "general" if args.indexed else args.checkpoint).resolve(
                strict=True
            )
        )
        env["LAB"] = str(pack)

        def run(script, *params, stdin=None):
            subprocess.run(
                [sys.executable, HERE / script, *params],
                check=True,
                input=stdin,
                env=env,
            )

        if roots:
            files = sorted(
                {
                    str(p.resolve())
                    for root in roots
                    for p in root.rglob("*")
                    if p.suffix.lower() in AUDIO
                    and p.is_file()
                    and p.resolve().is_relative_to(root)
                }
            )
            if not files:
                parser.error("No recordings found")
            run("index-passages.py", stdin=json.dumps(files).encode())
            run("timeline-signals.py")
            run("passage-index.py")
        else:
            (pack / "full").symlink_to((args.indexed / "full").resolve(strict=True))
        run("export-onnx.py")
        run(
            "portable-index.py",
            pack / "sound.sqlite",
            *[item for p in args.prompt for item in ("--prompt", p)],
        )
        subprocess.run(
            [
                "cargo",
                "build",
                "--locked",
                "--release",
                "--manifest-path",
                MODEL / "Cargo.toml",
            ],
            check=True,
            env=env,
        )
        runtime = pack / "runtime"
        runtime.mkdir()
        shutil.copy2(MODEL / "target/release/kept-sound-model", runtime)
        shutil.copy2(ort, runtime / "ort")
        (runtime / "ffmpeg").symlink_to(Path(ffmpeg).resolve())
        shutil.copy2(HERE / "with-sound.sh", pack / "with-sound")
        (pack / "with-sound").chmod(0o700)
        run("check-portable-model.py")
        pack.rename(out)
    print("Sound pack ready. Launch Kept with the with-sound wrapper.")


if __name__ == "__main__":
    main()
