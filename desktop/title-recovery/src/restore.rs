// Review pass over inferred values only. Hidden reference titles are not inputs.
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

const MIN_ALBUM: usize = 3;
const MIN_LANGUAGE_WORDS: usize = 6;
const MIN_ACCENT_WORDS: usize = 4;
const DOMINANCE: f64 = 5.;
const MIN_ALBUM_WORD: usize = 6;
const COVERAGE_NUMERATOR: usize = 2;
const COVERAGE_DENOMINATOR: usize = 3;
const MIN_ROOT: usize = 4;
const MIN_WORD: usize = 2;
pub type Lexicon = HashMap<String, Vec<(String, f64)>>;

#[derive(Default, Deserialize)]
pub struct Row {
    folder: usize,
    value: String,
    stem: String,
    album: String,
    artist: String,
    heading: Option<String>,
}
#[derive(Serialize, Default)]
pub struct Repair {
    spelling: Option<String>,
    heading: Option<String>,
}
fn fold(s: &str) -> String {
    s.to_lowercase()
        .nfd()
        .filter(|c| c.is_alphanumeric() && !is_combining_mark(*c))
        .collect()
}
pub fn lexicon(data: &str) -> Lexicon {
    let mut map = Lexicon::new();
    for line in data.lines() {
        let Some((word, freq)) = line.split_once('\t') else {
            continue;
        };
        let key = fold(word);
        if key.is_ascii() && key.len() >= MIN_WORD {
            map.entry(key)
                .or_default()
                .push((word.to_string(), freq.parse().unwrap_or_default()));
        }
    }
    for values in map.values_mut() {
        values.sort_by(|a, b| b.1.total_cmp(&a.1));
    }
    map
}
fn capital(word: &str) -> String {
    let mut chars = word.chars();
    let Some(c) = chars.next() else {
        return String::new();
    };
    c.to_uppercase().collect::<String>() + chars.as_str()
}
fn words(text: &str) -> impl Iterator<Item = &str> {
    text.split(|c: char| !c.is_alphabetic())
        .filter(|w| !w.is_empty())
}
fn replace_words(text: &str, mut convert: impl FnMut(&str) -> String) -> String {
    let mut result = String::new();
    let mut start = 0;
    for (i, c) in text.char_indices() {
        if !c.is_alphabetic() {
            result.push_str(&convert(&text[start..i]));
            result.push(c);
            start = i + c.len_utf8();
        }
    }
    result + &convert(&text[start..])
}
fn preferred<'a>(lower: &str, dict: &'a Lexicon) -> Option<&'a str> {
    let variants = dict.get(lower)?;
    let (best, weight) = variants.first()?;
    if variants
        .get(1)
        .is_some_and(|(_, other)| *weight <= DOMINANCE * other)
    {
        return None;
    }
    Some(best)
}

// Productive compounds need not appear in the word list. Accept exactly one
// split into two independently supported words and never split a known word.
fn compound(lower: &str, dict: &Lexicon) -> Option<String> {
    if !lower.is_ascii() || dict.contains_key(lower) || lower.len() < MIN_ROOT * 2 {
        return None;
    }
    let mut splits = (MIN_ROOT..=lower.len() - MIN_ROOT).filter_map(|i| {
        let (a, b) = lower.split_at(i);
        Some(format!("{}{}", preferred(a, dict)?, preferred(b, dict)?))
    });
    let best = splits.next()?;
    splits.next().is_none().then_some(best)
}

fn accented(word: &str, dict: &Lexicon) -> Option<String> {
    if !word.is_ascii() || word.len() < MIN_WORD {
        return None;
    }
    let lower = word.to_lowercase();
    let best = preferred(&lower, dict)
        .map(str::to_owned)
        .or_else(|| compound(&lower, dict))?;
    if best == lower {
        return None;
    }
    if lower == word {
        Some(best)
    } else if capital(&lower) == word {
        Some(capital(&best))
    } else {
        None
    }
}
#[derive(Default)]
struct Group {
    count: usize,
    slugs: usize,
    vocabulary: HashSet<String>,
    hits: HashSet<String>,
    accents: HashSet<String>,
    albums: HashSet<String>,
}
fn slug(r: &Row) -> bool {
    r.stem.contains("_-_")
        && !r.stem.contains(' ')
        && !r.stem.chars().any(char::is_uppercase)
        && r.artist.chars().any(char::is_uppercase)
}
// A bare heading can be a lyric fragment, quoted text or an all-caps display.
// Require evidence of missing marks, not just a different capitalisation.
fn adds_marks(old: &str, candidate: &str) -> bool {
    let accented = |text: &str| text.nfd().filter(|c| is_combining_mark(*c)).count();
    let punctuation = ['¿', '¡', '?', '!'];
    (accented(candidate) > accented(old)
        || punctuation
            .iter()
            .any(|&c| candidate.contains(c) && !old.contains(c)))
        && !candidate.starts_with(['“', '"', '«'])
        && candidate.to_uppercase() != candidate
}

