use lofty::{
    config::ParseOptions,
    file::{AudioFile, TaggedFileExt},
    probe::Probe,
    tag::Accessor,
};
use rodio::{Decoder, Source};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    time::SystemTime,
};

#[derive(Default)]
pub struct Catalog {
    pub albums: Vec<Value>,
    pub playlists: Vec<Value>,
    pub songs: Vec<Value>,
    pub files: HashMap<String, PathBuf>,
    #[cfg(any(target_os = "macos", feature = "desktop"))]
    pub versions: HashMap<String, String>,
    #[cfg(any(target_os = "macos", feature = "desktop"))]
    pub title_evidence: HashMap<String, Value>,
    pub covers: HashMap<String, PathBuf>,
    pub modified: HashMap<String, SystemTime>,
    pub skipped: usize,
    pub unsupported: usize,
    pub reused: usize,
}

// Keep only a heading that already occurs at the end of the filename,
// apart from punctuation, spacing and accents. Never cache the lyric body.
fn matching_heading(tag: &lofty::tag::Tag, path: &Path) -> Option<String> {
    use unicode_normalization::UnicodeNormalization;
    const MAX_HEADING: usize = 256;
    let fold = |s: &str| {
        s.to_lowercase()
            .nfd()
            .filter(|c| c.is_alphanumeric())
            .collect::<String>()
    };
    let mut headings = tag
        .get_strings(&lofty::tag::ItemKey::Lyrics)
        .filter_map(|s| s.trim().lines().next())
        .map(str::trim);
    let first = headings.next()?;
    if first.len() > MAX_HEADING
        || headings.any(|line| line != first)
        || first.chars().any(char::is_control)
    {
        return None;
    }
    let stem = fold(path.file_stem()?.to_str()?);
    let short = first.split_once(" (").map(|(a, _)| a).unwrap_or(first);
    [first, short]
        .into_iter()
        .find(|line| {
            let key = fold(line);
            !key.is_empty() && stem.ends_with(&key)
        })
        .map(str::to_owned)
}

pub fn artist_id(name: &str) -> String {
    id("artist", name.as_bytes())
}

fn id(prefix: &str, key: &[u8]) -> String {
    format!("{prefix}-{:x}", md5::compute(key))
}

// A protected child (for example lost+found) must not hide readable albums.
// Missing paths and device errors still invalidate the whole refresh.
fn child<T>(result: std::io::Result<T>, skipped: &mut usize) -> std::io::Result<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
            *skipped += 1;
            Ok(None)
        }
        Err(error) => Err(error),
    }
}

#[cfg(unix)]
fn root_identity(path: &Path) -> std::io::Result<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let metadata = path.metadata()?;
    Ok((metadata.dev(), metadata.ino()))
}

#[cfg(unix)]
fn verify_root(path: &Path, original: (u64, u64)) -> crate::store::Result<()> {
    if root_identity(path)? != original {
        return Err("Music root changed during scan".into());
    }
    Ok(())
}

impl Catalog {
    // Build on demand so the standalone player pays no resident cost for this index.
    pub fn artists(&self) -> Vec<Value> {
        let mut index = std::collections::BTreeMap::new();
        for album in &self.albums {
            let Some(name) = album["artist"].as_str().filter(|n| !n.trim().is_empty()) else {
                continue;
            };
            let count = index.entry(name).or_insert(0usize);
            *count += 1;
        }
        index
            .into_iter()
            .map(|(name, count)| json!({"id":artist_id(name),"name":name,"albumCount":count}))
            .collect()
    }

    pub fn scan(roots: &[PathBuf], database: &Path) -> crate::store::Result<Self> {
        Self::scan_with(roots, database, || {})
    }

