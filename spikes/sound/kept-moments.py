"""Private Kept worker. The renderer selects songs by Navidrome ID only."""

import json
import os
import sqlite3
import subprocess
import sys
from contextlib import redirect_stdout
from functools import lru_cache
from importlib import import_module
from pathlib import Path

LAB = Path(os.environ["LAB"])
ROOT = LAB / "full"
DB = Path(os.environ["KEPT_DB"])
FOLDERS = [Path(p).resolve() for p in json.loads(os.environ["KEPT_ROOTS"])]
SECONDS = 15
WINDOW = 10
RATE = 48000
LIMIT = 40
MATCH_QUANTILE = 0.75
FIELDS = (
    "vocals",
    "drums",
    "bass",
    "piano",
    "guitar",
    "strings",
    "synthesizer",
    "brass",
)
TASK = (
    "Listen to this passage. Return just a JSON object with boolean fields "
    + ", ".join(FIELDS)
    + " for clearly audible instruments or singing. Do not identify the song or transcribe anything."
)
TEXTURES = {
    "steady_beat": "steady beat",
    "layered_vocals": "layered vocals",
    "distortion": "distortion",
    "spacious_reverb": "spacious reverb",
    "energy_builds": "energy builds",
    "energy_fades": "energy fades",
}
TEXTURE_TASK = (
    "Assess the rhythm, production and change in energy during this exact audio clip. "
    "Return only a JSON object with boolean keys "
    + ", ".join(TEXTURES)
    + ". Mark true only if clearly audible. If energy is stable, both energy flags are false. "
    "Do not identify the song or transcribe anything."
)
OUTPUT_LIMIT = 160
ROWS = json.loads((ROOT / "library.json").read_text())
FILES = json.loads((ROOT / "sources.json").read_text())
INDEX = {f["path"]: i for i, f in enumerate(FILES)}


def catalog():
    db = sqlite3.connect(DB.as_uri() + "?mode=ro", uri=True, timeout=1)
    result = {}
    try:
        for key, base, name, title, artist, album, album_id in db.execute(
            """select m.id,l.path,m.path,m.title,m.artist,m.album,m.album_id from media_file m join library l on l.id=m.library_id where coalesce(m.missing,0)=0"""
        ):
            path = (Path(base) / name).resolve()
            if str(path) not in INDEX or not any(
                path.is_relative_to(folder) for folder in FOLDERS
            ):
                continue
            i = INDEX[str(path)]
            result[key] = (
                i,
                dict(
                    id=key,
                    title=title,
                    artist=artist or "",
                    album=album or "",
                    albumId=album_id or "",
                    duration=ROWS[i]["duration"],
                ),
            )
    finally:
        db.close()
    return result


def source(i):
    f = FILES[i]
    p = Path(f["path"])
    s = p.stat()
    if p.resolve() != p or (s.st_size, s.st_mtime_ns) != (f["bytes"], f["modified"]):
        raise ValueError()
    return p


def clip(i, end, rate):
    import numpy as np

    end = min(end, ROWS[i]["duration"])
    if end <= 0:
        raise ValueError()
    start = max(0, end - SECONDS)
    count = round(end * rate) - round(start * rate)
    cmd = [
        "ffmpeg",
        "-v",
        "error",
        "-nostdin",
        "-threads",
        "1",
        "-protocol_whitelist",
        "file,pipe",
        "-ss",
        str(start),
        "-i",
        str(source(i)),
        "-t",
        str(end - start),
        "-map",
        "0:a:0",
        "-vn",
        "-ac",
        "1",
        "-ar",
        str(rate),
        "-f",
        "f32le",
        "pipe:1",
    ]
    output = subprocess.run(cmd, capture_output=True, check=True, timeout=15)
    wave = np.frombuffer(output.stdout, dtype="<f4")[:count].copy()
    if not len(wave):
        raise ValueError()
    return wave


