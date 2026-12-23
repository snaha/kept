// Only the second pass sees existing titles. Never let a newly inferred
// album credit become evidence for another track.
use crate::artists::{Artists, feature_count, residual_label};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

const MIN_TAGGED: usize = 3;
const MIN_MATCHED: usize = 2;
const MIN_MIXED_LENGTH: usize = 10;

#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Row {
    folder: usize,
    title: String,
    artist: String,
    album_artist: String,
    matched: String,
    target: bool,
    tagged_title: bool,
}

#[derive(Serialize, Debug)]
pub struct Hint {
    artist: String,
    evidence: &'static str,
}

#[derive(Default)]
struct Folder<'a> {
    tagged: HashMap<&'a str, HashSet<String>>,
    matches: HashMap<&'a str, HashSet<String>>,
    album_artists: HashSet<&'a str>,
}

fn acceptable(name: &str) -> bool {
    name.chars().any(char::is_alphabetic)
        && !matches!(
            name.to_lowercase().as_str(),
            "va" | "v.a." | "various artists" | "various" | "unknown" | "unknown artist"
        )
}

impl Folder<'_> {
    fn suggest(&self, row: &Row, names: &Artists) -> Option<Hint> {
        if !row.target
            || !row.artist.is_empty()
            || !row.matched.is_empty()
            || !row.title.chars().any(char::is_alphabetic)
            || feature_count(&row.title) > 0
            || residual_label(&row.title)
        {
            return None;
        }
        let title = row.title.trim().to_lowercase();
        let other_titles =
            |titles: &HashSet<String>| titles.len() - usize::from(titles.contains(&title));
        if self.tagged.len() == 1 {
            let (&artist, titles) = self.tagged.iter().next()?;
            if acceptable(artist)
                && other_titles(titles) >= MIN_TAGGED
                && self.album_artists.iter().all(|&a| a == artist)
                && self.matches.keys().all(|&a| a == artist)
            {
                let evidence = match names.evidence(artist, &row.title) {
                    Some("conflict") => return None,
                    Some("recording_pair")
                        if row.tagged_title && names.exact_pair(artist, &row.title) =>
                    {
                        "album_pair"
                    }
                    _ => "album_consensus",
                };
                return Some(Hint {
                    artist: artist.to_owned(),
                    evidence,
                });
            }
        }
        // A mixed folder is not a single-artist album. Only surface unique
        // indexed title matches for review, never a majority vote.
        if title.chars().filter(|c| c.is_alphanumeric()).count() < MIN_MIXED_LENGTH {
            return None;
        }
        let mut candidates = self
            .matches
            .iter()
            .filter(|(artist, _)| names.exact_pair(artist, &title));
        let (&artist, titles) = candidates.next()?;
        if candidates.next().is_some()
            || !acceptable(artist)
            || other_titles(titles) < MIN_MATCHED
            || self
                .tagged
                .keys()
                .any(|&a| a != artist && names.exact_pair(a, &title))
            || names.evidence(artist, &title) == Some("conflict")
        {
            return None;
        }
        Some(Hint {
            artist: artist.to_owned(),
            evidence: "folder_pair",
        })
    }
}

pub fn infer(rows: Vec<Row>, names: &Artists) -> Vec<Option<Hint>> {
    let mut folders = HashMap::<usize, Folder>::new();
    for row in &rows {
        let group = folders.entry(row.folder).or_default();
        if !row.album_artist.is_empty() {
            group.album_artists.insert(&row.album_artist);
        }
        if !row.artist.is_empty() {
            group
                .tagged
                .entry(&row.artist)
                .or_default()
                .insert(row.title.trim().to_lowercase());
        }
        if !row.matched.is_empty() {
            group
                .matches
                .entry(&row.matched)
                .or_default()
                .insert(row.title.trim().to_lowercase());
        }
    }
    rows.iter()
        .map(|row| folders[&row.folder].suggest(row, names))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn album() -> Vec<Row> {
        let mut rows: Vec<_> = (1..=MIN_TAGGED)
            .map(|i| Row {
                artist: "AAA Test".into(),
                title: format!("Test {i}"),
                ..Row::default()
            })
            .collect();
        rows.push(Row {
            target: true,
            tagged_title: true,
            title: "Test missing".into(),
            ..Row::default()
        });
        rows
    }

    #[test]
    fn distinct_credits_must_agree_in_one_folder() {
        let names = Artists::default();
        let hint = |rows| infer(rows, &names).pop().unwrap();
        assert_eq!(hint(album()).unwrap().evidence, "album_consensus");
        let mut rows = album();
        rows[0].folder = 1;
        assert!(hint(rows).is_none());
        let mut rows = album();
        rows[0].title = rows[1].title.clone();
        assert!(hint(rows).is_none());
        let mut rows = album();
        rows[1].artist = "BBB Test".into();
        assert!(hint(rows).is_none());
        let mut rows = album();
        rows[1].album_artist = "Various Artists".into();
        assert!(hint(rows).is_none());
        let mut rows = album();
        rows.last_mut().unwrap().title.push_str(" feat. BBB Test");
        assert!(hint(rows).is_none());
    }

    #[test]
    fn indexed_titles_need_independent_support_and_mixed_matches_stay_in_review() {
        let mut names = Artists::default();
        names.load_pairs(
            crate::artists::pair_id("aaatest", "testmissing")
                .to_le_bytes()
                .to_vec(),
        );
        let hint = |rows| infer(rows, &names).pop().unwrap();
        assert_eq!(hint(album()).unwrap().evidence, "album_pair");
        let mut rows = album();
        rows.last_mut().unwrap().tagged_title = false;
        assert_eq!(hint(rows).unwrap().evidence, "album_consensus");
        let mixed = || {
            let mut rows = album();
            for row in &mut rows[..MIN_TAGGED] {
                row.matched = std::mem::take(&mut row.artist);
            }
            rows[0].matched = "BBB Test".into();
            rows
        };
        assert_eq!(hint(mixed()).unwrap().evidence, "folder_pair");
        let mut rows = mixed();
        rows[1].matched.clear();
        assert!(hint(rows).is_none());
        let mut ids = ["aaatest", "bbbtest"].map(|a| crate::artists::pair_id(a, "testmissing"));
        ids.sort_unstable();
        names.load_pairs(ids.into_iter().flat_map(u64::to_le_bytes).collect());
        assert!(infer(mixed(), &names).pop().unwrap().is_none());
    }
}
