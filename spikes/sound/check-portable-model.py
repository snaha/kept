"""Verify the assembled helper against CLAP using only synthetic inputs."""

import json
import os
from pathlib import Path
import subprocess
import tempfile
import wave

import numpy as np
import torch
from transformers import ClapModel, ClapProcessor

PACK = Path(os.environ["LAB"])
RATE = 48_000
WINDOW = 10 * RATE
LOOKBACK = 15 * RATE
DIM = 512
SEED = 42


def check(query, expected):
    data = subprocess.check_output(
        [PACK / "with-sound", PACK / "runtime/kept-sound-model"],
        input=json.dumps(query).encode(),
        timeout=45,
    )
    actual = np.frombuffer(data, dtype="<f4").reshape(DIM)
    np.testing.assert_allclose(actual, expected.numpy(), atol=1e-5, rtol=1e-4)


@torch.inference_mode()
def main():
    torch.set_num_threads(2)
    source = PACK / "general"
    proc = ClapProcessor.from_pretrained(source, local_files_only=True)
    model = ClapModel.from_pretrained(source, local_files_only=True).eval()
    for phrase in ("soft", "A bright, spacious rhythm with layered voices"):
        inputs = proc(text=[phrase], return_tensors="pt")
        check({"text": phrase}, model.get_text_features(**inputs)[0])

    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "fixture.wav"
        samples = np.random.default_rng(SEED).integers(
            -8192, 8192, size=LOOKBACK + RATE, dtype="<i2"
        )
        with wave.open(str(path), "wb") as stream:
            stream.setparams((1, 2, RATE, 0, "NONE", ""))
            stream.writeframes(samples.tobytes())
        for end in (2.75, 10, 16):
            stop = round(end * RATE)
            clip = samples[max(0, stop - LOOKBACK) : stop].astype("f") / 32768
            windows = (
                [clip[:WINDOW], clip[-WINDOW:]]
                if len(clip) > WINDOW
                else [np.resize(clip, WINDOW)]
            )
            inputs = proc(audios=windows, sampling_rate=RATE, return_tensors="pt")
            check(
                {"file": str(path), "end": end},
                model.get_audio_features(**inputs).mean(0),
            )
    print("Portable text and audio checks passed")


if __name__ == "__main__":
    main()
