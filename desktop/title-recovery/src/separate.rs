// Album tags can disambiguate compact filenames. Without credits, only propose
// a split in a folder that repeatedly uses explicit, spaced separators.
use super::artists::{Artists, feature_count, residual_label};
use super::{Input, MIN_SEQUENCE, album::Suggestion, clean};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use unicode_normalization::UnicodeNormalization;

#[derive(Debug, Serialize)]
pub struct Split {
    artist: String,
    title: String,
    evidence: &'static str,
    removed_label: bool,
    ambiguous: bool,
}

#[derive(Serialize)]
pub struct ArtistHint {
    artist: String,
    title: String,
    evidence: &'static str,
}

// Derive the artist independently so a song with an existing title can
// participate. The caller must compare that title before accepting the hint.
pub fn artist_hint(row: &Input, split: Option<&Split>, names: &Artists) -> Option<ArtistHint> {
    if !row.artist.trim().is_empty() {
        return None;
    }
    let stem = row.stem.nfc().collect::<String>();
    let (artist, title, source) = if let Some(pair) = split {
        if pair.ambiguous || pair.evidence == "numbered" {
            return None;
        }
        (pair.artist.clone(), pair.title.clone(), pair.evidence)
    } else {
        let (left, right) = dash(&stem)?;
        if strip_label(left) != left || left.contains('_') || right.contains('_') {
            return None;
        }
        let title = video_title(right);
        let source = names.evidence(left, &title).unwrap_or("filename");
        (left.to_owned(), title, source)
    };
    let credit = names.evidence(&artist, &title);
    if artist.chars().any(char::is_control)
        || !artist.chars().any(char::is_alphabetic)
        || artist.starts_with(|c: char| c.is_ascii_digit()) && source != "recording_pair"
        || key(&title).is_empty()
        || residual_label(&artist)
        || credit == Some("conflict")
    {
        return None;
    }
    let evidence = if source == "recording_pair"
        && !residual_label(&title)
        && feature_count(&stem) == 0
        && !artist.contains([',', '&', '+', '|', ';'])
        && !artist.to_lowercase().contains(" x ")
    {
        "recording_pair"
    } else if source == "reversed" {
        "reversed"
    } else if source == "media_suffix" {
        "recurring_credit"
    } else if let Some("recording_pair") = credit {
        "check_credit"
    } else {
        credit.unwrap_or("filename")
    };
    Some(ArtistHint {
        artist,
        title,
        evidence,
    })
}

fn key(text: &str) -> String {
    text.to_lowercase()
        .nfd()
        .filter(|c| c.is_alphanumeric())
        .collect()
}
fn divider(c: char) -> bool {
    matches!(c, '-' | '–' | '—' | '_' | ' ')
}
fn digits(text: &str) -> Option<u32> {
    if text.is_empty()
        || text.len() > super::MAX_DIGITS
        || !text.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    text.parse().ok().filter(|n| *n > 0)
}
fn take_number(s: &str) -> Option<(u32, &str)> {
    let (a, b) = s.split_once(divider)?;
    Some((
        digits(a.trim_end_matches('.'))?,
        b.trim_start_matches(divider),
    ))
}

// Compare accent-insensitively, but slice only on original character boundaries.
fn credit_end(text: &str, credit: &str) -> Option<usize> {
    let mut matched = String::new();
    for (i, c) in text.char_indices() {
        if matched == credit && divider(c) {
            return Some(i);
        }
        if c.is_alphanumeric() {
            matched.extend(c.to_lowercase().nfd().filter(|c| c.is_alphanumeric()));
            if !credit.starts_with(&matched) {
                break;
            }
        }
    }
    None
}

