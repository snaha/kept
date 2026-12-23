// Use agreement between independent layouts, never a hidden title or file path.
use super::{Input, SEPARATORS, album::Suggestion, clean, numbered};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use unicode_normalization::UnicodeNormalization;

#[derive(Default, Serialize)]
pub struct Extra {
    numeric: Option<String>,
    series: Option<String>,
}

fn key(text: &str) -> String {
    clean(text)
        .to_lowercase()
        .nfd()
        .filter(|c| c.is_alphanumeric())
        .collect()
}

struct Pair<'a> {
    label: &'a str,
    numbers: (u8, u8),
}

// A single underscore is ambiguous. Require a separate, matching track
// index and, for longer names, an artist and album matching embedded credits.
fn numeric(row: &Input) -> Option<Pair<'_>> {
    let track = row.track.filter(|n| *n > 0)?;
    let artist = key(&row.artist);
    let album = key(&row.album);
    if artist.is_empty() || album.is_empty() {
        return None;
    }
    let stem = clean(&row.stem);
    let rest = if let Some((a, tail)) = stem.split_once(" - ") {
        if key(a) == artist {
            let (b, suffix) = tail.rsplit_once(" - ").and_then(|(head, last)| {
                let (b, n) = head.rsplit_once(" - ")?;
                Some((b, format!("{n} - {last}")))
            })?;
            if key(b) != album {
                return None;
            }
            suffix
        } else {
            stem
        }
    } else {
        stem
    };
    let text = numbered(&rest, track)?;
    let (a, b) = text.split_once(' ')?;
    let parse = |s: &str| {
        s.parse::<u8>()
            .ok()
            .filter(|n| *n > 0 && s.len() <= 2 && s.chars().all(|c| c.is_ascii_digit()))
    };
    let numbers = (parse(a)?, parse(b)?);
    let label = row.stem.get(row.stem.len().checked_sub(text.len())?..)?;
    (label == format!("{a}_{b}")).then_some(Pair { label, numbers })
}

fn part(head: &str) -> Option<(&str, u32)> {
    let (prefix, n) = head.rsplit_once(' ')?;
    if !prefix.chars().any(char::is_alphabetic) {
        return None;
    }
    Some((
        prefix,
        n.parse::<u32>().ok().filter(|n| *n > 0 && *n < u32::MAX)?,
    ))
}

pub fn infer(rows: &[Input], slots: &[Suggestion]) -> Vec<Extra> {
    let mut parts = HashMap::<_, HashSet<u32>>::new();
    let mut variants = HashMap::<_, Vec<_>>::new();
    for (row, slot) in rows.iter().zip(slots) {
        if let Some(pair) = numeric(row) {
            variants
                .entry((key(&row.artist), pair.numbers))
                .or_default()
                .push((key(&row.album), pair.label));
        }
        if let (Some(position), Some((prefix, n))) =
            (slot.position, slot.title.as_deref().and_then(part))
        {
            if row.track == Some(position) && !row.album.trim().is_empty() {
                parts
                    .entry((row.folder, &row.album, &row.artist, prefix))
                    .or_default()
                    .insert(n);
            }
        }
    }
    rows.iter()
        .zip(slots)
        .map(|(row, slot)| {
            let numeric = numeric(row).and_then(|pair| {
                let album = key(&row.album);
                variants
                    .get(&(key(&row.artist), pair.numbers))?
                    .iter()
                    .any(|(other, label)| other != &album && *label != pair.label)
                    .then(|| pair.label.replace('_', "/"))
            });
            let series = (|| {
                let track = slot.position?;
                if row.track != Some(track) || row.artist.trim().is_empty() {
                    return None;
                }
                let stem = clean(&row.stem);
                let text = numbered(&stem, track)?;
                let (head, subtitle) = text.split_once(" - ")?;
                let (prefix, n) = part(head)?;
                let peers = parts.get(&(row.folder, &row.album, &row.artist, prefix))?;
                (peers.contains(&(n - 1))
                    && peers.contains(&(n + 1))
                    && !peers.contains(&n)
                    && subtitle.chars().any(char::is_alphabetic)
                    && !SEPARATORS.iter().any(|s| subtitle.contains(s))
                    && !row.credits.iter().any(|c| key(c) == key(subtitle)))
                .then(|| text.to_owned())
            })();
            Extra { numeric, series }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn row(stem: &str, track: u32, album: &str) -> Input {
        Input {
            artist: "A".into(),
            stem: stem.into(),
            track: Some(track),
            album: album.into(),
            credits: vec!["A".into(), album.into()],
            ..Input::default()
        }
    }
    fn results(rows: &[Input]) -> Vec<Extra> {
        infer(rows, &crate::album::infer(rows))
    }
    #[test]
    fn numeric_titles_require_independent_albums_and_padding() {
        let mut rows = [row("a_-_b_-_02_-_7_8", 2, "B"), row("04 - 7_08", 4, "C")];
        rows[1].folder = 1;
        let found = results(&rows);
        assert_eq!(found[0].numeric.as_deref(), Some("7/8"));
        assert_eq!(found[1].numeric.as_deref(), Some("7/08"));
        for other in [
            row("04 - 7_08", 4, "B"),
            row("04 - 7_8", 4, "C"),
            row("04 - 7_08", 3, "C"),
            row("04 - 7 08", 4, "C"),
            row("04 - 7_08_09", 4, "C"),
        ] {
            rows[1] = other;
            assert!(results(&rows).iter().all(|r| r.numeric.is_none()));
        }
        rows[1] = row("04 - 7_08", 4, "C");
        rows[1].artist = "D".into();
        assert!(results(&rows).iter().all(|r| r.numeric.is_none()));
    }
    #[test]
    fn keeps_subtitle_only_inside_a_corroborated_series() {
        let mut rows = [
            row("01 Part 1", 1, "B"),
            row("02 Part 2 - Finale", 2, "B"),
            row("03 Part 3", 3, "B"),
        ];
        assert_eq!(results(&rows)[1].series.as_deref(), Some("Part 2 - Finale"));
        for middle in [
            "02 Another 2 - Finale",
            "02 Part 2 - B",
            "02 Part 2 - X - Y",
            "02 Part 7 - Outro",
        ] {
            rows[1].stem = middle.into();
            assert!(results(&rows)[1].series.is_none());
        }
        rows[1].stem = "02 Part 2 - Finale".into();
        rows[2].folder = 1;
        assert!(results(&rows)[1].series.is_none());
    }
}
