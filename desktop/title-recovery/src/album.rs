// Album evidence comes from filenames, track numbers and album tags only.
// Never pass a reference title into this module.
use super::{Input, MAX_DIGITS, MIN_SEQUENCE, clean};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Default)]
pub struct Suggestion {
    pub position: Option<u32>,
    pub title: Option<String>,
}

#[derive(Hash, Eq, PartialEq, Clone)]
struct Layout {
    prefix: String,
    separator: &'static str,
}

struct Slot {
    layout: Layout,
    number: u32,
    title: Option<String>,
}

fn slots(row: &Input) -> Vec<Slot> {
    let stem = clean(&row.stem);
    let mut result = Vec::new();
    for (start, _) in stem.match_indices(|c: char| c.is_ascii_digit()) {
        let prefix = &stem[..start];
        if !prefix.is_empty() && !prefix.ends_with([' ', '-']) {
            continue;
        }
        let digits = &stem[start..];
        let end = digits
            .find(|c: char| !c.is_ascii_digit())
            .unwrap_or(digits.len());
        if end > MAX_DIGITS {
            continue;
        }
        let Ok(number) = digits[..end].parse::<u32>() else {
            continue;
        };
        if number == 0 {
            continue;
        }
        let tail = &digits[end..];
        let (separator, title) = if tail.is_empty() {
            if !prefix.to_lowercase().ends_with("track ") {
                continue;
            }
            ("", None)
        } else {
            if !prefix.is_empty() && !prefix.ends_with('-') && !prefix.ends_with(" - ") {
                continue;
            }
            let Some(sep) = [" - ", ". ", ") ", " ", "-"]
                .into_iter()
                .find(|s| tail.starts_with(s))
            else {
                continue;
            };
            let text = &tail[sep.len()..];
            if text.is_empty() || !text.chars().any(char::is_alphabetic) {
                continue;
            }
            (sep, Some(text.to_owned()))
        };
        // Compilation artists may differ while the album and track layout agree.
        let mut key = prefix.to_lowercase();
        let album = clean(&row.album).to_lowercase();
        if !album.is_empty() && key.ends_with(&format!(" - {album} - ")) {
            key = format!(" - {album} - ");
        }
        result.push(Slot {
            layout: Layout {
                prefix: key,
                separator,
            },
            number,
            title,
        });
    }
    result
}

pub fn infer(rows: &[Input]) -> Vec<Suggestion> {
    let candidates: Vec<_> = rows.iter().map(slots).collect();
    let mut counts = HashMap::<_, HashSet<u32>>::new();
    let mut offsets = HashMap::<_, Vec<i64>>::new();
    let mut duplicates = HashSet::new();
    let mut sizes = HashMap::new();
    for (row, slots) in rows.iter().zip(&candidates) {
        *sizes.entry(row.folder).or_insert(0usize) += 1;
        for slot in slots {
            let key = (row.folder, &slot.layout);
            if let Some(track) = row.track {
                offsets
                    .entry(key)
                    .or_default()
                    .push(i64::from(slot.number) - i64::from(track));
            }
            if !counts.entry(key).or_default().insert(slot.number) {
                duplicates.insert(key);
            }
        }
    }
    rows.iter()
        .zip(&candidates)
        .map(|(row, slots)| {
            let mut matches = slots.iter().filter(|slot| {
                let key = (row.folder, &slot.layout);
                let numbers = &counts[&key];
                // Require a coherent run and at least half the folder. A stray file
                // in a mixed downloads folder cannot establish an album.
                let consistent = offsets.get(&key).is_none_or(|votes| {
                    votes.iter().all(|v| *v == 0)
                        || (!slot.layout.prefix.is_empty()
                            && slot.title.is_some()
                            && votes.len() >= MIN_SEQUENCE as usize
                            && votes[0].abs() == 1
                            && votes.iter().all(|v| *v == votes[0]))
                });
                consistent
                    && !duplicates.contains(&key)
                    && numbers.len() >= MIN_SEQUENCE as usize
                    && numbers.len() * 2 >= sizes[&row.folder]
                    && numbers
                        .iter()
                        .any(|n| (1..MIN_SEQUENCE).all(|d| numbers.contains(&(n + d))))
            });
            let Some(slot) = matches.next() else {
                return Suggestion::default();
            };
            if matches.next().is_some() {
                return Suggestion::default();
            }
            let title = slot.title.clone().filter(|text| {
                !super::SEPARATORS.iter().any(|sep| text.contains(sep))
                    && !text.starts_with(['-', '–', '—'])
                    && !text.chars().any(char::is_control)
            });
            Suggestion {
                // Consistent offsets identify the suffix but not the true track index.
                position: offsets
                    .get(&(row.folder, &slot.layout))
                    .is_none_or(|v| v[0] == 0)
                    .then_some(slot.number),
                title,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn rows(names: &[&str]) -> Vec<Input> {
        names
            .iter()
            .map(|name| Input {
                stem: name.to_string(),
                ..Input::default()
            })
            .collect()
    }
    #[test]
    fn reconstructs_a_compact_layout_without_guessing_an_absent_title() {
        let a = infer(&rows(&["A-B-1-X", "A-B-2-Y", "A-B-3-Z"]));
        assert_eq!(a[1].title.as_deref(), Some("Y"));
        let b = infer(&rows(&["Track 02", "Track 03", "Track 04"]));
        assert_eq!(b[0].position, Some(2));
        assert!(b.iter().all(|s| s.title.is_none()));
    }
    #[test]
    fn rejects_conflicts_and_unrelated_folders() {
        let mut a = rows(&["01 - X", "02 - Y", "03 - Z", "03 - W"]);
        assert!(infer(&a).iter().all(|s| s.title.is_none()));
        a[2].folder = 1;
        a[3].track = Some(4);
        assert!(infer(&a).iter().all(|s| s.title.is_none()));
    }
    #[test]
    fn offset_supports_only_the_title() {
        let mut a = rows(&["A-2-X", "A-3-Y", "A-4-Z", "A-5-W"]);
        for (r, n) in a.iter_mut().zip(1..=3) {
            r.track = Some(n);
        }
        let result = infer(&a);
        assert_eq!(result[3].title.as_deref(), Some("W"));
        assert!(result[3].position.is_none());
        a[1].track = Some(3);
        assert!(infer(&a).iter().all(|r| r.title.is_none()));
    }

    #[test]
    fn matches_album_across_different_artists() {
        let mut a = rows(&["X - A - B - 01 C", "Y - A - B - 02 D", "Z - A - B - 03 E"]);
        for r in &mut a {
            r.album = "A - B".into();
        }
        assert_eq!(infer(&a)[0].title.as_deref(), Some("C"));
    }
}
