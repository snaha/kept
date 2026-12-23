use super::{Input, clean};
use encoding_rs::WINDOWS_1252;
use std::collections::HashMap;

#[derive(Default)]
pub struct Evidence {
    mixed: bool,
    dotted: usize,
}

// These are reversible CP437 -> CP852 byte reinterpretations. An isolated
// diaeresis or a Greek word is not evidence of an encoding error.
fn central(c: char) -> char {
    match c {
        'ï' => 'ő',
        'è' => 'Ő',
        '√' => 'ű',
        'δ' => 'Ű',
        '╡' => 'Á',
        '╓' => 'Í',
        'α' => 'Ó',
        'Θ' => 'Ú',
        _ => c,
    }
}

fn mixed_word(word: &str) -> bool {
    word.chars().any(|c| c.is_ascii_alphabetic())
        && word
            .chars()
            .any(|c| matches!(c, 'Θ' | 'α' | 'δ' | '╡' | '╓' | '√'))
        && word
            .chars()
            .map(central)
            .all(|c| c.is_ascii_alphabetic() || "őŐűŰáéíóöúüÁÉÍÓÖÚÜ".contains(c))
}

pub fn evidence(rows: &[Input]) -> HashMap<usize, Evidence> {
    let mut groups = HashMap::<_, Evidence>::new();
    for row in rows {
        let stem = clean(&row.stem);
        let group = groups.entry(row.folder).or_default();
        group.mixed |= stem
            .split(|c: char| !c.is_alphabetic() && !matches!(c, '╡' | '╓' | '√'))
            .any(mixed_word);
        group.dotted += usize::from(stem.contains('ï'));
    }
    groups
}

pub fn recover(text: &str, group: &Evidence) -> Option<String> {
    // Undo UTF-8 bytes interpreted as Windows-1252 only on a lossless round trip.
    if text.contains(['Ã', 'Â', 'â']) {
        let (bytes, _, invalid) = WINDOWS_1252.encode(text);
        if let (false, Ok(decoded)) = (invalid, std::str::from_utf8(&bytes)) {
            let (roundtrip, _, errors) = WINDOWS_1252.decode(&bytes);
            if !errors
                && roundtrip == text
                && !decoded.contains(['�', 'Ã', 'Â'])
                && !decoded.chars().any(char::is_control)
                && decoded.len() < text.len()
            {
                return Some(clean(decoded));
            }
        }
    }
    if group.mixed
        && group.dotted >= 2
        && text.chars().any(|c| central(c) != c)
        && text.chars().map(central).all(|c| {
            !c.is_alphabetic() || c.is_ascii_alphabetic() || "őŐűŰáéíóöúüÁÉÍÓÖÚÜ".contains(c)
        })
    {
        return Some(text.chars().map(central).collect());
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_reversible_decoding() {
        let g = Evidence::default();
        assert_eq!(recover("CafÃ©", &g).as_deref(), Some("Café"));
        for text in ["Café", "naïve", "Θέμα", "Â", "Ã�"] {
            assert!(recover(text, &g).is_none());
        }
    }

    #[test]
    fn legacy_decoding_needs_sibling_evidence() {
        let rows = ["Θt", "Kï", "Fï"].map(|s| Input {
            stem: s.into(),
            ..Input::default()
        });
        let groups = evidence(&rows);
        assert_eq!(recover("Kï", &groups[&0]).as_deref(), Some("Kő"));
        assert!(recover("Θέμα", &groups[&0]).is_none());
    }
}
