"""Integration check for an installed model and native engine. Synthetic audio only."""

from concurrent.futures import ThreadPoolExecutor
import json
import math
import sqlite3
import struct
import wave
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import time
from urllib.request import Request, urlopen


def duration(path):
    # Leave multiple polling intervals to observe playback and progress.
    return 180 if path.stem in ("tone1", "extra0", "extra1") else 21


def snapshot(files):
    data = {"files": [], "albums": []}
    for path in files:
        stat = path.stat()
        asset = path.stem
        version = ":".join(
            map(
                str,
                (
                    stat.st_dev,
                    stat.st_ino,
                    stat.st_size,
                    stat.st_mtime_ns,
                    stat.st_ctime_ns,
                ),
            )
        )
        data["files"].append(dict(asset=asset, version=version, path=str(path)))
        data["albums"].append(
            dict(
                id="a" + asset,
                name="Test",
                coverArt="art-" + asset,
                artist="Fixture",
                tracks=[
                    dict(
                        assetId=asset,
                        id="e" + asset,
                        title=asset,
                        duration=duration(path),
                    )
                ],
            )
        )
    return json.dumps(data) + "\n"


def make(path, freq):
    rate = 8000
    second = b"".join(
        struct.pack("<h", round(4095 * math.sin(math.tau * freq * i / rate)))
        for i in range(rate)
    )
    with wave.open(str(path), "wb") as stream:
        stream.setparams((1, 2, rate, 0, "NONE", ""))
        stream.writeframes(second * duration(path))


def check_offline_eta(env, root, path):
    # The worker must retry the missing file without counting its windows.
    work = [[str(path), duration(path)], [str(root / "absent.wav"), 36000]]
    with (
        tempfile.TemporaryFile(mode="w+") as output,
        subprocess.Popen(
            [env["KEPT_SOUND_ENCODER"], "--index", "--progress"],
            stdin=subprocess.PIPE,
            stdout=output,
            text=True,
            env=dict(env, KEPT_SOUND_AUTO=str(root / "offline.sqlite")),
        ) as worker,
    ):
        worker.stdin.write(json.dumps(work) + "\n")
        worker.stdin.flush()
        try:
            assert worker.wait(timeout=90) != 0
        finally:
            if worker.poll() is None:
                worker.kill()
        output.seek(0)
        samples = [json.loads(line) for line in output]
    assert any(p.get("etaSeconds") for p in samples)
    # Check the final audio window, before the next file could be attempted.
    assert next(p for p in samples if p["seconds"] == duration(path))["etaSeconds"] == 0


