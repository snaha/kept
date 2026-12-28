"""Pack full recordings as continuous time intervals and a private search matrix."""

import json
from pathlib import Path
import os
import subprocess
import numpy as np
from scipy.signal import find_peaks

LAB = Path(os.environ["LAB"])
STORE = LAB / "full"
RATE = 48000
SECONDS = 10
METER_RATE = 10
CHANNELS = ("vocal", "drum", "bass")
EPS = 1e-8
PERCENT = 100
MEDIAN = 50
QUANT = 25
MIN_BINS = 3


def overlap(ranges, t, end):
    return min(
        1, sum(max(0, min(end, b) - max(t, a)) for a, b in ranges) / max(EPS, end - t)
    )


def standardize(x):
    mid = np.median(x, axis=0)
    width = np.maximum(EPS, np.median(abs(x - mid), axis=0) * 1.4826)
    return (x - mid) / width


def calibrated(x):
    return np.clip(np.round(MEDIAN + QUANT * standardize(x)), 0, PERCENT).astype(int)


def curve(db):
    padded = np.pad(db, (0, (-len(db)) % METER_RATE), constant_values=-100.0)
    peak = padded.reshape(-1, METER_RATE).max(1)
    return (
        np.clip(np.round((peak + 65) * PERCENT / 65), 0, PERCENT).astype(int).tolist()
    )


def changes(embeddings, signals, duration):
    if len(embeddings) < MIN_BINS:
        return []
    novelty = 1 - (embeddings[1:] * embeddings[:-1]).sum(1)
    peaks = find_peaks(novelty, distance=2, prominence=0.05)[0] + 1
    boundaries = []
    for p in peaks:
        nearest = min(signals, key=lambda t: abs(t - p * SECONDS), default=p * SECONDS)
        t = nearest if abs(nearest - p * SECONDS) <= SECONDS / 2 else p * SECONDS
        if 0 < t < duration:
            boundaries.append(round(float(t), 1))
    return boundaries


def main():
    files = json.loads((STORE / "files.json").read_text())
    signals = json.loads((STORE / "signals.json").read_text())
    files = [
        r
        for r in files
        if r["key"] in signals and (STORE / (r["key"] + ".npz")).exists()
    ]
    if not files:
        raise ValueError("No complete recordings to index")
    native = (
        {
            item["path"]: json.loads((LAB / f"native-{i}.json").read_text())
            for i, item in enumerate(json.loads((LAB / "display.json").read_text()))
            if (LAB / f"native-{i}.json").exists()
        }
        if (LAB / "display.json").exists()
        else {}
    )
    vectors = []
    levels = []
    bass = []
    rows = []
    offset = 0
    seconds = 0
    for i, r in enumerate(files):
        with np.load(STORE / (r["key"] + ".npz")) as f:
            x = f["features"]
            db = f["db"]
            length = float(f["samples"]) / RATE
            seconds += length
            assert len(x) == int(np.ceil(length / SECONDS)) and len(x) > 0
            assert np.isfinite(x).all() and np.isfinite(db).all()
        vectors.append(x)
        db = np.maximum(db, -85)
        levels.extend(
            [
                float(np.mean(db[j : j + METER_RATE * SECONDS]))
                for j in range(0, len(db), METER_RATE * SECONDS)
            ]
        )
        path = Path(r["path"])
        stat = path.stat()
        if stat.st_size != r["bytes"] or stat.st_mtime_ns != r["modified"]:
            raise ValueError("Recording changed during analysis. Rebuild the index.")
        if path.suffix.lower() == ".m4a":
            probe = subprocess.run(
                [
                    "ffprobe",
                    "-v",
                    "error",
                    "-protocol_whitelist",
                    "file,pipe",
                    "-select_streams",
                    "a:0",
                    "-show_entries",
                    "stream=codec_name,time_base,duration_ts,sample_rate,channels,bits_per_raw_sample",
                    "-of",
                    "json",
                    str(path),
                ],
                capture_output=True,
                check=True,
            )
            codec = json.loads(probe.stdout)["streams"][0]
            if (
                codec["codec_name"] == "alac"
                and codec["time_base"] == "1/" + codec["sample_rate"]
                and codec.get("bits_per_raw_sample") == "16"
            ):
                r["pcm"] = [
                    int(codec["sample_rate"]),
                    codec["channels"],
                    codec["duration_ts"],
                ]
        signal = signals[r["key"]]
        info = native.get(r["path"], {})
        boundaries = changes(x, signal["changes"], length)
        sections = [
            round(b[0], 1)
            for b in info.get("sections", [])
            if 0 < round(b[0], 1) < length
        ]
        pulse = signal["pulse"]
        energy = signal["bass"]
        bass.extend((energy + [energy[-1]] * len(x))[: len(x)])
        tempo = [v[0] for v in pulse if v[0]]
        bpm = round(info.get("bpm", np.median(tempo) if tempo else 0))
        rows.append(
            dict(
                id=i,
                offset=offset,
                n=len(x),
                duration=round(length, 5),
                bpm=bpm,
                points=sections or boundaries,
                apple=bool(sections),
                wave=curve(db),
                tempo=([v[0] for v in pulse] + [0] * len(x))[: len(x)],
                copy=r["key"][:16],
            )
        )
        offset += len(x)
    matrix = np.vstack(vectors).astype("f")
    axes = np.load(STORE / "axes.npy")
    activity_scores = matrix @ axes.T
    bass_axis = CHANNELS.index("bass")
    activity_scores[:, bass_axis] = standardize(
        activity_scores[:, bass_axis]
    ) + standardize(np.asarray(bass))
    scores = calibrated(activity_scores)
    level = calibrated(np.asarray(levels))
    assert len(level) == len(matrix)
    for r, item in zip(rows, files, strict=True):
        info = native.get(item["path"], {})
        start = r["offset"]
        stop = start + r["n"]
        activity = scores[start:stop].copy()
        for k, name in enumerate(CHANNELS):
            if name in info:
                for j in range(r["n"]):
                    a = j * SECONDS
                    activity[j, k] = round(
                        PERCENT
                        * overlap(info[name], a, min(a + SECONDS, r["duration"]))
                    )
        r["traits"] = np.column_stack([activity, level[start:stop]]).tolist()
    (STORE / "sources.json").write_text(json.dumps(files))
    np.save(STORE / "matrix.npy", matrix)
    (STORE / "library.json").write_text(
        json.dumps(rows, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    )
    print(
        "files, seconds, windows, boundaries, tempo",
        len(rows),
        seconds,
        len(matrix),
        sum(len(r["points"]) for r in rows),
        sum(bool(r["bpm"]) for r in rows),
    )


if __name__ == "__main__":
    main()
