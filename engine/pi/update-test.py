"""Offline release and archive boundary tests for the optional Pi helper."""
import hashlib
import io
import json
from pathlib import Path
import runpy
import tarfile
import tempfile
import unittest
from unittest.mock import patch

runner = runpy.run_path(str(Path(__file__).with_name("update-runner.py")))
stage = runner["stage"]
VERSION = "0.12.1"
BASE = "Kept-" + VERSION + "-pi-armv6"


def fixture(extra="", corrupt=False):
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode="w:gz") as archive:
        for path in ["start.sh", "kept-engine", "web/index.html", "version", extra]:
            if path:
                info = tarfile.TarInfo(BASE + "/" + path)
                content = VERSION.encode()
                info.size = len(content)
                archive.addfile(info, io.BytesIO(content))
    body = data.getvalue()
    digest = hashlib.sha256(body).hexdigest()
    asset = dict(state="uploaded", size=len(body), name=BASE + ".tar.gz", digest="sha256:" + digest)
    release = dict(draft=False, prerelease=False, tag_name="v" + VERSION, assets=[asset])
    return release, body[::-1] if corrupt else body


class UpdateTests(unittest.TestCase):
    def test_published_versions_only(self):
        info, _ = fixture()
        choose = runner["package"]
        self.assertIsNone(choose(info, VERSION, "armv6"))
        self.assertIsNone(choose(info, "0.13.0", "armv6"))
        for change in (dict(prerelease=True), dict(draft=True), dict(tag_name="v../bad")):
            with self.assertRaises(ValueError):
                choose(info | change, "0.12.0", "armv6")

    def test_disk_full_does_not_stop_the_player(self):
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            def full(*args):
                (work / "package").touch()
                (work / "candidate").mkdir()
                raise OSError("no space")
            def report(phase, candidate):
                if phase == "failed":
                    raise OSError("still full")
            with patch.dict(stage.__globals__, stage=full):
                self.assertEqual(runner["prepare"](work, VERSION, "armv6", report), "")
                self.assertEqual(list(work.iterdir()), [])

    def test_new_pairing_cannot_inherit_a_prepared_release(self):
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            peer = work / "sound-peer"
            peer.write_text("first")
            paired = runner["paired"]
            self.assertTrue(paired(peer, "first"))
            peer.write_text("replacement")
            self.assertFalse(paired(peer, "first"))
            self.assertTrue(paired(peer, "replacement"))
            peer.unlink()
            self.assertFalse(paired(peer, "replacement"))

    def test_cleanup_keeps_active_and_current_work(self):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            work = base / "tmp12345678"
            for name in (work.name, VERSION, "0.12.0", "tmp87654321", "unrelated"):
                (base / name).mkdir()
            runner["clean_slots"](base, VERSION, work)
            self.assertEqual({p.name for p in base.iterdir()}, {work.name, VERSION, "unrelated"})

    def test_failed_status_recovers_after_space_returns(self):
        with tempfile.TemporaryDirectory() as directory:
            status = runner["Status"](Path(directory))
            status.publish(phase="downloading")
            with patch.dict(stage.__globals__, atomic=unittest.mock.Mock(side_effect=OSError("full"))):
                with self.assertRaises(OSError):
                    status.publish(phase="failed")
            status.flush()
            self.assertEqual(json.loads(status.path.read_text())["phase"], "failed")

    def test_workspace_failure_runs_the_active_player_without_recursion(self):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            (base / "active").write_text(VERSION)
            with patch("tempfile.mkdtemp", side_effect=OSError("full")), patch("os.execve", side_effect=SystemExit) as execute:
                with self.assertRaises(SystemExit):
                    runner["run"](base, "music")
                executable, args, env = execute.call_args.args
                self.assertEqual(executable, base / VERSION / "start.sh")
                self.assertEqual(args[-1], "music")
                self.assertNotIn("KEPT_PAIRED_UPDATES", env)
                self.assertNotIn("KEPT_UPDATE_CHANNEL", env)

    def test_staging(self):
        for extra, corrupt in [("", False), ("web/../../../escape", False), ("", True)]:
            info, body = fixture(extra, corrupt)
            with tempfile.TemporaryDirectory() as directory:
                work = Path(directory)
                def fetch(url, limit):
                    if url == runner["FEED"]:
                        return json.dumps(info)
                    self.assertEqual(url, runner["BASE"] + "v" + VERSION + "/" + BASE + ".tar.gz")
                    return body
                with patch.dict(stage.__globals__, fetch=fetch):
                    if extra or corrupt:
                        with self.assertRaises(ValueError):
                            stage(work, "0.12.0", "armv6")
                    else:
                        self.assertEqual(stage(work, "0.12.0", "armv6"), VERSION)
                        self.assertTrue((work / "candidate/web/index.html").exists())
                    self.assertFalse((work / "active").exists())


if __name__ == "__main__":
    unittest.main()
