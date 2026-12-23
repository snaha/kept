"""Rebuild the standalone Hungarian data with wordfreq==3.1.1."""
from gzip import compress
from pathlib import Path
from wordfreq import get_frequency_dict

words = sorted(get_frequency_dict("hu").items())
text = "".join(f"{word}\t{freq}\n" for word, freq in words
               if word.isalpha() and word.islower() and len(word) >= 2)
Path(__file__).with_name("hu.tsv.gz").write_bytes(compress(text.encode(), mtime=0))