fn tagged(row: &Input, stem: &str, album_title: Option<&str>) -> Option<Split> {
    let artist = key(&row.artist);
    if artist.chars().count() < 2
        || matches!(
            artist.as_str(),
            "variousartists" | "unknownartist" | "various"
        )
    {
        return None;
    }
    for (offset, c) in stem.char_indices() {
        if !c.is_alphanumeric() {
            continue;
        }
        let prefix = &stem[..offset];
        if !prefix.is_empty()
            && !prefix.ends_with(divider)
            && !prefix.ends_with(|c: char| c.is_ascii_digit())
        {
            continue;
        }
        let text = &stem[offset..];
        let Some(end) = credit_end(text, &artist) else {
            continue;
        };
        let prefix = prefix.trim_end_matches(divider);
        let last = prefix
            .rsplit(divider)
            .next()
            .unwrap_or_default()
            .trim_end_matches('.');
        let indexed = digits(last).is_some_and(|n| row.track == Some(n));
        if !prefix.is_empty() && !indexed && !prefix.chars().any(|c| c.is_ascii_digit()) {
            continue;
        }
        if digits(last).is_some() && !indexed && row.track.is_some() {
            continue;
        }
        let separator = &text[end..];
        let mut tail = separator.trim_start_matches(divider);
        let explicit = separator[..separator.len() - tail.len()].contains(['-', '–', '—']);
        // Only refine an existing album extraction when it still contains
        // the credited artist followed by a real delimiter and the entire title.
        if let Some(previous) = album_title {
            if !explicit || key(previous) != format!("{artist}{}", key(tail)) {
                continue;
            }
        }
        let mut strong = indexed;
        let album = key(&row.album);
        if !album.is_empty() {
            if let Some(pos) = credit_end(tail, &album) {
                let after = tail[pos..].trim_start_matches(divider);
                if take_number(after).is_some_and(|(n, _)| row.track == Some(n)) {
                    tail = after;
                }
            }
        }
        if !indexed {
            if let Some((n, rest)) = take_number(tail) {
                if row.track != Some(n) {
                    continue;
                }
                tail = rest;
                strong = true;
            }
        }
        if !strong
            && (!prefix.is_empty() || !explicit || tail.starts_with(|c: char| c.is_ascii_digit()))
        {
            continue;
        }
        let raw = clean(tail);
        let value = without_video_label(&raw);
        if !value.chars().any(char::is_alphabetic) || key(value) == album || key(value) == artist {
            continue;
        }
        return Some(Split {
            artist: row.artist.clone(),
            title: value.into(),
            evidence: "credit",
            removed_label: value != raw,
            ambiguous: false,
        });
    }
    None
}

fn dash(stem: &str) -> Option<(&str, &str)> {
    let mut depth = 0usize;
    let mut split = None;
    for (i, c) in stem.char_indices() {
        match c {
            '(' | '[' => depth += 1,
            ')' | ']' => depth = depth.saturating_sub(1),
            '-' | '–' | '—'
                if depth == 0
                    && stem[..i].ends_with(' ')
                    && stem[i + c.len_utf8()..].starts_with(' ') =>
            {
                if split.is_some() {
                    return None;
                }
                split = Some((stem[..i].trim(), stem[i + c.len_utf8()..].trim()));
            }
            _ => {}
        }
    }
    split
}

const LABELS: &[&str] = &[
    "official music video",
    "official video",
    "official hd video",
    "official hd music video",
    "official",
    "video",
    "audio",
    "official audio",
    "official lyric video",
    "official lyrics video",
    "official video hd",
    "official music video hd",
    "music video",
    "lyrics",
    "lyric video",
    "lyrics video",
    "video oficial",
    "video oficial hd",
    "official visualizer",
];
// Only promote a literal trailing label on a forward, folder-supported pair.
// A credit anywhere in the pair can change where the artist boundary belongs.
fn media_suffix(stem: &str, right: &str, title: &str) -> bool {
    if !title.chars().any(char::is_alphabetic)
        || stem.contains([',', '&', '+', '|', ';'])
        || strip_label(title) != title
        || stem.split(|c: char| !c.is_alphanumeric()).any(|word| {
            matches!(
                word.to_ascii_lowercase().as_str(),
                "ft" | "feat" | "featuring" | "prod" | "vs" | "x" | "with"
            )
        })
    {
        return false;
    }
    let Some(suffix) = right.strip_prefix(title).and_then(|s| s.strip_prefix(' ')) else {
        return false;
    };
    let label = suffix
        .strip_prefix('(')
        .and_then(|s| s.strip_suffix(')'))
        .or_else(|| suffix.strip_prefix('[').and_then(|s| s.strip_suffix(']')))
        .unwrap_or(suffix);
    label.contains(' ') && LABELS.contains(&label.to_ascii_lowercase().as_str())
}

fn without_lyric_suffix(stem: &str) -> &str {
    match stem.rsplit_once(" - ") {
        Some((head, label))
            if label.eq_ignore_ascii_case("with lyrics") && dash(head).is_some() =>
        {
            head
        }
        _ => stem,
    }
}

fn strip_label(text: &str) -> &str {
    for (open, close) in [('(', ')'), ('[', ']')] {
        if let Some((title, label)) = text.strip_suffix(close).and_then(|s| s.rsplit_once(open)) {
            if LABELS.contains(&label.trim().to_lowercase().as_str()) {
                return title.trim_end();
            }
        }
    }
    for label in LABELS {
        let Some(i) = text.len().checked_sub(label.len()) else {
            continue;
        };
        if text.get(i..).is_some_and(|s| s.eq_ignore_ascii_case(label))
            && text[..i].ends_with(' ')
            && label.contains(' ')
        {
            return text[..i].trim_end();
        }
    }
    text
}

