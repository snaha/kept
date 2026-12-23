# Hungarian word frequencies

The separate data file hu.tsv.gz is adapted from [wordfreq 3.1.1](https://github.com/rspeer/wordfreq/tree/v3.1.1) by Robyn Speer and contributors, © 2022 Robyn Speer. The data and this adaptation are distributed under [Creative Commons Attribution-ShareAlike 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The preparation script filters the Hungarian list to lowercase alphabetic words of two or more characters, sorts them and converts the frequencies to compressed tab-separated text.

Source credits from wordfreq include [Wikipedia](https://www.wikipedia.org/), [ParaCrawl](https://paracrawl.eu/), the [Leeds Internet Corpus](http://corpus.leeds.ac.uk/list.html), [OpenSubtitles](https://www.opensubtitles.org/) via [OPUS OpenSubtitles 2018](https://opus.nlpl.eu/OpenSubtitles.php), [Google Books Ngram Viewer](https://books.google.com/ngrams), and the freely available [SUBTLEX data by Marc Brysbaert and colleagues](http://crr.ugent.be/programs-data/subtitle-frequencies). For language-specific sources and citations see the [upstream documentation](https://pypi.org/project/wordfreq/3.1.1/).

# Offline artist recognition

The artist and recording lookup files are derived exclusively from the
[MusicBrainz core database](https://musicbrainz.org/doc/About/Data_License)
(CC0), using the [public table snapshot](https://huggingface.co/datasets/tompipe/musicbrainz/tree/9357ae906ee193777b32f1c31ddb964d423b437f).
Only artist_credit IDs and names and recording artist_credit, name and video
fields are used. No private collection, playback data or user feedback is
part of these files.

Rebuild with Python and DuckDB 1.5.1 from this directory. Pass the snapshot's
artist_credit parquet followed by all four recording parquets.

```sh
python3 prepare-artists.py "$DATA"/artist_credit/*.parquet "$DATA"/recording/*.parquet
```

The script groups non-video recordings by normalized artist and title.
`artists.txt.gz` includes credits with at least 50 recordings. A minus sign
marks a credit that also occurs as a title. `artist-pairs.bin` contains sorted
little-endian 64-bit FNV-1a keys for combinations appearing at least twice.
Keys use normalized UTF-8 artist and title separated by a tab. They are
matching hints and do not identify a recording or its version.

# Optional album durations

The optional SQLite pack is built from the same public MusicBrainz snapshot.
The [manifest](duration-snapshot.json) pins checksums for the track, medium,
release and artist_credit tables. The pack stores track lengths, track titles,
artist credit names and release names, grouped by disc in track order.
The [builder](../../scripts/album-index.py) uses no user's library.
