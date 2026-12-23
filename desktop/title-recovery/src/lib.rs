// One in-memory batch. No filesystem access and no title labels in the input.
mod album;
#[cfg(any(test, target_arch = "wasm32"))]
mod album_artist;
mod artists;
#[cfg(any(test, target_arch = "wasm32"))]
mod duration;
mod encoding;
mod identity;
#[cfg(any(test, target_arch = "wasm32"))]
mod restore;
mod separate;
mod structure;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

const SEPARATORS: [&str; 10] = [
    " - ", " – ", " — ", " -- ", " ~ ", " · ", " | ", " :: ", " + ", " › ",
];
const MIN_SEQUENCE: u32 = 3;
const MAX_DIGITS: usize = 3;
use unicode_normalization::UnicodeNormalization;

#[derive(Default, Deserialize)]
struct Input {
    folder: usize,
    #[serde(default)]
    artist: String,
    #[serde(default)]
    album_artist: String,
    #[serde(default)]
    album: String,
    stem: String,
    track: Option<u32>,
    credits: Vec<String>,
}

#[derive(Default, Debug, Serialize)]
struct Extraction {
    candidate: String,
    supported: bool,
}

fn clean(text: &str) -> String {
    text.nfc()
        .collect::<String>()
        .replace('_', " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn numbered(text: &str, track: u32) -> Option<&str> {
    let end = text.find(|c: char| !c.is_ascii_digit())?;
    if end > MAX_DIGITS || text[..end].parse::<u32>().ok()? != track {
        return None;
    }
    let rest = &text[end..];
    // Require whitespace around ambiguous numeric punctuation (e.g. 3.14).
    let title = [" - ", " – ", " — ", ". ", ") ", "] ", " "]
        .into_iter()
        .find_map(|sep| rest.strip_prefix(sep))?;
    (!title.is_empty() && !title.starts_with(['-', '–', '—'])).then_some(title)
}

fn extract(input: Input) -> Extraction {
    let Some(track) = input.track.filter(|n| *n > 0) else {
        return Extraction::default();
    };
    let stem = clean(&input.stem);
    let credits: Vec<_> = input
        .credits
        .iter()
        .map(|s| clean(s).to_lowercase())
        .collect();
    let mut rest = stem.as_str();
    let mut supported = true;
    loop {
        if let Some(title) = numbered(rest, track) {
            // Keep the entire suffix, including subtitles and featured artists.
            // Artist and album names can also be titles, so defer ambiguous ones.
            // Without a verified prefix, a separator may introduce an artist
            // or album in either order. Leave these cases to the review stage.
            let has_fields = SEPARATORS.iter().any(|sep| title.contains(sep));
            let parts = title.split(" - ");
            let ambiguous = (rest == stem && has_fields)
                || parts
                    .clone()
                    .any(|part| credits.contains(&part.to_lowercase()))
                || parts.skip(1).any(|part| numbered(part, track).is_some());
            return Extraction {
                candidate: separate::without_video_label(title).to_owned(),
                supported: supported && !ambiguous,
            };
        }
        let Some((head, tail)) = rest.split_once(" - ") else {
            return Extraction::default();
        };
        supported &= credits.contains(&head.to_lowercase());
        rest = tail;
    }
}

// For untagged files, only infer a leading index when siblings use the
// same separator and padding and form an unbroken run starting at one.
fn leading(stem: &str) -> Option<(u32, usize, &'static str)> {
    let end = stem.find(|c: char| !c.is_ascii_digit())?;
    if end > MAX_DIGITS {
        return None;
    }
    let track = stem[..end].parse::<u32>().ok()?;
    let tail = &stem[end..];
    let sep = [" - ", ". ", ") ", "] ", "_", " "]
        .into_iter()
        .find(|s| tail.starts_with(s))?;
    let width = if stem.starts_with('0') { end } else { 0 };
    Some((track, width, sep))
}

fn batch(mut rows: Vec<Input>) -> Vec<Extraction> {
    let mut groups = HashMap::<_, HashSet<u32>>::new();
    for row in &rows {
        if let Some((n, width, sep)) = leading(&row.stem) {
            if row.track.is_none_or(|t| t == n) {
                groups
                    .entry((row.folder, width, sep))
                    .or_default()
                    .insert(n);
            }
        }
    }
    for row in &mut rows {
        if row.track.is_some() {
            continue;
        }
        if let Some((n, width, sep)) = leading(&row.stem) {
            let group = &groups[&(row.folder, width, sep)];
            if n > 0
                && (1..=n.max(MIN_SEQUENCE)).all(|v| group.contains(&v))
                && !clean(&row.stem).contains(" - ")
            {
                row.track = Some(n);
            }
        }
    }
    rows.into_iter().map(extract).collect()
}

#[derive(Serialize)]
struct Review {
    #[serde(flatten)]
    base: Extraction,
    credit_title: Option<String>,
    #[serde(flatten)]
    extra: structure::Extra,
    split: Option<separate::Split>,
    artist_hint: Option<separate::ArtistHint>,
    album_title: Option<String>,
    decoded: Option<String>,
}

fn review(rows: Vec<Input>, names: &artists::Artists) -> Vec<Review> {
    let suggestions = album::infer(&rows);
    let splits = separate::infer(&rows, &suggestions, names);
    let hints: Vec<_> = rows
        .iter()
        .zip(&splits)
        .map(|(row, split)| separate::artist_hint(row, split.as_ref(), names))
        .collect();
    let extras = structure::infer(&rows, &suggestions);
    let credits: Vec<_> = rows.iter().map(identity::credited).collect();
    let groups = encoding::evidence(&rows);
    let plain: Vec<_> = rows
        .iter()
        .map(|row| {
            let stem = clean(&row.stem);
            let simple = stem.starts_with(char::is_alphabetic)
                && !SEPARATORS.iter().any(|s| stem.contains(s));
            (row.folder, simple.then_some(stem))
        })
        .collect();
    batch(rows)
        .into_iter()
        .zip(suggestions)
        .zip(plain)
        .zip(
            credits
                .into_iter()
                .zip(extras)
                .zip(splits.into_iter().zip(hints)),
        )
        .map(
            |(((base, context), (folder, stem)), ((credit_title, extra), (split, artist_hint)))| {
                let text = if base.supported {
                    Some(base.candidate.as_str())
                } else {
                    context.title.as_deref().or(stem.as_deref())
                };
                let decoded = text.and_then(|t| encoding::recover(t, &groups[&folder]));
                Review {
                    base,
                    credit_title: credit_title
                        .map(|title| separate::without_video_label(&title).to_owned()),
                    extra,
                    split,
                    artist_hint,
                    album_title: context
                        .title
                        .map(|title| separate::without_video_label(&title).to_owned()),
                    decoded,
                }
            },
        )
        .collect()
}

// The worker owns a single instance. It copies in one batch and reads the
// result before reserving again. Neither host pointers nor imports are needed.
#[cfg(target_arch = "wasm32")]
mod bridge {
    use super::*;
    use std::cell::RefCell;
    thread_local! {
        static BUFFER: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    }
    #[unsafe(no_mangle)]
    pub extern "C" fn reserve(len: usize) -> *mut u8 {
        BUFFER.with_borrow_mut(|bytes| {
            bytes.resize(len, 0);
            bytes.as_mut_ptr()
        })
    }
    thread_local! {
        static ARTISTS: RefCell<artists::Artists> = RefCell::new(artists::Artists::default());
        static WORDS: RefCell<restore::Lexicon> = RefCell::new(restore::Lexicon::new());
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn artist_index(local: bool) {
        BUFFER.with_borrow(|bytes| {
            if let Ok(text) = std::str::from_utf8(bytes) {
                ARTISTS.with_borrow_mut(|names| names.load(text, local));
            }
        });
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn artist_pairs() {
        ARTISTS.with_borrow_mut(|names| names.load_pairs(BUFFER.take()));
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn dictionary() {
        BUFFER.with_borrow(|bytes| {
            if let Ok(text) = std::str::from_utf8(bytes) {
                WORDS.set(restore::lexicon(text));
            }
        });
    }

    fn transform<I: serde::de::DeserializeOwned, O: Serialize>(f: impl FnOnce(I) -> O) -> usize {
        BUFFER.with_borrow_mut(|bytes| {
            let Ok(rows) = serde_json::from_slice(bytes) else {
                return 0;
            };
            bytes.clear();
            if serde_json::to_writer(&mut *bytes, &f(rows)).is_err() {
                return 0;
            }
            bytes.len()
        })
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn process() -> usize {
        ARTISTS.with_borrow(|names| transform(|rows| review(rows, names)))
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn album_artists() -> usize {
        ARTISTS.with_borrow(|names| transform(|rows| album_artist::infer(rows, names)))
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn durations(count: usize, width: usize, ordered: bool) -> usize {
        BUFFER.with_borrow_mut(|bytes| {
            let hits = duration::search(bytes, count, width, ordered);
            bytes.clear();
            if serde_json::to_writer(&mut *bytes, &hits).is_err() {
                return 0;
            }
            bytes.len()
        })
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn spelling() -> usize {
        transform(|rows: Vec<restore::Row>| WORDS.with_borrow(|dict| restore::restore(&rows, dict)))
    }
    #[unsafe(no_mangle)]
    pub extern "C" fn output() -> *const u8 {
        BUFFER.with_borrow(|bytes| bytes.as_ptr())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn sample(stem: &str) -> Extraction {
        extract(Input {
            album: String::new(),
            folder: 0,
            stem: stem.into(),
            track: Some(3),
            credits: vec!["A".into(), "B".into()],
            ..Input::default()
        })
    }

    #[test]
    fn reviews_a_complete_credit_with_internal_separators() {
        let rows = vec![Input {
            artist: "A - B".into(),
            album: "C".into(),
            stem: "A - B - C - 01 - Finale".into(),
            track: Some(1),
            ..Input::default()
        }];
        let result = review(rows, &artists::Artists::default());
        assert_eq!(result[0].credit_title.as_deref(), Some("Finale"));
    }

    #[test]
    fn keeps_subtitles_and_numeric_titles() {
        let result = sample("A_-_B_-_03_Cafe\u{301}_-_II_(feat._D)");
        assert!(result.supported);
        assert_eq!(result.candidate, "Café - II (feat. D)");
        assert_eq!(sample("03 - 99 C").candidate, "99 C");
    }

    #[test]
    fn sequence_requires_same_folder_and_layout() {
        let inputs = [
            (0, "1_A"),
            (0, "2_B"),
            (0, "3_C"),
            (0, "5_E"),
            (1, "1_A"),
            (0, "2 B"),
        ]
        .into_iter()
        .map(|(folder, stem)| Input {
            album: String::new(),
            folder,
            stem: stem.into(),
            track: None,
            credits: vec![],
            ..Input::default()
        })
        .collect();
        let results = batch(inputs);
        assert!(results[..3].iter().all(|r| r.supported));
        assert!(results[3..].iter().all(|r| !r.supported));
    }

    #[test]
    fn requires_independent_evidence() {
        for stem in [
            "3.14",
            "04 C",
            "03",
            "3000 C",
            "A - 03 B",
            "X - 03 C",
            "03 A - C",
            "03 C - 03 D",
            "03 X – C",
            "003_C -- X",
            "03 X · C",
        ] {
            assert!(!sample(stem).supported);
        }
        assert_eq!(sample("X - 03 C").candidate, "C");
        assert!(
            extract(Input {
                album: String::new(),
                folder: 0,
                stem: "03 C".into(),
                track: None,
                credits: vec![],
                ..Input::default()
            })
            .candidate
            .is_empty()
        );
    }
}