@lru_cache(maxsize=1)
def encoder():
    import torch
    import numpy as np
    from transformers import ClapModel, ClapProcessor

    torch.set_num_threads(2)
    proc = ClapProcessor.from_pretrained(LAB / "general", local_files_only=True)
    model = ClapModel.from_pretrained(LAB / "general", local_files_only=True).eval()
    return proc, model, np.load(ROOT / "matrix.npy", mmap_mode="r")


@lru_cache(maxsize=4)
def reference(i, end):
    import numpy as np
    import torch

    proc, model, _ = encoder()
    wave = clip(i, end, RATE)
    # Anchor both ends of a 15-second clip, padding short starts only from the clip itself.
    size = RATE * WINDOW
    windows = (
        [wave[:size], wave[-size:]] if len(wave) > size else [np.resize(wave, size)]
    )
    with torch.inference_mode():
        vectors = model.get_audio_features(
            **proc(audios=windows, sampling_rate=RATE, return_tensors="pt")
        )
    return vectors.mean(0).numpy()


AXES = 3
TRAIT_GAIN = 3
PERCENT = 100


@lru_cache(maxsize=1)
def activity():
    import numpy as np

    return (
        np.vstack([np.asarray(row["traits"], dtype="f")[:, :AXES] for row in ROWS])
        / PERCENT
    )


def similarity(text, seed, end):
    import numpy as np
    import torch

    proc, model, matrix = encoder()
    vectors = []
    if text:
        with torch.inference_mode():
            inp = proc(
                text=[text], truncation=True, max_length=256, return_tensors="pt"
            )
            vectors.append(model.get_text_features(**inp)[0].numpy())
    if seed:
        source(seed[0])
        vectors.append(reference(seed[0], end))
    scores = matrix @ np.stack(vectors).T
    scores = ((scores - scores.mean(0)) / np.maximum(scores.std(0), 1e-8)).mean(1)
    return scores


def search(items, text, seed, end, weights, album_ids=None):
    allowed = set(album_ids) if album_ids is not None else None
    import numpy as np

    scores = similarity(text, seed, end) if text or seed else 0
    if weights:
        scores = scores + TRAIT_GAIN * (activity() @ np.asarray(weights, dtype="f"))
    # Use only indexed recordings in the selected folders for calibration.
    spans = {}
    for i, meta in items.values():
        r = ROWS[i]
        start = r["offset"]
        spans[i] = scores[start : start + r["n"]]
    if not spans:
        return dict(songs=[], sections=[], ranges={}, albumMatches={})
    population = np.concatenate(list(spans.values()))
    cutoff = np.quantile(population, MATCH_QUANTILE)
    floor = population.min()
    ranges = {}
    songs = []
    sections = []
    consistent_songs = []
    peak_songs = []
    sustained_sections = []
    consistent_sections = []
    for i, meta in items.values():
        r = ROWS[i]
        span = spans[i]
        mask = (span >= cutoff) & (span > floor)
        ranges[meta["id"]] = match_ranges(mask, r["duration"])
        if allowed is not None and meta.get("albumId") not in allowed:
            continue
        if seed and r["copy"] == ROWS[seed[0]]["copy"]:
            continue
        song, j = rank_windows(span, r["duration"])
        duration = r["duration"]
        covered = sum(end - start for start, end in ranges[meta["id"]])
        consistency = (covered / duration, song)
        peak = float(span[j])
        if song[0] >= cutoff and song[0] > floor:
            track = dict(meta, at=0)
            songs.append((song, i, track))
            consistent_songs.append((consistency, i, track))
            peak_songs.append(((peak, song), i, track))
        if mask[j]:
            passage = dict(meta, at=j * WINDOW)
            sections.append((peak, i, passage))
            sustained_sections.append((song, i, passage))
            consistent_sections.append((consistency, i, passage))

    # Count distinct, available matches before clipping the displayed ranking.
    qualified = top_hits(songs, unlimited=True)
    counts = {}
    for hit in qualified:
        album = hit.get("albumId")
        if album:
            counts[album] = counts.get(album, 0) + 1
    return dict(
        songs=qualified[:LIMIT],
        sections=top_hits(sections),
        # Sort the full eligible pool before limiting each view.
        consistentSongs=top_hits(consistent_songs),
        peakSongs=top_hits(peak_songs),
        sustainedSections=top_hits(sustained_sections),
        consistentSections=top_hits(consistent_sections),
        ranges=ranges,
        durations={meta["id"]: ROWS[i]["duration"] for i, meta in items.values()},
        albumMatches=counts,
    )


