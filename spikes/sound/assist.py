"""Private encoder endpoint for an explicitly paired low-power host. No TCP listener."""

import argparse
import json
import math
import os
from pathlib import Path
import socketserver
import subprocess

DIM = 512
MAX_REQUEST = 4096
MAX_TEXT = 256
TIMEOUT = 35


def resolve(query, files):
    if set(query) == {"text"}:
        text = query["text"]
        if isinstance(text, str) and 0 < len(text) <= MAX_TEXT:
            return {"text": text}
    elif set(query) == {"key", "end"}:
        end = query["end"]
        if (
            not isinstance(end, (float, int))
            or not math.isfinite(end)
            or not 0 < end <= 604800
        ):
            raise ValueError()
        for row in files.get(query["key"], []):
            path = Path(row["path"])
            try:
                if not path.is_absolute() or path.resolve(strict=True) != path:
                    continue
                stat = path.stat()
            except OSError:
                continue
            if (stat.st_size, stat.st_mtime_ns) == (row["bytes"], row["modified"]):
                return {"file": str(path), "end": end}
    raise ValueError("Unrecognized request")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("socket", type=Path)
    args = parser.parse_args()
    os.umask(0o077)
    encoder = os.environ["KEPT_SOUND_ENCODER"]
    files = {}
    for row in json.loads((Path(os.environ["LAB"]) / "full/sources.json").read_text()):
        files.setdefault(row["key"], []).append(row)

    class Handler(socketserver.StreamRequestHandler):
        def handle(self):
            self.connection.settimeout(5)
            try:
                data = self.rfile.readline(MAX_REQUEST)
                if not data.endswith(b"\n"):
                    return
                request = resolve(json.loads(data), files)
                result = subprocess.run(
                    [encoder],
                    input=json.dumps(request).encode(),
                    capture_output=True,
                    timeout=TIMEOUT,
                    check=True,
                )
                if len(result.stdout) == DIM * 4:
                    self.wfile.write(result.stdout)
            except (
                OSError,
                ValueError,
                TypeError,
                OverflowError,
                subprocess.SubprocessError,
            ):
                return

    with socketserver.UnixStreamServer(str(args.socket), Handler) as server:
        try:
            server.serve_forever()
        finally:
            args.socket.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
