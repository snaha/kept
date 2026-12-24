"""Exercise an extracted Pi release with a silent fixture and no sound device."""

import json
import os
from pathlib import Path
import secrets
import shlex
import socket
import subprocess
import sys
import time
from urllib.request import Request, urlopen

bundle = Path(sys.argv[1])
runner = sys.argv[2:]
if runner:
    # Interpose emulation only at the ELF boundary so start.sh is exercised.
    engine = bundle / "kept-engine"
    binary = engine.rename(bundle / "player")
    engine.write_text("#!/bin/sh\nexec " + shlex.join([*runner, str(binary)]) + "\n")
    engine.chmod(0o755)

music = bundle.parent / "Test music"
music.mkdir()
subprocess.run([
    "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "anullsrc",
    "-t", "30", str(music / "fixture.flac")
], check=True)

with socket.socket() as sock:
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
url = f"http://127.0.0.1:{port}/"
password = secrets.token_hex()
env = dict(os.environ, ND_PORT=str(port), ND_DATAFOLDER=str(bundle.parent / "data"),
           ND_DEVAUTOCREATEADMINPASSWORD=password, KEPT_AUDIO="test-clock")


def request(path, command=None, key=password):
    body = json.dumps(command).encode() if command else None
    req = Request(f"{url}{path}?u=admin&p={key}&f=json", data=body,
                  headers={"Content-Type": "application/json"})
    with urlopen(req, timeout=5) as response:
        result = json.load(response)
    return result if command else result["subsonic-response"]


def wait_for(predicate):
    for _ in range(300):
        assert process.poll() is None, "Engine exited early"
        try:
            if predicate():
                return
        except OSError:
            pass
        time.sleep(0.1)
    raise TimeoutError("Engine did not reach expected state")


for restart in (False, True):
    process = subprocess.Popen([bundle / "start.sh", music], env=env)
    try:
        wait_for(lambda: request("rest/getScanStatus")["scanStatus"]["count"] == 1)
        with urlopen(url, timeout=5) as page:
            assert b"<script" in page.read()
        assert request("rest/ping", key="wrong").get("error")
        assert request("rest/ping")["keptNative"]
        if restart:
            assert request("rest/getScanStatus")["scanStatus"]["reused"] == 1
            state = request("player", {"name": "state"})
            assert not state["playing"] and state["queue"][0]["entryId"] == entry
        else:
            song, = request("rest/search3")["searchResult3"]["song"]
            request("player", {"name": "replace", "ids": [song["id"]]})
            wait_for(lambda: request("player", {"name": "state"})["time"] > 0)
            entry = request("player", {"name": "state"})["queue"][0]["entryId"]
    finally:
        process.terminate()
        process.wait(timeout=10)
print("Passed web, authentication, indexing, playback clock and restart checks")
