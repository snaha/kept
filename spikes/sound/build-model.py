"""Produce a platform-specific model bundle without touching any user's library."""

import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
import urllib.request

import onnxruntime
import torch
from transformers import ClapModel, ClapProcessor

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
BIN = ROOT / "desktop/bin"
REVISION = "8fa0f1c6d0433df6e97c127f64b2a1d6c0dcda8a"
BASE = f"https://huggingface.co/laion/clap-htsat-unfused/resolve/{REVISION}/"
HASHES = {
    "README.md": "3542c5c4ce25e7868f2c9c97c16229d876bd8d02049e1e0f4d7675da0e5b5db6",
    "config.json": "9efb9557bc804f2ca6e394486af2e45dfed0b18554909735a99c6220b84e4288",
    "merges.txt": "fe36cab26d4f4421ed725e10a2e9ddb7f799449c603a96e7f29b5a3c82a95862",
    "preprocessor_config.json": "9739f58296aa6f9ac18008fd0150fb2649bc554985fbde86d0a4041c882ac753",
    "pytorch_model.bin": "1cd3c601bc4afe0fa87be3de4c13dd2cfadd249fac1e29acf74a9b296c3219bb",
    "special_tokens_map.json": "06e405a36dfe4b9604f484f6a1e619af1a7f7d09e34a8555eb0b77b66318067f",
    "tokenizer.json": "77ef92283d67f0d97e1454909a964afcbfa2019f0fb9f18f8e88d5c25c3ba729",
    "tokenizer_config.json": "377f91458f7729a4574a84c77bdce67dbc3c58c1a345a29bbf8c4eb1307948a3",
    "vocab.json": "ed19656ea1707df69134c4af35c8ceda2cc9860bf2c3495026153a133670ab5e",
}


def checkpoint(folder):
    folder.mkdir(exist_ok=True)
    for name, digest in HASHES.items():
        path = folder / name
        if not path.exists():
            with (
                urllib.request.urlopen(BASE + name, timeout=120) as source,
                path.open("xb") as target,
            ):
                shutil.copyfileobj(source, target)
        with path.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
                raise ValueError(f"Incorrect CLAP file: {name}")


@torch.inference_mode()
def prompts(pack):
    phrases = runpy.run_path(str(HERE / "portable-index.py"))["PROMPTS"]
    proc = ClapProcessor.from_pretrained(pack / "general", local_files_only=True)
    model = ClapModel.from_pretrained(pack / "general", local_files_only=True).eval()

    def encode(text):
        return model.get_text_features(
            **proc(text=text, padding=True, return_tensors="pt")
        )

    vectors = encode(
        [
            "a song with a prominent human singing voice",
            "an instrumental track with no singing",
            "a strong drum beat and rhythmic percussion",
            "beatless ambient music without drums",
            "deep heavy pulsing bass",
            "light airy treble sounds",
        ]
    )
    data = {
        "axes": (vectors[::2] - vectors[1::2]).tolist(),
        "prompts": [[p, encode([p])[0].tolist()] for p in phrases],
    }
    (pack / "portable/search.json").write_text(json.dumps(data, allow_nan=False))


def main():
    torch.set_num_threads(2)
    BIN.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=BIN) as temp:
        pack = Path(temp)
        source = os.environ.get("KEPT_SOUND_CHECKPOINT")
        if source:
            (pack / "general").mkdir()
            for name in HASHES:
                shutil.copyfile(Path(source) / name, pack / "general" / name)
        checkpoint(pack / "general")
        env = dict(
            os.environ,
            LAB=str(pack),
            HF_HUB_OFFLINE="1",
            TOKENIZERS_PARALLELISM="false",
        )
        subprocess.run([sys.executable, HERE / "export-onnx.py"], env=env, check=True)
        prompts(pack)
        runtime = pack / "runtime"
        runtime.mkdir()
        ort = next(
            p
            for p in (Path(onnxruntime.__file__).parent / "capi").glob(
                "libonnxruntime.*"
            )
            if p.name.endswith(".dylib") or ".so" in p.name
        )
        shutil.copy2(ort, runtime / "ort")
        shutil.copy2(
            ROOT / "engine/sound-model/target/release/kept-sound-model", runtime
        )
        (runtime / "ffmpeg").symlink_to(BIN / "ffmpeg")
        shutil.copyfile(HERE / "with-sound.sh", pack / "with-sound")
        (pack / "with-sound").chmod(0o700)
        subprocess.run(
            [sys.executable, HERE / "check-portable-model.py"], env=env, check=True
        )
        (runtime / "ffmpeg").unlink()
        bundle = pack / "sound"
        bundle.mkdir()
        (pack / "portable").rename(bundle / "portable")
        runtime.rename(bundle / "runtime")
        shutil.copy2(pack / "general/README.md", bundle / "CLAP.md")
        shutil.copy2(HERE / "model-notice.txt", bundle)
        for file in ("LICENSE", "ThirdPartyNotices.txt"):
            shutil.copyfile(
                Path(onnxruntime.__file__).parent / file, bundle / ("ORT-" + file)
            )
        if (BIN / "sound").exists():
            (BIN / "sound").rename(pack / "previous")
        bundle.rename(BIN / "sound")


if __name__ == "__main__":
    main()
