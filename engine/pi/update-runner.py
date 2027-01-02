"""Optional, unprivileged supervisor. Only the local device fetches code."""
from contextlib import ExitStack, suppress
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
from threading import Thread
import time
from urllib.request import ProxyHandler, build_opener, urlopen

FEED = "https://api.github.com/repos/snaha/kept/releases/latest"
BASE = "https://github.com/snaha/kept/releases/download/"
MAX_ARCHIVE = 64 * 1024 * 1024
MAX_CONTENT = 128 * 1024 * 1024
TIMEOUT = 45
STARTUP = 90
INTERVAL = 0.25
VERSION = r"(?:0|[1-9][0-9]{0,7})(?:\.(?:0|[1-9][0-9]{0,7})){2}"


def atomic(path, value):
    temp = path.with_suffix(".tmp")
    temp.write_text(value)
    temp.replace(path)


def fetch(url, limit):
    with urlopen(url, timeout=TIMEOUT) as response:
        if not response.url.startswith("https://"):
            raise ValueError("Insecure redirect")
        data = response.read(limit + 1)
        if len(data) > limit:
            raise ValueError("Oversized response")
        return data


def package(info, version, arch):
    tag = info["tag_name"]
    if info["draft"] or info["prerelease"] or not re.fullmatch("v" + VERSION, tag):
        raise ValueError("Expected stable release")
    if tuple(map(int, tag[1:].split("."))) <= tuple(map(int, version.split("."))):
        return
    name = f"Kept-{tag[1:]}-pi-{arch}.tar.gz"
    asset = next(a for a in info["assets"] if a["name"] == name)
    if not 0 < asset["size"] <= MAX_ARCHIVE or asset["state"] != "uploaded":
        raise ValueError("Invalid asset")
    return tag[1:], asset


def extract(archive, target, name):
    total = 0
    with tarfile.open(archive, "r:gz") as bundle:
        for item in bundle:
            if item.isdir():
                continue
            parts = Path(item.name).parts
            if len(parts) < 2 or parts[0] != name or ".." in parts or not item.isfile():
                raise ValueError("Unexpected archive entry")
            total += item.size
            if total > MAX_CONTENT:
                raise ValueError("Archive too large")
            if parts[1] != "web" and parts[1:] not in (("kept-engine",), ("start.sh",), ("version",)):
                continue
            dest = target.joinpath(*parts[1:])
            dest.parent.mkdir(parents=True, exist_ok=True)
            with bundle.extractfile(item) as source, dest.open("xb") as output:
                shutil.copyfileobj(source, output)
            if parts[1] in ("start.sh", "kept-engine"):
                dest.chmod(0o700)
    for required in ("kept-engine", "web/index.html", "start.sh", "version"):
        if not (target / required).is_file():
            raise ValueError("Missing package files")


def stage(work, version, arch):
    candidate = package(json.loads(fetch(FEED, 2**20)), version, arch)
    if not candidate:
        return
    next_version, asset = candidate
    data = fetch(BASE + "v" + next_version + "/" + asset["name"], asset["size"])
    if len(data) != asset["size"] or asset["digest"] != "sha256:" + hashlib.sha256(data).hexdigest():
        raise ValueError("Checksum mismatch")
    archive = work / "package"
    archive.write_bytes(data)
    target = work / "candidate"
    if target.exists():
        shutil.rmtree(target)
    target.mkdir()
    extract(archive, target, asset["name"][:-len(".tar.gz")])
    if (target / "version").read_text().strip() != next_version:
        raise ValueError("Version mismatch")
    return next_version


def prepare(work, version, arch, report):
    archive = work / "package"
    try:
        report("downloading", "")
        staged = stage(work, version, arch) or ""
        archive.unlink(missing_ok=True)
        report("ready" if staged else "current", staged)
        return staged
    except Exception:
        with suppress(OSError):
            archive.unlink(missing_ok=True)
        shutil.rmtree(work / "candidate", ignore_errors=True)
        # A failed background download must never take down the player.
        with suppress(OSError):
            report("failed", "")
        return ""


def launch(app, music, work):
    return subprocess.Popen([app / "start.sh", music], env=dict(os.environ, KEPT_UPDATE_CHANNEL=str(work)))


def healthy(child):
    port = int(os.environ.get("ND_PORT", "4546"))
    local = build_opener(ProxyHandler({}))
    deadline = time.monotonic() + STARTUP
    while child.poll() is None and time.monotonic() < deadline:
        try:
            with local.open(f"http://127.0.0.1:{port}/", timeout=2) as response:
                if response.status == 200 and response.read(1):
                    time.sleep(2)
                    return child.poll() is None
        except OSError:
            pass
        time.sleep(INTERVAL)
    return False


def paired(peer, owner):
    try:
        return peer.read_text() == owner
    except OSError:
        return False


