"""Synthetic, offline regression checks for the two Dig rankings."""

import os
import unittest
from importlib import import_module
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import numpy as np


class RankingTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with TemporaryDirectory() as folder:
            root = Path(folder) / "full"
            root.mkdir()
            for name in ("sources", "library"):
                (root / f"{name}.json").write_text("[]")
            with patch.dict(os.environ, LAB=folder, KEPT_DB="", KEPT_ROOTS="[]"):
                cls.worker = import_module("kept-moments")

    def rank(self, values, duration):
        return self.worker.rank_windows(np.array(values), duration)

    def test_isolated_peak_wins_only_by_section(self):
        rows = [
            dict(offset=0, n=3, duration=30, copy="steady"),
            dict(offset=3, n=3, duration=30, copy="peak"),
        ]
        scores = np.array([2, 2, 2, 0, 9, 0])
        items = {i: (i, dict(id=i)) for i in range(len(rows))}
        with (
            patch.object(self.worker, "ROWS", rows),
            patch.object(self.worker, "similarity", return_value=scores) as encode,
            patch.object(self.worker, "source"),
        ):
            result = self.worker.search(items, "brass", None, None, None)
        encode.assert_called_once()
        self.assertEqual(result["songs"][0], dict(id=0, at=0))
        self.assertEqual(result["sections"][0], dict(id=1, at=10))
        self.assertEqual(result["ranges"], {0: [[0, 30]], 1: [[10, 20]]})
        self.assertEqual(len(result["songs"]), 1)

    def test_sort_before_truncation(self):
        # Strong median, continuous match, highest peak, then background.
        rows = [dict(offset=i * 3, n=3, duration=30, copy=i) for i in range(5)]
        scores = np.array([7, 7, 0, 5, 5, 5, 9, 5, 0] + [0] * 6)
        items = {i: (i, dict(id=i, albumId=str(i))) for i in range(len(rows))}
        with (
            patch.object(self.worker, "ROWS", rows),
            patch.object(self.worker, "similarity", return_value=scores),
            patch.object(self.worker, "source"),
            patch.object(self.worker, "LIMIT", 1),
        ):
            result = self.worker.search(items, "brass", None, None, None)
            scoped = self.worker.search(items, "brass", None, None, None, ["1"])
            self.assertEqual([song["id"] for song in scoped["songs"]], [1])
            self.assertFalse(
                self.worker.search(items, "brass", None, None, None, [])["songs"]
            )
        for key, winner in (
            ("songs", 0),
            ("consistentSongs", 1),
            ("peakSongs", 2),
            ("sections", 2),
            ("consistentSections", 1),
            ("sustainedSections", 0),
        ):
            self.assertEqual(result[key][0]["id"], winner)
            self.assertEqual(len(result[key]), 1)

    def test_merge_and_trim(self):
        self.assertEqual(
            self.worker.match_ranges([True, True, False, True], 34),
            [[0, 20], [30, 34]],
        )

    def test_album_counts_precede_truncation(self):
        rows = [dict(offset=i, n=1, duration=10, copy=i) for i in range(8)]
        items = {i: (i, dict(id=i, albumId="album")) for i in range(8)}
        with (
            patch.object(self.worker, "ROWS", rows),
            patch.object(self.worker, "LIMIT", 1),
            patch.object(
                self.worker, "similarity", return_value=np.array([0] * 3 + [1] * 5)
            ),
            patch.object(self.worker, "source"),
        ):
            result = self.worker.search(items, "brass", None, None, None)
        self.assertEqual(len(result["songs"]), 1)
        self.assertEqual(result["albumMatches"], {"album": 5})

    def test_tail_only_counts_for_elapsed_seconds(self):
        score, index = self.rank([1, 1, 0, 9], 31)
        self.assertEqual(score[0], 1)
        self.assertAlmostEqual(score[1], 29 / 31)
        self.assertEqual(index, 0)
        self.assertEqual(self.rank([1], 2), ((1, 1), 0))

    def test_half_is_not_a_majority(self):
        self.assertEqual(self.rank([0, 2], 20)[0][0], 0)
        self.assertEqual(self.rank([2, 0], 19)[0][0], 2)


if __name__ == "__main__":
    unittest.main()
