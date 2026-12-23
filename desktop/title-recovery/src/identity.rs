use super::{Input, clean, numbered};

// Match the complete prefix before splitting. A literal separator may be
// part of an artist or album name, including on two-track releases.
pub fn credited(row: &Input) -> Option<String> {
    let n = row.track.filter(|n| *n > 0)?;
    let album = clean(&row.album).replace(" / ", " - ");
    let artist = clean(&row.artist);
    if artist.is_empty() || album.is_empty() {
        return None;
    }
    let stem = clean(&row.stem);
    let prefix = format!("{artist} - {album} - ");
    let title = numbered(stem.strip_prefix(&prefix)?, n)?;
    if super::SEPARATORS.iter().any(|sep| title.contains(sep))
        || !title.chars().any(char::is_alphabetic)
    {
        return None;
    }
    Some(title.to_owned())
}