def clean_slots(base, current, work):
    for path in base.iterdir():
        if path == work or path.name == current or path.is_symlink():
            continue
        if re.fullmatch(VERSION, path.name) or re.fullmatch(r"tmp[a-z0-9_]{8}", path.name):
            shutil.rmtree(path, ignore_errors=True)


class Status:
    """Keep the latest transition until the player can read it from disk."""
    def __init__(self, work):
        self.path = work / "status"
        self.pending = ""

    def publish(self, **fields):
        self.pending = json.dumps(fields)
        self.flush()

    def flush(self):
        if self.pending:
            atomic(self.path, self.pending)
            self.pending = ""


def active_slot(base):
    pointer = base / "active"
    current = pointer.read_text().strip() if pointer.exists() else ""
    if current and not re.fullmatch(VERSION, current):
        raise ValueError("Invalid active slot")
    app = base / current if current else Path(__file__).resolve().parent
    return current, app


def supervise(base, music, work):
    pointer = base / "active"
    current, app = active_slot(base)
    version = (app / "version").read_text().strip()
    if not re.fullmatch(VERSION, version):
        raise ValueError("Invalid installed version")
    arch = "arm64" if sys.maxsize > 2**32 else "armv6"
    peer = Path(os.environ["ND_DATAFOLDER"]) / "sound-peer"
    request = work / "request"
    staged = ""
    owner = ""

    status = Status(work)

    def report(phase, candidate=None):
        status.publish(phase=phase, version=version, next=staged if candidate is None else candidate, arch=arch)

    worker = None
    prepared = ""

    def download():
        nonlocal prepared
        prepared = prepare(work, version, arch, report)

    with suppress(OSError):
        report("idle")
    child = launch(app, music, work)
    try:
        while child.poll() is None:
            time.sleep(INTERVAL)
            if worker is not None:
                if worker.is_alive():
                    continue
                worker.join()
                worker = None
                staged = prepared
            # While a worker is alive it is the only publisher. Once joined,
            # restore the final state before accepting another command.
            try:
                status.flush()
            except OSError:
                continue
            if staged and not paired(peer, owner):
                shutil.rmtree(work / "candidate", ignore_errors=True)
                staged = ""
                with suppress(OSError):
                    report("idle", "")
                continue
            if not request.exists():
                continue
            cmd = json.loads(request.read_text())
            request.unlink()
            if not paired(peer, cmd["owner"]):
                continue
            if cmd["action"] == "prepare":
                staged = ""
                owner = cmd["owner"]
                prepared = ""
                worker = Thread(target=download, daemon=True)
                worker.start()
            elif cmd["action"] == "apply" and staged and staged == cmd["version"] and owner == cmd["owner"]:
                slot = base / staged
                try:
                    report("restarting")
                    if slot.exists():
                        shutil.rmtree(slot)
                    (work / "candidate").rename(slot)
                except OSError:
                    staged = ""
                    shutil.rmtree(work / "candidate", ignore_errors=True)
                    with suppress(OSError):
                        report("failed")
                    continue
                child.terminate()
                child.wait(timeout=TIMEOUT)
                try:
                    child = launch(slot, music, work)
                    if not healthy(child):
                        raise RuntimeError("Startup failed")
                    atomic(pointer, staged)
                    if current:
                        shutil.rmtree(app, ignore_errors=True)
                    app = slot
                    current = version = staged
                    staged = ""
                    with suppress(OSError):
                        report("installed")
                except (OSError, RuntimeError):
                    if child.poll() is None:
                        child.terminate()
                        child.wait(timeout=TIMEOUT)
                    child = launch(app, music, work)
                    staged = ""
                    shutil.rmtree(slot, ignore_errors=True)
                    with suppress(OSError):
                        report("rolledBack")
        return child.returncode
    finally:
        if child.poll() is None:
            child.terminate()
            child.wait(timeout=TIMEOUT)


def run(root, music):
    with ExitStack() as stack:
        return start_service(root, music, stack)


def start_service(root, music, stack):
    try:
        root.mkdir(exist_ok=True, parents=True)
        lock = stack.enter_context((root / "supervisor.lock").open("a"))
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            sys.exit("Another supervisor owns this player")
        current, _ = active_slot(root)
        clean_slots(root, current, None)
        work = Path(tempfile.mkdtemp(dir=root))
    except OSError:
        # Keep the active version. Do not recurse into the updater if the
        # workspace cannot be created on a full or read-only filesystem.
        _, app = active_slot(root)
        env = os.environ.copy()
        env.pop("KEPT_PAIRED_UPDATES", None)
        env.pop("KEPT_UPDATE_CHANNEL", None)
        os.execve(app / "start.sh", [str(app / "start.sh"), music], env)
    return supervise(root, music, work)


if __name__ == "__main__":
    if not os.getuid() or not os.getenv("KEPT_HTTPS_CERT"):
        sys.exit("Run paired updates as a regular user with HTTPS configured")
    os.umask(0o077)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    root = Path(os.environ["ND_DATAFOLDER"]).resolve() / "software"
    sys.exit(run(root, sys.argv[1]))
