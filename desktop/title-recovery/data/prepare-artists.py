"""Rebuild from the public MusicBrainz artist_credit and recording tables only."""
import argparse
import gzip
from pathlib import Path
import tempfile
import duckdb

MIN_RECORDINGS = 50
MIN_PAIR = 2
ROOT = Path(__file__).parent


def pair_id(artist, title):
    # FNV-1a, also used in artists.rs. Only a lookup hint for existing proposals.
    value = 14695981039346656037
    for byte in (artist + "\t" + title).encode():
        value = ((value ^ byte) * 1099511628211) & 0xFFFFFFFFFFFFFFFF
    return value


def build(db, pairs):
    db.read_parquet(str(pairs)).create_view("pairs")
    names = db.execute(r"""
        WITH artists AS (
            SELECT a FROM pairs WHERE length(a) BETWEEN 3 AND 100
            GROUP BY a HAVING sum(n) >= ?
        ), ambiguous AS (
            SELECT DISTINCT t FROM pairs SEMI JOIN artists ON t = artists.a
        )
        SELECT IF(t IS NULL, '+', '-') || a FROM artists
        LEFT JOIN ambiguous ON a = t ORDER BY a
    """, [MIN_RECORDINGS]).fetchall()
    text = "".join(name + "\n" for name, in names)
    (ROOT / "artists.txt.gz").write_bytes(gzip.compress(text.encode(), mtime=0))
    matches = db.execute("""
        SELECT a, t FROM pairs WHERE n >= ? AND length(a) >= 3 AND length(t) >= 2
    """, [MIN_PAIR])
    ids = []
    while batch := matches.fetchmany(10000):
        ids.extend(pair_id(a, t) for a, t in batch)
    with (ROOT / "artist-pairs.bin").open("wb") as file:
        for value in sorted(ids):
            file.write(value.to_bytes(8, "little"))
    print(len(names), "artist keys,", len(ids), "recording pairs")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("credits", type=Path)
    parser.add_argument("recordings", type=Path, nargs=4)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as work:
        db = duckdb.connect(config={"threads": 4, "memory_limit": "2700MB", "temp_directory": work})
        pairs = Path(work) / "pairs.parquet"
        db.execute(r"""
            COPY (
                WITH credits AS (
                    SELECT id, regexp_replace(lower(strip_accents(name)), '[^\p{L}\p{N}]', '', 'g') a
                    FROM read_parquet($credits)
                )
                SELECT a, regexp_replace(lower(strip_accents(r.name)), '[^\p{L}\p{N}]', '', 'g') t,
                    count(*) n
                FROM read_parquet($recordings) r JOIN credits c ON c.id = r.artist_credit
                WHERE NOT video GROUP BY a, t
            ) TO $destination (FORMAT PARQUET)
        """, {"credits": str(args.credits), "recordings": [str(p) for p in args.recordings], "destination": str(pairs)})
        build(db, pairs)