pub fn restore(rows: &[Row], dict: &Lexicon) -> Vec<Repair> {
    let mut groups = HashMap::<usize, Group>::new();
    for r in rows {
        let g = groups.entry(r.folder).or_default();
        g.count += 1;
        g.slugs += usize::from(slug(r));
        g.albums.insert(r.album.clone());
        for word in words(&r.value) {
            let key = fold(word);
            if key.len() >= MIN_WORD {
                g.vocabulary.insert(key.clone());
            }
            if dict.contains_key(&key) {
                g.hits.insert(key.clone());
            }
            if accented(word, dict).is_some() {
                g.accents.insert(key);
            }
        }
    }
    rows.iter()
        .map(|r| {
            let g = &groups[&r.folder];
            let key = fold(&r.value);
            if key.is_empty() {
                return Repair::default();
            }
            let mut next = r.value.clone();
            let same_album = g.albums.len() == 1 && !r.album.is_empty();
            if same_album && g.count >= MIN_ALBUM && g.slugs == g.count {
                next = next
                    .split_whitespace()
                    .map(capital)
                    .collect::<Vec<_>>()
                    .join(" ");
            } else if same_album
                && g.count >= MIN_ALBUM
                && g.hits.len() >= MIN_LANGUAGE_WORDS
                && g.accents.len() >= MIN_ACCENT_WORDS
                && g.hits.len() * COVERAGE_DENOMINATOR >= g.vocabulary.len() * COVERAGE_NUMERATOR
                && r.value.is_ascii()
            {
                next = replace_words(&next, |word| {
                    let lower = word.to_lowercase();
                    let album_word = words(&r.album).find(|a| !a.is_ascii() && fold(a) == lower);
                    if let Some(a) =
                        album_word.filter(|_| word.is_ascii() && word.len() >= MIN_ALBUM_WORD)
                    {
                        if word == capital(&lower) {
                            return capital(&a.to_lowercase());
                        }
                    }
                    accented(word, dict).unwrap_or_else(|| word.to_owned())
                });
            }
            // A title that repeats its album can borrow its punctuation and accents.
            if !r.album.is_empty()
                && key == fold(&r.album)
                && r.value.is_ascii()
                && r.album.nfd().any(is_combining_mark)
            {
                next = if r.album.to_uppercase() == r.album {
                    capital(&r.album.to_lowercase())
                } else {
                    r.album.clone()
                };
            }
            let heading = r
                .heading
                .as_deref()
                .and_then(|line| {
                    let short = line.split_once(" (").map(|(a, _)| a).unwrap_or(line);
                    [line, short]
                        .into_iter()
                        .map(str::trim)
                        .find(|s| !s.chars().any(char::is_control) && fold(s) == key)
                })
                .map(|s| s.nfc().collect::<String>())
                .filter(|s| s != &r.value && s != &next && adds_marks(&r.value, s));
            Repair {
                spelling: (next != r.value && fold(&next) == key).then_some(next),
                heading,
            }
        })
        .collect()
}
#[cfg(test)]
mod tests {
    use super::*;
    fn row(value: &str) -> Row {
        Row {
            value: value.into(),
            album: "A".into(),
            artist: "B".into(),
            stem: format!("b_-_a_-_{}", value.replace(' ', "_")),
            ..Row::default()
        }
    }

    #[test]
    fn uniform_lowercase_is_folder_specific() {
        let mut rows = vec![row("red blue"), row("green"), row("rain"), row("alone")];
        rows[3].folder = 1;
        let repairs = restore(&rows, &Lexicon::new());
        assert_eq!(repairs[0].spelling.as_deref(), Some("Red Blue"));
        assert!(repairs[3].spelling.is_none());
        rows[1].stem = "Green".into();
        assert!(
            restore(&rows, &Lexicon::new())
                .iter()
                .all(|r| r.spelling.is_none())
        );
    }

    #[test]
    fn album_punctuation_alone_is_not_a_title_credit() {
        let mut r = row("Example");
        r.album = "Example!".into();
        assert!(restore(&[r], &Lexicon::new())[0].spelling.is_none());
    }

    #[test]
    fn headings_require_same_letters_and_added_marks() {
        for (text, heading, expected) in [
            ("Como estas", "¿Cómo estás? (credits)", Some("¿Cómo estás?")),
            ("Blue", "BLUE", None),
            ("Blue", "“Blue”,", None),
            ("Blue", "Blue sky!", None),
            ("Deux", "Deux !", Some("Deux !")),
        ] {
            let mut r = row(text);
            r.heading = Some(heading.into());
            assert_eq!(
                restore(&[r], &Lexicon::new())[0].heading.as_deref(),
                expected
            );
        }
    }

    #[test]
    fn compounds_require_one_split_and_no_whole_word() {
        let dict = lexicon("áaaa\t1\nbbbb\t1\n");
        assert_eq!(accented("Aaaabbbb", &dict).as_deref(), Some("Áaaabbbb"));
        let known = lexicon("áaaa\t1\nbbbb\t1\naaaabbbb\t1\n");
        assert!(accented("Aaaabbbb", &known).is_none());
        let ambiguous = lexicon("áaaa\t1\nbbbbb\t1\náaaab\t1\nbbbb\t1\n");
        assert!(accented("Aaaabbbbb", &ambiguous).is_none());
    }

    #[test]
    fn ambiguous_dictionary_entries_abstain() {
        let dict = lexicon("bár\t1\nbär\t1\nkék\t1\n");
        assert_eq!(accented("Kek", &dict).as_deref(), Some("Kék"));
        for text in ["bar", "kék", "KEK", "unknown"] {
            assert!(accented(text, &dict).is_none());
        }
    }

    #[test]
    fn dictionary_requires_broad_language_evidence() {
        let dict = lexicon("kék\t1\nzöld\t1\npiros\t1\nfehér\t1\nbarna\t1\nsárga\t1\n");
        let mut rows = vec![row("Kek, zold!"), row("piros feher"), row("barna sarga")];
        for r in &mut rows {
            r.stem = r.value.clone();
        }
        assert_eq!(
            restore(&rows, &dict)[0].spelling.as_deref(),
            Some("Kék, zöld!")
        );
        rows.push(row("blue red green orange white"));
        assert!(restore(&rows, &dict).iter().all(|r| r.spelling.is_none()));
    }
}