def match_ranges(mask, duration):
    """Merge contiguous matching windows and trim padding from the final one."""
    ranges = []
    for index, matches in enumerate(mask):
        start = index * WINDOW
        if not matches or start >= duration:
            continue
        end = min(start + WINDOW, duration)
        if ranges and ranges[-1][1] == start:
            ranges[-1][1] = end
        else:
            ranges.append([start, end])
    return ranges


def rank_windows(span, duration):
    """Rank by the score sustained for a majority of playback, then by mean."""
    import numpy as np

    # A repeated short tail gets only its actual airtime and cannot win a seek.
    seconds = np.clip(duration - np.arange(len(span)) * WINDOW, 0, WINDOW)
    order = np.argsort(span)
    elapsed = seconds[order].cumsum()
    median = span[order[elapsed.searchsorted(elapsed[-1] / 2)]]
    mean = np.average(span, weights=seconds)
    full = max(1, int(duration // WINDOW))
    return (float(median), float(mean)), int(span[:full].argmax())


def top_hits(ranked, *, unlimited=False):
    hits = []
    seen = set()
    for _, i, hit in sorted(ranked, key=lambda v: v[0], reverse=True):
        if ROWS[i]["copy"] in seen:
            continue
        try:
            source(i)
        except (ValueError, OSError):
            continue
        hits.append(hit)
        seen.add(ROWS[i]["copy"])
        if not unlimited and len(hits) >= LIMIT:
            break
    return hits


def analyze(i, end):
    moss = import_module("moss-probe")
    proc = moss.MossMusicProcessor.from_pretrained(
        str(moss.ROOT), trust_remote_code=False, enable_time_marker=True
    )
    wave = clip(i, end, int(proc.config.mel_sr))
    model = moss.load_pretrained(str(moss.ROOT))
    flags, _ = moss.listen(model, proc, wave, TASK, FIELDS, OUTPUT_LIMIT)
    texture, _ = moss.listen(model, proc, wave, TEXTURE_TASK, TEXTURES, OUTPUT_LIMIT)
    if texture.get("energy_builds") and texture.get("energy_fades"):
        del texture["energy_builds"], texture["energy_fades"]
    flags.update({TEXTURES[k]: value for k, value in texture.items()})
    if not flags:
        raise ValueError()
    return flags


def handle(request):
    kind = request["kind"]
    if kind == "status":
        # The first Navidrome scan may still be populating the catalog at login.
        # Advertise a staged folder early, but resolve every request through the live catalog.
        for path, i in INDEX.items():
            if not any(Path(path).is_relative_to(folder) for folder in FOLDERS):
                continue
            try:
                source(i)
            except (ValueError, OSError):
                continue
            return True
        return False
    items = catalog()
    seed = items[request["id"]] if request.get("id") else None
    if kind == "search":
        return search(
            items,
            request["text"],
            seed,
            request.get("end"),
            request.get("weights"),
            request.get("albumIds"),
        )
    i = seed[0]
    source(i)
    if kind == "timeline":
        r = ROWS[i]
        return {
            k: r[k] for k in ("duration", "points", "traits", "wave", "apple", "bpm")
        }
    if kind == "analyze":
        return analyze(i, request["end"])
    raise ValueError()


if __name__ == "__main__":
    for line in sys.stdin:
        try:
            with redirect_stdout(sys.stderr):
                value = handle(json.loads(line))
            print(json.dumps({"value": value}, allow_nan=False), flush=True)
        except Exception as error:
            print(json.dumps({"error": type(error).__name__}), flush=True)
