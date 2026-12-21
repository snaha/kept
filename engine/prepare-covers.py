"""Generate optional Pi thumbnails from a local library mirror with preserved mtimes."""
import argparse
import hashlib
import os
from pathlib import Path
import subprocess
import tempfile

NAMES = {"cover.jpg", "cover.jpeg", "folder.jpg", "front.jpg", "cover.png", "folder.png"}
SIZE = 192
QUALITY = 6


def prepare(root, output):
    output.mkdir(parents=True, exist_ok=True)
    count = 0
    for path in root.rglob("*"):
        if path.name.lower() not in NAMES or path.is_symlink() or not path.is_file():
            continue
        key = hashlib.md5(os.fsencode(path.relative_to(root))).hexdigest()
        stat = path.stat()
        target = output / f"{key}-{stat.st_size}-{int(stat.st_mtime)}.jpg"
        if not target.exists():
            with tempfile.TemporaryDirectory(dir=output) as temp:
                image = Path(temp) / "cover.jpg"
                subprocess.run([
                    "ffmpeg", "-nostdin", "-loglevel", "error", "-i", str(path),
                    "-frames:v", "1", "-vf", f"scale={SIZE}:{SIZE}:force_original_aspect_ratio=decrease",
                    "-q:v", str(QUALITY), str(image)
                ], check=True, stderr=subprocess.DEVNULL)
                image.replace(target)
        count += 1
    print(f"Prepared {count} covers")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("music", type=Path)
    parser.add_argument("data", type=Path)
    args = parser.parse_args()
    prepare(args.music.resolve(strict=True), args.data / "thumbnails")