// A track number or a known artist is enough to extract a title, but not
// enough to treat a lone word like "Video" or "Lyrics" as disposable.
pub(super) fn without_video_label(text: &str) -> &str {
    let title = strip_label(text);
    if title == text || title.is_empty() {
        return text;
    }
    let label = text[title.len()..]
        .trim_matches([' ', '(', ')', '[', ']'])
        .to_ascii_lowercase();
    if label.contains("official") && label.contains("video") {
        title
    } else {
        text
    }
}

// A feature credit may follow a video label. Keep the credit, even when
// the label itself is removed. Never strip qualifiers like "live" or "edit".
fn video_title(text: &str) -> String {
    for (i, _) in text.match_indices(' ') {
        let after = &text[i + 1..];
        if ["ft. ", "feat. ", "featuring "].iter().any(|prefix| {
            after
                .get(..prefix.len())
                .is_some_and(|p| p.eq_ignore_ascii_case(prefix))
        }) {
            let before = strip_label(&text[..i]);
            if before != &text[..i] && !before.is_empty() {
                if before.to_lowercase().ends_with(&after.to_lowercase()) {
                    return before.into();
                }
                return format!("{before} {after}");
            }
        }
    }
    strip_label(text).into()
}

fn untagged(row: &Input) -> bool {
    row.artist.trim().is_empty()
        && row.album.trim().is_empty()
        && row.album_artist.trim().is_empty()
}

// A repeated prefix with distinct suffixes is evidence even on compilations
// where duplicate track positions prevent album sequence inference.
fn compact(stem: &str) -> Option<(&str, &str)> {
    let (a, b) = stem.split_once("_-_")?;
    if b.contains("_-_") || !b.chars().any(char::is_alphabetic) {
        return None;
    }
    let artist = match a.split_once('_') {
        Some((n, rest)) if n.starts_with('0') && digits(n).is_some() => rest,
        _ => a,
    };
    if artist.chars().any(|c| c.is_ascii_digit()) || !artist.chars().any(char::is_alphabetic) {
        return None;
    }
    Some((artist, b))
}

