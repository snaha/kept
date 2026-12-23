// This index can support or veto a proposed split. It never supplies title text.
use std::collections::{HashMap, HashSet};
use unicode_normalization::UnicodeNormalization;

#[derive(Default)]
pub struct Artists {
    local: HashSet<String>,
    // True when the credit does not also occur as a recording title.
    public: HashMap<String, bool>,
    pairs: Vec<u8>,
}

fn key(name: &str) -> String {
    name.to_lowercase()
        .nfd()
        .filter(|c| c.is_alphanumeric())
        .collect()
}

// Stable FNV-1a lookup keys shared with data/prepare-artists.py.
pub(super) fn pair_id(artist: &str, title: &str) -> u64 {
    const OFFSET: u64 = 14695981039346656037;
    const PRIME: u64 = 1099511628211;
    artist
        .bytes()
        .chain([b'\t'])
        .chain(title.bytes())
        .fold(OFFSET, |h, byte| (h ^ u64::from(byte)).wrapping_mul(PRIME))
}

const FEATURES: [&str; 5] = [" ft. ", " feat. ", " featuring ", " feat ", " ft "];

pub fn feature_count(text: &str) -> usize {
    let lower = text.to_ascii_lowercase().replace(['(', '['], " ");
    FEATURES
        .iter()
        .map(|marker| lower.matches(marker).count())
        .sum()
}

fn feature(text: &str) -> Option<(&str, &str)> {
    let lower = text.to_ascii_lowercase().replace(['(', '['], " ");
    FEATURES.iter().find_map(|marker| {
        let i = lower.find(marker)?;
        Some((&text[..i], &text[i + marker.len()..]))
    })
}

fn title_base(title: &str) -> &str {
    // Match a named version to the core song only for a recognized qualifier.
    // The full version must remain in the displayed proposal.
    let Some(i) = [" (", " ["].iter().filter_map(|s| title.find(s)).min() else {
        return title;
    };
    if title.ends_with([')', ']'])
        && title[i..]
            .to_ascii_lowercase()
            .split(|c: char| !c.is_alphanumeric())
            .any(|w| matches!(w, "live" | "remix" | "edit" | "version" | "mix"))
    {
        &title[..i]
    } else {
        title
    }
}

pub fn residual_label(title: &str) -> bool {
    title.contains("  ")
        || title
            .to_ascii_lowercase()
            .split(|c: char| !c.is_alphanumeric())
            .any(|w| {
                matches!(
                    w,
                    "clip"
                        | "hd"
                        | "hq"
                        | "4k"
                        | "video"
                        | "audio"
                        | "official"
                        | "oficial"
                        | "lyric"
                        | "lyrics"
                        | "captioned"
                        | "visualizer"
                        | "subtitles"
                )
            })
}

impl Artists {
    pub fn load(&mut self, names: &str, local: bool) {
        if local {
            self.local = names
                .lines()
                .map(key)
                .filter(|s| s.chars().count() >= 3)
                .collect();
        } else {
            self.public = names
                .lines()
                .filter_map(|line| {
                    let (flag, name) = line.split_at_checked(1)?;
                    Some((name.to_owned(), flag == "+"))
                })
                .collect();
        }
    }

    pub fn load_pairs(&mut self, bytes: Vec<u8>) {
        self.pairs = bytes;
    }

    #[cfg(any(test, target_arch = "wasm32"))]
    pub fn exact_pair(&self, artist: &str, title: &str) -> bool {
        self.pair(&key(artist), &key(title))
    }

    fn pair(&self, artist: &str, title: &str) -> bool {
        // Search the original byte buffer without making a second copy in
        // WebAssembly memory. The file is sorted by numeric key, little endian.
        const WIDTH: usize = size_of::<u64>();
        let wanted = pair_id(artist, title);
        let mut low = 0;
        let mut high = self.pairs.len() / WIDTH;
        while low < high {
            let mid = low + (high - low) / 2;
            let bytes = &self.pairs[mid * WIDTH..(mid + 1) * WIDTH];
            match u64::from_le_bytes(bytes.try_into().unwrap()).cmp(&wanted) {
                std::cmp::Ordering::Less => low = mid + 1,
                std::cmp::Ordering::Greater => high = mid,
                std::cmp::Ordering::Equal => return true,
            }
        }
        false
    }

