"""Export the local unfused CLAP checkpoint. No downloads or library access."""

import os
from pathlib import Path
import shutil
import numpy as np
import torch
from transformers import ClapModel, ClapProcessor

ROOT = Path(os.environ["LAB"])
OUT = ROOT / "portable"
OPSET = 17


class Text(torch.nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, ids, mask):
        return self.model.get_text_features(input_ids=ids, attention_mask=mask)


class Audio(torch.nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, features):
        return self.model.get_audio_features(input_features=features)


@torch.inference_mode()
def main():
    import onnxruntime as ort

    torch.set_num_threads(2)
    OUT.mkdir(exist_ok=True)
    source = ROOT / "general"
    proc = ClapProcessor.from_pretrained(source, local_files_only=True)
    model = ClapModel.from_pretrained(source, local_files_only=True).eval()
    shutil.copyfile(source / "tokenizer.json", OUT / "tokenizer.json")
    mel = proc.feature_extractor.mel_filters_slaney
    np.asarray(mel, dtype="<f4").tofile(OUT / "mel.bin")
    text = proc(text=["Quiet piano with strings"], return_tensors="pt")
    wave = np.random.default_rng(42).standard_normal(480000).astype("f")
    audio = proc(audios=[wave], sampling_rate=48000, return_tensors="pt")
    for name, module, inputs, dynamic in [
        (
            "text",
            Text(model),
            {"ids": text.input_ids, "mask": text.attention_mask},
            {"ids": {1: "length"}, "mask": {1: "length"}},
        ),
        ("audio", Audio(model), {"features": audio.input_features}, None),
    ]:
        module.eval()
        dest = OUT / (name + ".onnx")
        args = tuple(inputs.values())
        torch.onnx.export(
            module,
            args,
            str(dest),
            dynamo=False,
            opset_version=OPSET,
            input_names=list(inputs),
            output_names=["embedding"],
            dynamic_axes=dynamic,
        )
        session = ort.InferenceSession(str(dest), providers=["CPUExecutionProvider"])
        actual = session.run(None, {key: x.numpy() for key, x in inputs.items()})[0]
        expected = module(*args).numpy()
        print(name, actual.shape, np.max(np.abs(actual - expected)), flush=True)
        np.testing.assert_allclose(actual, expected, atol=1e-5, rtol=1e-4)


if __name__ == "__main__":
    main()