    fn scan_with(
        roots: &[PathBuf],
        database: &Path,
        after_walk: impl FnOnce(),
    ) -> crate::store::Result<Self> {
        #[cfg(unix)]
        let originals = roots
            .iter()
            .map(|root| root_identity(root))
            .collect::<std::io::Result<Vec<_>>>()?;
        let mut cache = crate::store::Cache::begin(database)?;
        let mut updates = Vec::new();
        let mut catalog = Self::default();
        let mut groups = HashMap::new();
        let mut pending = roots.to_vec();
        while let Some(dir) = pending.pop() {
            let mut audio = Vec::new();
            let mut covers = Vec::new();
            let entries = if roots.contains(&dir) {
                fs::read_dir(&dir)?
            } else if let Some(entries) = child(fs::read_dir(&dir), &mut catalog.skipped)? {
                entries
            } else {
                continue;
            };
            for entry in entries {
                let Some(entry) = child(entry, &mut catalog.skipped)? else {
                    continue;
                };
                let Some(kind) = child(entry.file_type(), &mut catalog.skipped)? else {
                    continue;
                };
                let path = entry.path();
                // The desktop inventory is UTF-8 JSON. Keep the rest of a
                // drive usable if one legacy filename cannot be represented.
                #[cfg(any(target_os = "macos", feature = "desktop"))]
                if path.to_str().is_none() {
                    catalog.skipped += 1;
                    if kind.is_file() {
                        catalog.unsupported += 1;
                    }
                    continue;
                }
                if kind.is_dir() {
                    if !roots.contains(&path) {
                        pending.push(path);
                    }
                    continue;
                }
                if !kind.is_file() {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
                if matches!(
                    name.as_str(),
                    "cover.jpg"
                        | "cover.jpeg"
                        | "folder.jpg"
                        | "front.jpg"
                        | "cover.png"
                        | "folder.png"
                ) {
                    covers.push(path)
                } else {
                    let extension = path
                        .extension()
                        .and_then(|x| x.to_str())
                        .unwrap_or_default()
                        .to_ascii_lowercase();
                    match extension.as_str() {
                        "mp3" | "flac" | "m4a" | "m4b" | "aac" | "ogg" | "oga" | "wav" | "aif"
                        | "aiff" => audio.push(path),
                        "opus" if cfg!(feature = "opus") => audio.push(path),
                        "opus" | "wma" | "ape" | "dsf" | "dff" | "wv" | "mpc" => {
                            catalog.skipped += 1;
                            catalog.unsupported += 1
                        }
                        _ => {}
                    }
                }
            }
            covers.sort();
            audio.sort();
            for path in audio {
                #[cfg(target_arch = "arm")]
                std::thread::yield_now();
                // Include the folder namespace when two libraries contain the same relative path.
                let relative = match roots {
                    [root] => path.strip_prefix(root).expect("walked child"),
                    _ => path.as_path(),
                };
                let track_id = id("track", relative.as_os_str().as_encoded_bytes());
                let Some(metadata) = child(path.metadata(), &mut catalog.skipped)? else {
                    continue;
                };
                let Some(modified) = child(metadata.modified(), &mut catalog.skipped)? else {
                    continue;
                };
                #[cfg(any(target_os = "macos", feature = "desktop"))]
                let stamp = crate::desktop::version(&metadata);
                #[cfg(not(any(target_os = "macos", feature = "desktop")))]
                let stamp = format!("{}:{modified:?}", metadata.len());
                #[cfg(any(target_os = "macos", feature = "desktop"))]
                catalog.versions.insert(track_id.clone(), stamp.clone());
                let (record, mut song) = if let Some(row) =
                    cache.lookup(&track_id, &stamp)?.filter(|(_, song)| {
                        song.get("_titleEvidence")
                            .is_some_and(|e| e.is_null() || e.get("artistMissing").is_some())
                    }) {
                    catalog.reused += 1;
                    row
                } else {
                    let file = Probe::open(&path)
                        .and_then(|probe| Ok(probe.guess_file_type()?))
                        .map(|p| p.options(ParseOptions::new().read_cover_art(false)))
                        .and_then(|p| p.read())
                        .ok();
                    // Some containers play correctly even when Lofty cannot read tags.
                    let duration = file
                        .as_ref()
                        .map(|f| f.properties().duration())
                        .or_else(|| decoder_duration(&path));
                    let Some(duration) = duration else {
                        // This file failed decoding, but the directory listing is still valid.
                        catalog.skipped += 1;
                        catalog.unsupported += 1;
                        continue;
                    };
                    let tag = file
                        .as_ref()
                        .and_then(|f| f.primary_tag().or_else(|| f.first_tag()));
                    let embedded_title =
                        tag.and_then(|t| t.title()).filter(|v| !v.trim().is_empty());
                    let embedded_album =
                        tag.and_then(|t| t.album()).filter(|v| !v.trim().is_empty());
                    let evidence = file.as_ref().map(|file| json!({
                        "titleFallback": embedded_title.is_none() && !file.tags().iter().any(|t| t.title().is_some_and(|v| !v.trim().is_empty())),
                        "artistMissing": !file.tags().iter().any(|t| t.artist().is_some_and(|v| !v.trim().is_empty())),
                        "albumFallback": embedded_album.is_none() && !file.tags().iter().any(|t| t.album().is_some_and(|v| !v.trim().is_empty())),
                        "heading": tag.and_then(|t| matching_heading(t, &path))
                    }));
                    let title = embedded_title
                        .unwrap_or_else(|| path.file_stem().unwrap_or_default().to_string_lossy());
                    let artist = tag.and_then(|t| t.artist()).unwrap_or_default();
                    let album = embedded_album.unwrap_or_else(|| {
                        path.parent()
                            .and_then(Path::file_name)
                            .unwrap_or_default()
                            .to_string_lossy()
                    });
                    let owner = tag
                        .and_then(|t| t.get_string(&lofty::tag::ItemKey::AlbumArtist))
                        .unwrap_or(&artist);
                    let album_id = id(
                        "album",
                        relative.parent().unwrap().as_os_str().as_encoded_bytes(),
                    );
                    let album_id = id("record", format!("{album_id}:{album}").as_bytes());
                    let mut record = json!({
                        "id": album_id,
                        "name": album,
                        "artist": owner,
                        "songCount": 0
                    });
                    if let Some(year) = tag.and_then(|t| t.year()) {
                        record["year"] = json!(year);
                    }
                    if let Some(genre) = tag.and_then(|t| t.genre()) {
                        record["genre"] = json!(genre);
                    }
                    let song = json!({
                        "_titleEvidence": evidence,
                        "id": track_id,
                        "albumId": album_id,
                        "title": title,
                        "artist": artist,
                        "album": album,
                        "track": tag.and_then(|t| t.track()).unwrap_or_default(),
                        "discNumber": tag.and_then(|t| t.disk()).unwrap_or(1),
                        "duration": duration.as_secs_f64().round() as u64
                    });
                    updates.push((track_id.clone(), stamp, record.clone(), song.clone()));
                    (record, song)
                };
                let album_id = song["albumId"]
                    .as_str()
                    .ok_or("Invalid cached album")?
                    .to_owned();
                let index = *groups.entry(album_id.clone()).or_insert_with(|| {
                    let mut record = record;
                    if let Some(cover) = covers.first() {
                        catalog.covers.insert(album_id.clone(), cover.clone());
                        record["coverArt"] = json!(album_id);
                    }
                    catalog.albums.push(record);
                    catalog.albums.len() - 1
                });
                catalog
                    .modified
                    .entry(album_id.clone())
                    .and_modify(|time| *time = modified.max(*time))
                    .or_insert(modified);
                let record = &mut catalog.albums[index];
                record["songCount"] = json!(record["songCount"].as_u64().unwrap() + 1);
                if let Some(cover) = record.get("coverArt") {
                    song["coverArt"] = cover.clone()
                }
                // Private inventory hints are never exposed by the playback API.
                let evidence = song
                    .as_object_mut()
                    .and_then(|obj| obj.remove("_titleEvidence"));
                #[cfg(any(target_os = "macos", feature = "desktop"))]
                if let Some(value) = evidence {
                    catalog.title_evidence.insert(track_id.clone(), value);
                }
                #[cfg(not(any(target_os = "macos", feature = "desktop")))]
                drop(evidence);
                catalog.songs.push(song);
                catalog.files.insert(track_id, path);
            }
        }
        catalog.albums.sort_by_cached_key(|a| {
            (
                a["artist"].as_str().unwrap().to_lowercase(),
                a["name"].as_str().unwrap().to_lowercase(),
                a["id"].to_string(),
            )
        });
        catalog.songs.sort_by_cached_key(|s| {
            (
                s["albumId"].to_string(),
                s["discNumber"].as_u64(),
                s["track"].as_u64(),
                s["title"].to_string(),
                s["id"].to_string(),
            )
        });
        after_walk();
        // Unmounting a USB drive can expose an empty directory at the same path.
        // Check before deleting unseen cache entries or publishing the catalog.
        #[cfg(unix)]
        for (root, original) in roots.iter().zip(originals) {
            verify_root(root, original)?;
        }
        cache.save(updates)?;
        Ok(catalog)
    }
}

fn decoder_duration(path: &Path) -> Option<std::time::Duration> {
    if !["m4a", "m4b", "aac", "oga"].iter().any(|ext| {
        path.extension()
            .is_some_and(|value| value.eq_ignore_ascii_case(ext))
    }) {
        return None;
    }
    let mut decoder = Decoder::try_from(fs::File::open(path).ok()?).ok()?;
    let duration = decoder.total_duration()?;
    decoder.next()?;
    Some(duration)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::io::ErrorKind;

    #[test]
    fn lyric_heading_requires_a_matching_filename() {
        use lofty::tag::{ItemKey, Tag, TagType};
        let mut tag = Tag::new(TagType::Id3v2);
        tag.insert_text(ItemKey::Lyrics, "Écho!\nOther".into());
        let heading = matching_heading(&tag, Path::new("01 - Echo.mp3"));
        assert_eq!(heading.as_deref(), Some("Écho!"));
        assert!(matching_heading(&tag, Path::new("Other.mp3")).is_none());
    }

    #[test]
    fn missing_children_invalidate_a_scan() {
        let mut skipped = 0;
        let missing = Err::<(), _>(ErrorKind::NotFound.into());
        assert_eq!(
            child(missing, &mut skipped).unwrap_err().kind(),
            ErrorKind::NotFound
        );
        assert_eq!(skipped, 0);
    }

    #[test]
    fn equal_names_in_different_folders_keep_distinct_tracks_and_albums() {
        let base = std::env::temp_dir().join(format!("kept-folders-{}", std::process::id()));
        fs::create_dir(&base).unwrap();
        let roots = [base.join("one"), base.join("two")];
        let database = base.join("test.sqlite");
        rusqlite::Connection::open(&database)
            .unwrap()
            .execute_batch(
                "CREATE TABLE tags(id TEXT PRIMARY KEY,stamp TEXT,album TEXT,song TEXT);",
            )
            .unwrap();
        // One second of synthetic, silent, mono PCM at 8 kHz.
        let mut wav = b"RIFF\xa4\x3e\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data\x80\x3e\0\0".to_vec();
        wav.resize(wav.len() + 16000, 0);
        for root in &roots {
            fs::create_dir_all(root.join("album")).unwrap();
            fs::write(root.join("album/tone.wav"), &wav).unwrap();
        }
        let first = Catalog::scan(&roots, &database).unwrap();
        assert_eq!(first.albums.len(), 2);
        assert_eq!(first.files.len(), 2);
        let again = Catalog::scan(&roots, &database).unwrap();
        assert_eq!(again.reused, 2);
        assert_eq!(first.files, again.files);
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn root_replaced_before_commit_preserves_cached_tags() {
        let base = std::env::temp_dir().join(format!("kept-root-{}", std::process::id()));
        fs::create_dir(&base).unwrap();
        let music = base.join("music");
        let retired = base.join("retired");
        fs::create_dir(&music).unwrap();
        let database = base.join("test.sqlite");
        let db = rusqlite::Connection::open(&database).unwrap();
        db.execute_batch(
            "CREATE TABLE tags(id TEXT PRIMARY KEY,stamp TEXT,album TEXT,song TEXT);
                          INSERT INTO tags VALUES ('tone','1','{}','{}');",
        )
        .unwrap();
        let count = || {
            db.query_row("SELECT COUNT(*) FROM tags", [], |row| {
                row.get::<_, usize>(0)
            })
            .unwrap()
        };

        let result = Catalog::scan_with(std::slice::from_ref(&music), &database, || {
            fs::rename(&music, &retired).unwrap();
            fs::create_dir(&music).unwrap();
        });
        assert!(result.is_err());
        assert_eq!(count(), 1);
        // A successful scan of the same empty directory really would prune it.
        Catalog::scan(std::slice::from_ref(&music), &database).unwrap();
        assert_eq!(count(), 0);
        drop(db);
        fs::remove_file(database).unwrap();
        for path in [music, retired, base] {
            fs::remove_dir(path).unwrap();
        }
    }
}