pub fn infer(rows: &[Input], slots: &[Suggestion], names: &Artists) -> Vec<Option<Split>> {
    let mut counts = HashMap::new();
    let mut prefixes = HashMap::<_, HashSet<_>>::new();
    // In a reversed collection a trailing media label can belong to the
    // artist. Require different songs under the same prefix and reject
    // repeated right sides under different prefixes.
    let mut by_artist = HashMap::<_, HashSet<_>>::new();
    let mut by_title = HashMap::<_, HashSet<_>>::new();
    let mut prefixes_seen = HashSet::new();
    for row in rows {
        if untagged(row) {
            if let Some((a, b)) = compact(&row.stem) {
                prefixes.entry((row.folder, a)).or_default().insert(b);
            }
        }
        let Some((a, b)) = dash(&row.stem) else {
            continue;
        };
        if !untagged(row) || !a.chars().any(char::is_alphabetic) || b.is_empty() {
            continue;
        }
        *counts.entry(row.folder).or_insert(0u32) += 1;
        if strip_label(a) != a || a.contains('_') || b.contains('_') {
            continue;
        }
        let artist = a.nfc().collect::<String>().to_lowercase();
        let title = key(&video_title(b));
        let prefix = key(a);
        prefixes_seen.insert((row.folder, prefix.clone()));
        if title == prefix || title.is_empty() {
            continue;
        }
        by_artist
            .entry((row.folder, artist.clone()))
            .or_default()
            .insert(title.clone());
        by_title
            .entry((row.folder, title))
            .or_default()
            .insert(artist);
    }
    // If even one sibling might be the same work by different performers,
    // a repeated prefix is not sufficient evidence for this artist.
    by_artist.retain(|(folder, _), titles| {
        titles.len() > 1
            && titles.iter().all(|title| {
                by_title
                    .get(&(*folder, title.clone()))
                    .is_some_and(|artists| artists.len() == 1)
            })
    });
    rows.iter()
        .zip(slots)
        .map(|(row, slot)| {
            let stem = row.stem.nfc().collect::<String>();
            if !row.artist.trim().is_empty() {
                return tagged(row, &stem, slot.title.as_deref());
            }
            if !untagged(row) || slot.title.is_some() {
                return None;
            }
            // A sequence established by album inference can disambiguate
            // "number_artist_-_title" without guessing from a lone file.
            let cleaned = clean(&stem);
            let indexed = slot
                .position
                .and_then(|n| super::numbered(&cleaned, n))
                .and_then(dash);
            if indexed.is_none() {
                if let Some((a, b)) = compact(&row.stem) {
                    if prefixes
                        .get(&(row.folder, a))
                        .is_some_and(|titles| titles.len() >= MIN_SEQUENCE as usize)
                    {
                        return Some(Split {
                            artist: clean(a),
                            title: clean(b),
                            evidence: "repeated",
                            removed_label: false,
                            ambiguous: true,
                        });
                    }
                }
            }
            let bare = without_lyric_suffix(&stem);
            let (mut left, mut right) = if let Some(parts) = indexed {
                parts
            } else {
                if counts.get(&row.folder).copied().unwrap_or_default() < MIN_SEQUENCE {
                    return None;
                }
                dash(bare)?
            };
            let reversed = strip_label(left) != left;
            if reversed {
                if strip_label(right) != right {
                    return None;
                }
                std::mem::swap(&mut left, &mut right);
            }
            let mut artist = left;
            let mut ambiguous = left.contains('_') || right.contains('_');
            if let Some((num, rest)) = left.split_once(' ') {
                if let Some(n) = digits(num.trim_end_matches('.')) {
                    if row.track == Some(n) || num.ends_with('.') && row.track.is_none() {
                        artist = rest.trim()
                    } else if num.starts_with('0') || row.track.is_some() {
                        return None;
                    } else {
                        ambiguous = true
                    }
                }
            }
            let title = video_title(right);
            if !artist.chars().any(char::is_alphabetic)
                || artist.chars().any(char::is_control)
                || title.is_empty()
                || title.chars().any(char::is_control)
                || key(&title).is_empty()
            {
                return None;
            }
            let recognized = names.evidence(artist, &title);
            let conflict = recognized == Some("conflict")
                || prefixes_seen.contains(&(row.folder, key(&title)));
            let explicit_label = right.strip_prefix(&title).is_some_and(|suffix| {
                suffix.starts_with(' ')
                    && suffix.trim().contains(' ')
                    && strip_label(right) == title
            });
            Some(Split {
                artist: artist.into(),
                removed_label: title != right || bare != stem,
                evidence: if reversed {
                    "reversed"
                } else if indexed.is_some() {
                    "numbered"
                } else if ambiguous
                    || artist != left
                    || bare != stem
                    || conflict
                    || residual_label(&title)
                    || feature_count(right) > 1
                {
                    "filename"
                } else if recognized == Some("recording_pair") {
                    "recording_pair"
                } else if let Some(source) = recognized.filter(|_| title == right || explicit_label)
                {
                    source
                } else if media_suffix(&stem, right, &title)
                    && by_artist.contains_key(&(row.folder, artist.to_lowercase()))
                {
                    "media_suffix"
                } else {
                    "filename"
                },
                title,
                ambiguous,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn row(stem: &str) -> Input {
        Input {
            stem: stem.into(),
            ..Input::default()
        }
    }
    fn run(rows: &[Input]) -> Vec<Option<Split>> {
        infer(rows, &crate::album::infer(rows), &Artists::default())
    }
    #[test]
    fn splits_only_supported_layouts_and_keeps_version_information() {
        let mut rows = [
            row("A - B (Live - Hall) [Official HD Music Video]"),
            row("C — D (Official Audio) feat. E"),
            row("F - G (Remix)"),
            row("H - I - J"),
            row("K - L"),
        ];
        rows[4].folder = 1;
        let got = run(&rows);
        assert_eq!(got[0].as_ref().unwrap().title, "B (Live - Hall)");
        assert_eq!(got[1].as_ref().unwrap().title, "D feat. E");
        assert_eq!(got[2].as_ref().unwrap().title, "G (Remix)");
        assert!(!got[2].as_ref().unwrap().removed_label);
        assert!(got[3].is_none() && got[4].is_none());
    }
    #[test]
    fn label_can_identify_a_reversed_pair() {
        let got = run(&[
            row("A (Official Video) - B"),
            row("50 C - D"),
            row("02 E - F"),
        ]);
        let reversed = got[0].as_ref().unwrap();
        assert_eq!((&*reversed.artist, &*reversed.title), ("B", "A"));
        assert_eq!(got[1].as_ref().unwrap().artist, "50 C");
        assert!(got[1].as_ref().unwrap().ambiguous);
        assert!(got[2].is_none());
    }
    #[test]
    fn preselection_needs_a_forward_split_and_one_complete_media_suffix() {
        let rows = [
            row("AA - One (Live) [Official HD Music Video]"),
            row("BB - Two Video Oficial"),
            row("CC - Three (Video)"),
            row("DD - Four (Official Audio) ft. EE"),
            row("FF feat. GG - Five (Official Video)"),
            row("Six (Official Video) - HH"),
            row("II - Seven"),
            row("JJ - Eight (Lyrics) (Official Music Video)"),
            row("KK - Nine (Official)"),
            row("LL - Ten (Official Video) feat. MM"),
            row("NN & OO - Eleven (Official Video)"),
            row("AA - Twelve"),
            row("BB - Thirteen"),
            row("CC - Fourteen"),
            row("FF feat. GG - Fifteen"),
            row("NN & OO - Sixteen"),
        ];
        let got = run(&rows);
        let promoted: Vec<_> = got
            .iter()
            .flatten()
            .filter(|s| s.evidence == "media_suffix")
            .map(|s| s.title.as_str())
            .collect();
        assert_eq!(promoted, ["One (Live)", "Two"]);
    }

    #[test]
    fn repeated_right_sides_and_copies_do_not_establish_direction() {
        let mut rows = [
            row("First - AA (Official Video)"),
            row("Second - AA (Official Video)"),
            row("First - BB (Official Video)"),
            row("Third - CC (Official Video)"),
            row("Third - CC [Official Audio]"),
            row("Third - DD"),
            row("Fourth - FOURTH (Official Video)"),
            row("Fourth - EE (Official Video)"),
            row("Fourth - FF (Official Video)"),
            row("EE - GG"),
        ];
        rows[5].folder = 1;
        let got = run(&rows);
        assert_eq!(got[0].as_ref().unwrap().evidence, "filename");
        assert_eq!(got[1].as_ref().unwrap().evidence, "filename");
        assert_eq!(got[2].as_ref().unwrap().evidence, "filename");
        assert_eq!(got[3].as_ref().unwrap().evidence, "filename");
        assert_eq!(got[6].as_ref().unwrap().evidence, "filename");
        assert_eq!(got[7].as_ref().unwrap().evidence, "filename");
        assert_eq!(got[8].as_ref().unwrap().evidence, "media_suffix");
    }

    #[test]
    fn indexed_layout_needs_consistent_siblings() {
        let mut rows = [row("01_A_-_One"), row("02_B_-_Two"), row("03_C_-_Three")];
        let got = run(&rows);
        assert_eq!(got[1].as_ref().unwrap().artist, "B");
        assert_eq!(got[1].as_ref().unwrap().title, "Two");
        rows[2].folder = 1;
        assert!(run(&rows)[1].is_none());
    }
    #[test]
    fn repeated_credit_counts_distinct_suffixes_only() {
        let mut rows = [row("A_B_-_Two"), row("A_B_-_One"), row("A_B_-_One")];
        assert!(run(&rows).iter().all(Option::is_none));
        rows[2] = row("A_B_-_Three");
        let got = run(&rows);
        assert_eq!(got[0].as_ref().unwrap().artist, "A B");
        assert_eq!(got[0].as_ref().unwrap().title, "Two");
    }
    #[test]
    fn known_credit_keeps_versions_and_literal_titles() {
        for title in [
            "Official Video",
            "(Official Video)",
            "Song (Video)",
            "Song (Live)",
            "Song [Remix]",
            "Song feat. AA",
        ] {
            assert_eq!(without_video_label(title), title);
        }
        assert_eq!(
            without_video_label("Song (Live) [Official Music Video]"),
            "Song (Live)"
        );
        assert_eq!(
            without_video_label("Song feat. AA (Official Video)"),
            "Song feat. AA"
        );
    }

    #[test]
    fn compact_credit_requires_word_boundaries_and_correct_number() {
        let mut item = row("cat17_02_Cafe_-_Blue_Sky");
        item.artist = "Café".into();
        item.track = Some(2);
        let got = tagged(&item, &item.stem, None).unwrap();
        assert_eq!(got.title, "Blue Sky");
        for bad in [
            "03_Cafe_-_Blue_Sky",
            "02_Cafeteria-Blue",
            "Wrong - Blue",
            "Cafe-0032-03Blue",
        ] {
            assert!(tagged(&item, bad, None).is_none());
        }
        assert!(tagged(&item, "Cafe - Album - 02 Blue", Some("Blue")).is_none());
    }
}
