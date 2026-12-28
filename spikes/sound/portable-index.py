"""Publish an offline index or bind a copy to relocated files. Never edit music."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import tempfile

PROMPTS = [
    "Quiet piano with strings",
    "Warm acoustic guitar",
    "Heavy distorted guitars",
    "Dreamy synthesizers",
    "A quiet passage without drums",
    "Layered vocal harmonies",
    "Warm jazz with a walking bass",
    "Spacious electronic textures",
    "Fast percussion and deep bass",
    "An intimate solo vocal",
    "A slow and melancholy melody",
    "A joyful rhythmic dance track",
]
FIELDS = ("duration", "points", "wave", "apple", "bpm")
DIM = 512


def bind(db, path, key, stat):
    # No absolute paths, song titles or catalog IDs in the transferable index.
    location = hashlib.md5(os.fsencode(path), usedforsecurity=False).hexdigest()
    db.execute(
        "INSERT OR REPLACE INTO binding VALUES(?,?,?,?)",
        (location, key, stat.st_size, stat.st_mtime_ns),
    )


def rebind(db, paths):
    sizes = dict(db.execute("SELECT key,size FROM binding"))
    db.execute("DELETE FROM binding")
    for item in paths:
        path = Path(item).resolve(strict=True)
        stat = path.stat()
        if stat.st_size not in sizes.values():
            continue
        with path.open("rb") as stream:
            key = hashlib.file_digest(stream, "sha256").hexdigest()
        if (
            sizes.get(key) == stat.st_size
            and path.stat().st_mtime_ns == stat.st_mtime_ns
        ):
            bind(db, path, key, stat)


def publish(db, extra):
    import numpy as np
    import torch
    from transformers import ClapModel, ClapProcessor

    root = Path(os.environ["LAB"])
    full = root / "full"
    rows = json.loads((full / "library.json").read_text())
    files = json.loads((full / "sources.json").read_text())
    matrix = np.load(full / "matrix.npy", mmap_mode="r")
    db.executescript("""
        PRAGMA user_version=1;
        CREATE TABLE recording(key TEXT PRIMARY KEY, timeline TEXT NOT NULL, windows BLOB NOT NULL);
        CREATE TABLE binding(location TEXT PRIMARY KEY, key TEXT NOT NULL, size INTEGER, modified INTEGER);
        CREATE TABLE quick(key TEXT PRIMARY KEY, timeline TEXT NOT NULL, scores BLOB NOT NULL);
        CREATE TABLE prompt(text TEXT PRIMARY KEY, vector BLOB NOT NULL);
    """)
    for r, f in zip(rows, files, strict=True):
        path = Path(f["path"]).resolve()
        stat = path.stat()
        if (stat.st_size, stat.st_mtime_ns) != (f["bytes"], f["modified"]) or f["key"][
            :16
        ] != r["copy"]:
            raise ValueError(
                "Recording or index generation changed. Rebuild before publishing."
            )
        start = r["offset"]
        m = matrix[start : start + r["n"]]
        if m.shape != (len(r["traits"]), DIM) or not np.isfinite(m).all():
            raise ValueError("Misaligned windows")
        timeline = {k: r[k] for k in FIELDS}
        timeline["traits"] = [v[:3] for v in r["traits"]]
        db.execute(
            "INSERT OR IGNORE INTO recording VALUES(?,?,?)",
            (
                f["key"],
                json.dumps(timeline, allow_nan=False),
                m.astype("<f4").tobytes(),
            ),
        )
        bind(db, path, f["key"], stat)
    model = ClapModel.from_pretrained(root / "general", local_files_only=True).eval()
    proc = ClapProcessor.from_pretrained(root / "general", local_files_only=True)
    scores = []
    with torch.inference_mode():
        for text in dict.fromkeys(PROMPTS + extra):
            if not text.strip() or len(text) > 256:
                raise ValueError("Invalid saved search")
            v = model.get_text_features(
                **proc(
                    text=[text], truncation=True, max_length=256, return_tensors="pt"
                )
            )
            scores.append(matrix @ v.numpy()[0])
            db.execute(
                "INSERT INTO prompt VALUES(?,?)",
                (text, v.numpy().astype("<f4").tobytes()),
            )

    # Keep the small summaries together. A saved search can skip the full matrix.
    # Run calibration, album filtering and ranking against the live subset on device.
    for r, f in zip(rows, files, strict=True):
        a, b = r["offset"], r["offset"] + r["n"]
        summary = dict(duration=r["duration"], traits=[v[:3] for v in r["traits"]])
        data = np.stack([values[a:b] for values in scores]).astype("<f4")
        db.execute(
            "INSERT OR IGNORE INTO quick VALUES(?,?,?)",
            (f["key"], json.dumps(summary), data.tobytes()),
        )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument("--from-index", type=Path)
    parser.add_argument(
        "--snapshot",
        type=Path,
        help="Export a consistent copy of a desktop index for another device",
    )
    parser.add_argument(
        "--files", type=Path, help="Local JSON file list for re-binding"
    )
    parser.add_argument("--prompt", action="append", default=[])
    args = parser.parse_args()
    if args.snapshot and (args.from_index or args.files or args.prompt):
        parser.error("Use --snapshot on its own")
    if bool(args.from_index) != bool(args.files):
        parser.error("Supply both --from-index and --files")
    if args.output.exists():
        parser.error("Use a new output file")
    with tempfile.TemporaryDirectory(dir=args.output.parent) as tmp:
        target = Path(tmp) / "sound.sqlite"
        db = sqlite3.connect(target)
        try:
            db.execute("PRAGMA trusted_schema=OFF")
            if args.from_index or args.snapshot:
                source = args.from_index or args.snapshot
                # macOS SQLite may need to create the shared-memory sidecar
                # when the last desktop WAL writer has closed.
                mode = "rw" if args.snapshot else "ro"
                src = sqlite3.connect(
                    source.resolve().as_uri() + "?mode=" + mode, uri=True
                )
                try:
                    src.execute("PRAGMA query_only=ON")
                    src.backup(db)
                finally:
                    src.close()
                # A desktop writer may be live and using WAL. Transfer just one file,
                # with the saved-score rows together for low-memory Pi searches.
                db.execute("PRAGMA journal_mode=DELETE")
                if db.execute(
                    "SELECT 1 FROM sqlite_master WHERE name='quick' AND type='view'"
                ).fetchone():
                    db.executescript("""
                        DROP VIEW quick;
                        CREATE TABLE quick(key TEXT PRIMARY KEY,timeline TEXT,scores BLOB);
                        INSERT INTO quick SELECT key,json_object('duration',json_extract(timeline,'$.duration'),
                            'traits',json_extract(timeline,'$.traits')),scores FROM recording
                            WHERE key IN (SELECT key FROM binding);

                        DROP TABLE generation;
                    """)
                    if db.execute(
                        "SELECT 1 FROM sqlite_master WHERE name='recording' AND type='view'"
                    ).fetchone():
                        db.executescript("""
                            CREATE TABLE exported(key TEXT PRIMARY KEY,timeline TEXT,windows BLOB);
                            INSERT INTO exported SELECT key,timeline,windows FROM recording WHERE key IN (SELECT key FROM binding);
                            DROP VIEW recording;
                            ALTER TABLE exported RENAME TO recording;
                            DROP TABLE vectors;
                            DROP TABLE traits;
                            DROP TABLE unreadable;
                            DROP TABLE IF EXISTS detached;
                            DROP TABLE IF EXISTS pending;
                            VACUUM;
                        """)
                    else:
                        db.execute(
                            "DELETE FROM recording WHERE key NOT IN (SELECT key FROM binding)"
                        )
                if args.files:
                    rebind(db, json.loads(args.files.read_text()))
            else:
                publish(db, args.prompt)
            count = db.execute("SELECT count(*) FROM binding").fetchone()[0]
            if not count:
                raise ValueError("No matching recordings")
            db.commit()
        finally:
            db.close()
        os.chmod(target, 0o600)
        os.link(target, args.output)
        print("Indexed recordings:", count)


if __name__ == "__main__":
    main()