    fn collaboration(&self, first: &str, guest: &str, title: &str) -> bool {
        !guest.is_empty()
            && ["feat", "ft", "featuring", "", "and", "x", "with"]
                .iter()
                .any(|join| self.pair(&format!("{first}{join}{guest}"), title))
    }

    pub fn evidence(&self, artist: &str, title: &str) -> Option<&'static str> {
        let a = key(artist);
        let t = key(title);
        let base = key(title_base(title));
        if a == base || a == t || self.pair(&t, &a) || self.pair(&base, &a) {
            return Some("conflict");
        }
        if self.pair(&a, &t) {
            return Some("recording_pair");
        }
        // A matching song alone cannot establish a guest credit. Keep
        // the entire proposed string, and require the guest in the index.
        if let Some((head, guest)) = feature(title) {
            return Some(if self.collaboration(&a, &key(guest), &key(head)) {
                "recording_pair"
            } else {
                "conflict"
            });
        }
        if self.pair(&a, &base) {
            return Some("recording_pair");
        }
        let lower = artist.to_ascii_lowercase();
        let joined = feature(artist).or_else(|| {
            [", ", " & ", " x "]
                .iter()
                .find_map(|separator| lower.split_once(separator))
        });
        if let Some((first, rest)) = joined {
            if self.collaboration(&key(first), &key(rest), &t) {
                return Some("recording_pair");
            }
        }
        if [&t, &base]
            .iter()
            .any(|s| self.public.contains_key(*s) || self.local.contains(*s))
        {
            return Some("conflict");
        }
        if self.local.contains(&a) && self.public.get(&a) != Some(&false) {
            return Some("local_artist");
        }
        if self.public.get(&a) == Some(&true) {
            return Some("public_artist");
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_and_session_credits_cannot_overrule_ambiguity() {
        let mut names = Artists::default();
        names.load("+aaatest\n-bbbtest\n", false);
        names.load("ĆccTest\nBbbTest", true);
        assert_eq!(names.evidence("AAA Test", "Title1"), Some("public_artist"));
        assert_eq!(names.evidence("CCC Test", "Title1"), Some("local_artist"));
        assert_eq!(names.evidence("BBB Test", "Title1"), None);
        assert_eq!(names.evidence("AAA Test", "CCC Test"), Some("conflict"));
        names.load("", true);
        assert_eq!(names.evidence("CCC Test", "Title1"), None);
    }

    #[test]
    fn pairs_respect_direction_versions_and_guest_credits() {
        let mut names = Artists::default();
        let mut ids = [
            pair_id("aaatest", "title1"),
            pair_id("bbbestfeatc", "title2"),
            pair_id("ccctest", "title3"),
        ];
        ids.sort_unstable();
        names.load_pairs(ids.into_iter().flat_map(u64::to_le_bytes).collect());
        for (artist, title) in [
            ("AAA Test", "Title 1 (Live)"),
            ("BBB Est", "Title 2 ft. C"),
            ("CCC Test", "Title 3"),
        ] {
            assert_eq!(names.evidence(artist, title), Some("recording_pair"));
        }
        assert_eq!(names.evidence("Title 1", "AAA Test"), Some("conflict"));
        assert_eq!(
            names.evidence("AAA Test", "Title 1 ft. D"),
            Some("conflict")
        );
        assert_eq!(names.evidence("AAA Test", "Title 1 (Unrelated)"), None);
        assert!(residual_label("Title 1 (Official Video) HD"));
        assert!(residual_label("Title 1 Clip"));
        assert!(!residual_label("Title 1 (Live)"));
    }
}