def run(root):
    secret = secrets.token_hex()
    folder = root / "audio"
    folder.mkdir()
    files = [folder / f"tone{i}.wav" for i in range(4)]
    for i, path in enumerate(files):
        make(path, 220 * (i + 1))
    settings = root / "analysis.json"
    settings.write_text('{"paused":true}')
    env = dict(
        os.environ,
        KEPT_DESKTOP_FOLDERS=json.dumps([str(folder)]),
        KEPT_CATALOG_STDIN="1",
        KEPT_AUDIO="test-clock",
        ND_PORT="0",
        ND_DATAFOLDER=str(root / "db"),
        KEPT_WEB_PORT="0",
        KEPT_LOOPBACK_ONLY="1",
        KEPT_LISTEN_KEY=secrets.token_hex(),
        KEPT_CONTROL_KEY=secrets.token_hex(),
        KEPT_WEB=str(root),
        ND_DEVAUTOCREATEADMINPASSWORD=secret,
        KEPT_SOUND_AUTO="1",
        KEPT_SOUND_SETTINGS=str(settings),
    )
    env.pop("KEPT_SOUND_INDEX", None)
    if len(sys.argv) > 2:
        resources = Path(sys.argv[2]).resolve()
        bundle = resources / "sound"
        env.update(
            KEPT_SOUND_ENCODER=str(bundle / "runtime/kept-sound-model"),
            KEPT_SOUND_MODELS=str(bundle / "portable"),
            KEPT_FFMPEG=str(resources / "ffmpeg"),
            ORT_DYLIB_PATH=str(bundle / "runtime/ort"),
        )
        check_offline_eta(env, root, files[1])
    with subprocess.Popen(
        [sys.argv[1]], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=env
    ) as proc:
        try:

            def publish(paths, first=False):
                proc.stdin.write(snapshot(paths))
                proc.stdin.flush()
                if not first:
                    assert proc.stdout.readline().strip() == "catalog ready"

            publish(files[:2], True)
            url = proc.stdout.readline().strip().split()[-1]

            def fetch(kind="status", endpoint="sound", **args):
                if endpoint == "sound":
                    args["kind"] = kind
                req = Request(
                    f"{url}/{endpoint}?u=admin&p={secret}",
                    data=json.dumps(args).encode(),
                    headers={"Content-Type": "application/json"},
                )
                return json.load(urlopen(req, timeout=45))

            samples = []

            def wait(state, count):
                deadline = time.monotonic() + 90
                while time.monotonic() < deadline:
                    status = fetch()
                    samples.append(status)
                    if status["state"] == state and status["indexed"] == count:
                        print(state, count, flush=True)
                        return
                    if status["state"] == "retry":
                        raise RuntimeError(status)
                    time.sleep(0.1)
                raise TimeoutError(status)

            wait("paused", 0)
            settings.write_text('{"paused":false}')
            saved = "Quiet piano with strings"
            wait("indexing", 1)
            assert samples[-1]["starter"]
            fetch(endpoint="player", name="replace", ids=["tone0"], offset=3)
            wait("playback", 1)
            assert len(fetch("search", text=saved)["durations"]) == 1
            fetch(endpoint="player", name="toggle")
            wait("ready", 2)
            assert len(fetch("search", text=saved)["durations"]) == 2
            with ThreadPoolExecutor() as pool:
                slow = pool.submit(fetch, "search", text="soft sustained sine waves")
                time.sleep(0.05)
                publish(files)
                assert len(slow.result()["durations"]) in (2, 4)
            assert len(fetch("search", text=saved)["durations"]) >= 2
            wait("ready", 4)
            result = fetch("search", text=saved)
            assert len(result["durations"]) == 4
            assert result["sections"]
            for hit in result["sections"]:
                assert hit["occurrence"] == "e" + hit["id"]
                assert hit["coverArt"] == "art-" + hit["id"]
            assert len(fetch("timeline", id="tone0")["traits"]) == 3
            reference = fetch("search", id="tone0", end=15)
            assert len(reference["durations"]) == 4 and reference["ranges"]["tone0"]
            assert all(hit["id"] != "tone0" for hit in reference["sections"])
            fetch(endpoint="player", name="replace", ids=["tone1"], offset=3)
            make(files[0], 1100)
            publish(files[:3])
            wait("playback", 2)
            assert set(fetch("search", text=saved)["durations"]) == {"tone1", "tone2"}
            fetch(endpoint="player", name="toggle")
            wait("ready", 3)
            assert set(fetch("search", text=saved)["durations"]) == {
                "tone0",
                "tone1",
                "tone2",
            }
            with ThreadPoolExecutor() as pool:
                slow = pool.submit(fetch, "search", text="soft sustained sine waves")
                time.sleep(0.05)
                publish(files[1:3])
                assert set(slow.result()["durations"]) == {"tone1", "tone2"}
            wait("ready", 2)
            # Temporarily detached content stays cached but not searchable.
            with sqlite3.connect(root / "db/sound-clap-v2.sqlite") as db:
                assert db.execute("SELECT COUNT(*) FROM binding").fetchone()[0] == 2
                assert db.execute("SELECT COUNT(*) FROM vectors").fetchone()[0] == 5
                # Simulate a playback interruption before the next batch commit.
                db.execute("INSERT INTO pending SELECT * FROM binding")
                db.execute("DELETE FROM binding")
            publish(files[:3])
            wait("ready", 3)
            with sqlite3.connect(root / "db/sound-clap-v2.sqlite") as db:
                assert db.execute("SELECT COUNT(*) FROM pending").fetchone()[0] == 0
            assert len(fetch("search", text=saved)["durations"]) == 3
            bad = folder / "unreadable.wav"
            bad.write_bytes(b"synthetic unreadable test")
            publish([*files[1:3], bad])
            wait("partial", 2)
            assert len(fetch("search", text=saved)["durations"]) == 2
            make(bad, 990)
            publish([*files[1:3], bad])
            wait("ready", 3)
            publish(files[1:3])
            wait("ready", 2)
            extra = [folder / f"extra{i}.wav" for i in range(10)]
            for i, path in enumerate(extra):
                make(path, 1200 + i * 40)
            # A renamed recording sorts last but must be recovered before
            # estimating the remaining encoder work for the new recordings.
            moved = bad.rename(folder / "zz-moved.wav")
            samples.clear()
            publish([*files[1:3], moved, *extra])
            wait("ready", 13)
            active = [
                s["progress"]
                for s in samples
                if (s.get("progress") or {}).get("seconds")
            ]
            assert active and min(p["completed"] for p in active) >= 3
            assert all(not s["starter"] for s in samples if s["state"] == "indexing")
            assert any(s["indexed"] == 10 for s in samples)
            assert any(p["seconds"] > 0 and p.get("etaSeconds") for p in active)
            assert not samples[-1].get("progress")
            print(
                "Passed automatic indexing, playback pause, cache refresh, and live catalog replacement"
            )
        finally:
            proc.terminate()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        run(Path(tmp).resolve())
