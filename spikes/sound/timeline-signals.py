"""Estimate local pulse, its reliability and spectral change on the full timeline."""

import json
import os
import subprocess
from scipy.fft import rfft
from pathlib import Path
import numpy as np
from scipy.signal import correlate, find_peaks

LAB = Path(os.environ["LAB"]) / "full"
STEP = 10
RATE = 8000
FFT = 512
HOP = 256
BANDS = 96
BATCH = 256
FPS = RATE / HOP
TEMPO_LOW = 60
TEMPO_HIGH = 190
SECONDS = 60
RADIUS = 12
EPS = 1e-8
MIN_SECONDS = 4
CONFIDENCE = 0.2
# Band indices from the local 8 kHz log-energy spectrogram.
LOW = slice(1, 8)
MIDS = slice(15, 65)


def pulse(flux):
    if len(flux) < FPS * MIN_SECONDS:
        return 0, 0
    a = flux - flux.mean()
    c = correlate(a, a, mode="full", method="fft")[len(a) - 1 :]
    if c[0] < EPS:
        return 0, 0
    c /= c[0]
    lo = round(FPS * SECONDS / TEMPO_HIGH)
    hi = round(FPS * SECONDS / TEMPO_LOW)
    lag = lo + int(c[lo : hi + 1].argmax())
    if c[lag] < CONFIDENCE:
        return 0, 0
    left, mid, right = c[lag - 1 : lag + 2]
    off = np.clip((left - right) / (2 * (left - 2 * mid + right) + EPS), -0.5, 0.5)
    return int(round(FPS * SECONDS / (lag + off))), round(float(c[lag]), 2)


def measure(x):
    delta = np.diff(x.astype("f"), axis=0)
    flux = np.maximum(delta, 0).mean(axis=1)
    summary = []
    for start in range(0, len(x), round(FPS)):
        summary.append(x[start : start + round(FPS)].mean(0))
    values = np.stack(summary)
    changes = np.zeros(len(values))
    for k in range(MIN_SECONDS, len(values) - MIN_SECONDS):
        changes[k] = np.linalg.norm(
            values[k - MIN_SECONDS : k].mean(0) - values[k : k + MIN_SECONDS].mean(0)
        )
    peaks = find_peaks(
        changes, distance=RADIUS, prominence=max(1, np.percentile(changes, 80) * 0.55)
    )[0]
    pulse_grid = []
    bass = []
    for j in np.arange(0, len(x), STEP * FPS):
        start = max(0, round(j + (STEP / 2 - RADIUS) * FPS))
        end = min(len(flux), round(j + (STEP / 2 + RADIUS) * FPS))
        block = x[int(j) : round(j + STEP * FPS)]
        contrast = block[:, LOW].max(1).astype("f") - block[:, MIDS].mean(1)
        bass.append(round(float(np.median(contrast)), 2))
        pulse_grid.append(pulse(flux[start:end]))
    return dict(
        pulse=pulse_grid,
        bass=bass,
        changes=[round(float(t * round(FPS) / FPS), 2) for t in peaks],
    )


WINDOW = np.hanning(FFT).astype("f")
EDGES = np.round(np.geomspace(1, FFT // 2 - BANDS, BANDS)).astype(int) + np.arange(
    BANDS
)


def spectrum(source):
    stream = isinstance(source, bytes)
    cmd = [
        "ffmpeg",
        "-nostdin",
        "-v",
        "error",
        "-threads",
        "1",
        "-protocol_whitelist",
        "file,pipe",
        "-i",
        "pipe:0" if stream else source,
        "-vn",
        "-ac",
        "1",
        "-ar",
        str(RATE),
        "-f",
        "f32le",
        "-",
    ]
    raw = subprocess.run(
        cmd,
        input=source if stream else None,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        check=True,
    ).stdout
    pcm = np.frombuffer(raw, dtype="<f")
    if len(pcm) < FFT:
        raise ValueError("Insufficient samples")
    frames = np.lib.stride_tricks.sliding_window_view(pcm, FFT)[::HOP]
    blocks = []
    for pos in range(0, len(frames), BATCH):
        power = np.abs(rfft(frames[pos : pos + BATCH] * WINDOW)) ** 2
        energy = np.add.reduceat(power, EDGES, axis=1)
        blocks.append(np.clip(128 + 8 * np.log(energy + 1e-10), 0, 255).astype("uint8"))
    return np.concatenate(blocks)


def main():
    files = json.loads((LAB / "files.json").read_text())
    out = {}
    for i, r in enumerate(files):
        if r["key"] in out:
            continue
        if not (LAB / (r["key"] + ".npz")).exists():
            continue
        try:
            out[r["key"]] = measure(spectrum(r["path"]))
        except (subprocess.CalledProcessError, ValueError):
            print("failure", i)
    (LAB / "signals.json").write_text(json.dumps(out))
    print(len(out), sum(len(r["changes"]) for r in out.values()))


if __name__ == "__main__":
    main()
