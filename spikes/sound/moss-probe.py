"""Private MLX audio test. Never supply identity, lyrics or metadata to the model."""

import os
from pathlib import Path
import re
import mlx.core as mx
from mlx_lm.models.cache import KVCache
from moss_music_mlx import load_pretrained
from src.processing_moss_music import MossMusicProcessor

LAB = Path(os.environ["LAB"])
ROOT = LAB / "mlx-moss"


def listen(model, proc, wave, task, fields, limit):
    inputs = proc(text=task, audios=[wave], return_tensors="pt")
    mel = mx.array(inputs["audio_data"].float().numpy()).astype(mx.bfloat16)
    length = int(inputs["audio_data_seqlens"][0])
    mask = mx.array((inputs["input_ids"] == proc.audio_token_id).numpy())
    tokens = mx.array(inputs["input_ids"].numpy())
    cache = [KVCache() for _ in model.language_model.layers]
    logits = model(tokens, mel=mel, audio_mask=mask, feature_len=length, cache=cache)
    answer = []
    for _ in range(limit):
        token = mx.argmax(logits[:, -1, :], axis=-1)
        value = int(token.item())
        if value in model.eos_token_ids or value == proc.tokenizer.eos_token_id:
            break
        answer.append(value)
        logits = model(token[None], cache=cache)
    text = proc.decode(answer, skip_special_tokens=True)
    parsed = {}
    for name in fields:
        match = re.search(r"\b" + name + r"""\b["']?\s*:\s*(true|false)""", text, re.I)
        if match:
            parsed[name] = match[1].lower() == "true"
    return parsed, len(answer)
