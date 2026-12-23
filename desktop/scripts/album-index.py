"""Install a checksummed duration pack or build one from public MusicBrainz tables."""
import argparse
import hashlib
import itertools
import json
import os
from pathlib import Path
import sqlite3
import struct
import subprocess
import tempfile
import zlib

VERSION = 1
PAGE = 256
MIN_TRACKS = 5
MAX_TRACKS = 100
MAX_DECISECONDS = 65535
MAX_LABEL_BYTES = 16 * 1024 * 1024
MANIFEST = Path(__file__).resolve().parents[1] / 'title-recovery/data/duration-snapshot.json'
BASE = 'https://huggingface.co/datasets/tompipe/musicbrainz/resolve/'


def checksum(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def download(url, path, digest):
    if not path.exists() or checksum(path) != digest:
        subprocess.run(['curl', '--fail', '--location', '--proto', '=https',
                        '--retry', '3', '--continue-at', '-', '--output', str(path), url], check=True)
        if checksum(path) != digest:
            raise ValueError(f'Checksum failed for {path.name}. Remove it and retry.')


def snapshot(directory):
    manifest = json.loads(MANIFEST.read_text())
    for name, digest in manifest['files'].items():
        target = directory / Path(name).name
        download(BASE + manifest['revision'] + '/' + name, target, digest)
    return [directory / Path(f).name for f in manifest['files'] if f.startswith('data/track/')]


def albums(directory, parts):
    import duckdb
    db = duckdb.connect(config={'threads': 3, 'memory_limit': '4GB', 'preserve_insertion_order': False,
                                'temp_directory': str(directory / 'spill')})
    try:
        db.read_parquet([str(f) for f in parts]).create_view('tracks')
        for table in ('medium', 'release', 'artist_credit'):
            db.read_parquet(str(directory / (table + '-00000.parquet'))).create_view(table)
        # Partition by medium ID so a disc never straddles two sorts.
        batch = 750000
        maximum = db.execute('SELECT max(medium) FROM tracks').fetchone()[0]
        for start in range(0, maximum + 1, batch):
            db.execute("""
              SELECT t.medium, m.track_count, t.position, (t.length + 50) // 100,
                     r.name, a.name, t.name
              FROM tracks t
              JOIN medium m ON t.medium=m.id
              JOIN release r ON m.release=r.id
              JOIN artist_credit a ON a.id=t.artist_credit
              WHERE t.medium BETWEEN ? AND ? AND m.track_count BETWEEN ? AND ? AND t.position > 0
                AND NOT t.is_data_track AND t.length BETWEEN 100 AND ?
                AND length(a.name) BETWEEN 1 AND 512 AND length(t.name) BETWEEN 1 AND 512
                AND length(r.name) BETWEEN 1 AND 512
              ORDER BY t.medium, t.position
            """, [start, start + batch - 1, MIN_TRACKS, MAX_TRACKS, MAX_DECISECONDS * 100])
            rows = itertools.chain.from_iterable(iter(lambda: db.fetchmany(50000), []))
            for _, group in itertools.groupby(rows, key=lambda row: row[0]):
                tracks = list(group)
                if len(tracks) != tracks[0][1] or any(t[2] != i for i, t in enumerate(tracks, 1)):
                    continue
                yield tracks[0][4], [(t[3], t[5], t[6]) for t in tracks]
    finally:
        db.close()


def build(path, source):
    db = sqlite3.connect(path)
    db.executescript(f"""
      PRAGMA user_version={VERSION};
      CREATE TABLE signatures(id INTEGER PRIMARY KEY, width INTEGER NOT NULL, durations BLOB NOT NULL);
      CREATE INDEX by_width ON signatures(width);
      CREATE TABLE labels(id INTEGER PRIMARY KEY, payload BLOB NOT NULL);
    """)
    pages = {}
    total = 0

    def flush(width, page):
        durations = b''.join(row[0] for row in page)
        labels = json.dumps([row[1] for row in page], ensure_ascii=False, separators=(',', ':')).encode()
        if len(labels) > MAX_LABEL_BYTES:
            if len(page) == 1:
                raise ValueError('Oversized catalog record')
            mid = len(page) // 2
            flush(width, page[:mid])
            flush(width, page[mid:])
            return
        block = db.execute('INSERT INTO signatures(width,durations) VALUES (?,?)', (width, durations))
        db.execute('INSERT INTO labels VALUES (?,?)', (block.lastrowid, zlib.compress(labels, 1)))
        page.clear()

    try:
        for album, tracks in source:
            width = len(tracks)
            page = pages.setdefault(width, [])
            durations = struct.pack(f'<{width}H', *(t[0] for t in tracks))
            page.append((durations, [album, [t[1:] for t in tracks]]))
            if len(page) == PAGE:
                flush(width, page)
            total += 1
            if total % 100000 == 0:
                print(f'{total:,} media indexed', flush=True)
        for width, page in pages.items():
            if page:
                flush(width, page)
        if not total:
            raise ValueError('No complete media found')
        db.commit()
        print(f'{total:,} media indexed in total')
    finally:
        db.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path, help='Kept profile or staging directory')
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--url', help='HTTPS URL for a published SQLite pack')
    mode.add_argument('--build', type=Path, help='cache for the pinned public snapshot')
    parser.add_argument('--sha256')
    args = parser.parse_args()
    if args.url and not args.sha256:
        parser.error('--url requires --sha256')
    args.directory.mkdir(parents=True, exist_ok=True)
    destination = args.directory / 'album-durations.sqlite'
    with tempfile.TemporaryDirectory(dir=args.directory) as tmp:
        pack = Path(tmp) / destination.name
        if args.url:
            download(args.url, pack, args.sha256)
        else:
            args.build.mkdir(parents=True, exist_ok=True)
            build(pack, albums(args.build, snapshot(args.build)))
        db = sqlite3.connect(pack)
        try:
            db.execute('PRAGMA trusted_schema=OFF')
            if db.execute('PRAGMA user_version').fetchone()[0] != VERSION:
                raise ValueError('Unsupported duration pack')
            db.execute('SELECT width, durations, payload FROM signatures JOIN labels USING(id) LIMIT 1')
            if db.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
                raise ValueError('Invalid duration pack')
        finally:
            db.close()
        os.replace(pack, destination)
        print(f'Installed {destination.name} SHA-256 {checksum(destination)}')


if __name__ == '__main__':
    main()
