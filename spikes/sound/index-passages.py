"""Dense, bounded-memory music and audio analysis. No source writes."""

from pathlib import Path
import hashlib
import json
import os
import subprocess
import sys
import time
import numpy as np
import torch
from transformers import ClapModel, ClapProcessor

ROOT = Path(os.environ["LAB"])
STORE = ROOT / "full"
RATE = 48000
SECONDS = 10
N = RATE * SECONDS
FFT = 1024
HOP = 480
BATCH = 16
BYTES = 4
PER_SECOND = 10
TINY = 1e-10
STRIDE = 50


def frontend(waves, mel):
    x = torch.from_numpy(waves)
    stft = torch.stft(
        x, n_fft=FFT, hop_length=HOP, window=torch.hann_window(FFT), return_complex=True
    )
    spec = stft.abs().square().transpose(1, 2)
    features = 10 * torch.log10((spec @ mel).clamp_min(TINY))
    power = x.reshape(len(x), SECONDS * PER_SECOND, -1).square().mean(-1)
    level = 10 * torch.log10(power.clamp_min(TINY))
    return features[:, None], level.numpy()


def decode(path):
    cmd = [
        "ffmpeg",
        "-v",
        "error",
        "-nostdin",
        "-threads",
        "1",
        "-protocol_whitelist",
        "file,pipe",
        "-i",
        path,
        "-map",
        "0:a:0",
        "-vn",
        "-ac",
        "1",
        "-ar",
        str(RATE),
        "-f",
        "f32le",
        "pipe:1",
    ]
    with subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as p:
        try:
            while True:
                block = p.stdout.read(BATCH * N * BYTES)
                if not block:
                    break
                yield np.frombuffer(block, dtype="<f4")
        finally:
            p.stdout.close()
        if p.wait():
            raise ValueError("decode failure")


@torch.inference_mode()
def run(files):
    STORE.mkdir(exist_ok=True)
    torch.set_num_threads(3)
    proc = ClapProcessor.from_pretrained(ROOT / "general", local_files_only=True)
    mel = torch.tensor(proc.feature_extractor.mel_filters_slaney, dtype=torch.float32)
    model = ClapModel.from_pretrained(ROOT / "general", local_files_only=True).eval()
    prompts = [
        "a song with a prominent human singing voice",
        "an instrumental track with no singing",
        "a strong drum beat and rhythmic percussion",
        "beatless ambient music without drums",
        "deep heavy pulsing bass",
        "light airy treble sounds",
    ]
    text = model.get_text_features(
        **proc(text=prompts, return_tensors="pt", padding=True)
    ).numpy()
    np.save(STORE / "axes.npy", text[::2] - text[1::2])
    device = "mps" if torch.backends.mps.is_available() else "cpu"
    model.to(device)
    catalog = []
    for i, name in enumerate(files):
        try:
            path = Path(name).resolve(strict=True)
            stat = path.stat()
            with path.open("rb") as stream:
                key = hashlib.file_digest(stream, "sha256").hexdigest()
        except OSError:
            print("unreadable file", i)
            continue
        catalog.append(
            dict(path=str(path), key=key, bytes=stat.st_size, modified=stat.st_mtime_ns)
        )
    (STORE / "files.json").write_text(json.dumps(catalog))
    now = time.monotonic()
    count = 0
    for i, item in enumerate(catalog):
        out = STORE / (item["key"] + ".npz")
        if out.exists():
            continue
        vecs = []
        levels = []
        samples = 0
        start = time.monotonic()
        try:
            for buf in decode(item["path"]):
                samples += len(buf)
                w = np.zeros(((len(buf) + N - 1) // N, N), dtype="f")
                w.ravel()[: len(buf)] = buf
                if len(buf) % N:
                    tail = buf[-(len(buf) % N) :]
                    w[-1] = np.resize(tail, N)
                features, db = frontend(w, mel)
                y = (
                    model.get_audio_features(input_features=features.to(device))
                    .cpu()
                    .numpy()
                )
                if not np.isfinite(y).all():
                    raise ValueError("invalid vector")
                vecs.append(y)
                levels.append(db)
                if len(vecs) % STRIDE == 0:
                    print(
                        "processing",
                        i,
                        samples // RATE,
                        round(time.monotonic() - now, 1),
                    )
            if not samples:
                raise ValueError("empty")
            tmp = out.with_suffix(".tmp.npz")
            np.savez(
                tmp,
                features=np.concatenate(vecs),
                db=np.concatenate(levels).ravel()[
                    : (samples * PER_SECOND + RATE - 1) // RATE
                ],
                samples=samples,
                elapsed=time.monotonic() - start,
            )
            tmp.replace(out)
        except ValueError:
            print("decode exception", i, flush=True)
            continue
        count += 1
        if count % STRIDE == 0 or count == 1:
            print(count, i, round(time.monotonic() - now, 1), flush=True)
    print(
        "indexed",
        sum((STORE / (k + ".npz")).exists() for k in (item["key"] for item in catalog)),
    )


if __name__ == "__main__":
    run(json.load(sys.stdin))
