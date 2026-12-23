// The desktop parent owns the library. It sends a private, ordered snapshot on stdin.
// Paths and file versions never enter the Subsonic responses.
use crate::{catalog::Catalog, store::Result};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    fs::Metadata,
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    time::{Duration, UNIX_EPOCH},
};

#[derive(Deserialize)]
struct Snapshot {
    // Configured roots come only from the parent through the inherited pipe.
    roots: Option<Vec<PathBuf>>,
    albums: Vec<Value>,
    #[serde(default)]
    playlists: Vec<Value>,
    files: Vec<Location>,
    #[serde(default)]
    pictures: std::collections::HashMap<String, PathBuf>,
}

#[derive(Deserialize)]
struct Location {
    asset: String,
    path: PathBuf,
    version: String,
}

pub fn version(m: &Metadata) -> String {
    const NS: i128 = 1_000_000_000;
    format!(
        "{}:{}:{}:{}:{}",
        m.dev(),
        m.ino(),
        m.size(),
        i128::from(m.mtime()) * NS + i128::from(m.mtime_nsec()),
        i128::from(m.ctime()) * NS + i128::from(m.ctime_nsec())
    )
}

pub fn read(roots: &[PathBuf], input: impl std::io::Read) -> Result<Catalog> {
    let snapshot: Snapshot = serde_json::from_reader(input)?;
    let roots = snapshot.roots.as_deref().unwrap_or(roots);
    let mut catalog = Catalog {
        playlists: snapshot.playlists,
        ..Catalog::default()
    };
    for (id, path) in snapshot.pictures {
        if path.is_file() && path.canonicalize().as_ref().ok() == Some(&path) {
            catalog.covers.insert(id, path);
        }
    }
    for file in snapshot.files {
        if catalog.files.contains_key(&file.asset) {
            continue;
        }
        if !allowed(&file.path, roots)
            || !file
                .path
                .metadata()
                .is_ok_and(|m| m.is_file() && version(&m) == file.version)
        {
            catalog.skipped += 1;
            continue;
        }
        catalog.versions.insert(file.asset.clone(), file.version);
        catalog.files.insert(file.asset, file.path);
    }
    for mut album in snapshot.albums {
        let id = album["id"].as_str().ok_or("Missing album ID")?.to_owned();
        let added = Duration::from_millis(album["addedAt"].as_u64().unwrap_or_default());
        catalog
            .modified
            .insert(id, UNIX_EPOCH.checked_add(added).unwrap_or(UNIX_EPOCH));
        let tracks = album["tracks"].take();
        let mut count = 0;
        for track in tracks.as_array().ok_or("Missing tracks")? {
            let asset = track["assetId"].as_str().ok_or("Missing asset ID")?;
            if !catalog.files.contains_key(asset) {
                continue;
            }
            catalog.songs.push(json!({
                "id":asset,"albumId":album["id"],"album":album["name"],"title":track["title"],
                "artist":track.get("artist").unwrap_or(&album["artist"]),"track":track["track"],
                "discNumber":track["disc"],"duration":track["duration"],"coverArt":album["coverArt"],
                "year":album["year"],"genre":album["genre"],"occurrence":track["id"]
            }));
            count += 1;
        }
        album
            .as_object_mut()
            .ok_or("Invalid album")?
            .remove("tracks");
        album["songCount"] = json!(count);
        if count > 0 {
            catalog.albums.push(album)
        }
    }
    Ok(catalog)
}

fn allowed(path: &Path, roots: &[PathBuf]) -> bool {
    roots.iter().any(|root| path.starts_with(root))
        && path.canonicalize().as_deref().ok() == Some(path)
}

#[test]
fn private_snapshot_keeps_album_order_and_rejects_replaced_or_unapproved_files() {
    use std::fs;
    let base = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("kept-desktop-{}", std::process::id()));
    let root = base.join("selected");
    fs::create_dir_all(&root).unwrap();
    let mut files = Vec::new();
    for id in ["one", "two", "changed", "outside"] {
        let path = if id == "outside" {
            base.join(id)
        } else {
            root.join(id)
        };
        fs::write(&path, b"tone").unwrap();
        files.push(json!({"asset":id,"version":version(&path.metadata().unwrap()),"path":path}));
        if id == "changed" {
            fs::write(path, b"different tone").unwrap();
        }
    }
    let input = json!({"albums":[{"id":"album:1","name":"Edited","tracks":[{"assetId":"two","title":"Corrected"},{"assetId":"changed"},{"assetId":"one"},{"assetId":"outside"}]}],"files":files});
    let catalog = read(&[root], input.to_string().as_bytes()).unwrap();
    assert_eq!(catalog.skipped, 2);
    assert_eq!(catalog.songs.len(), 2);
    assert_eq!(catalog.songs[0]["id"], "two");
    assert_eq!(catalog.songs[0]["title"], "Corrected");
    assert_eq!(catalog.songs[1]["album"], "Edited");
    assert!(catalog.songs[0].get("path").is_none());
    fs::remove_dir_all(base).unwrap();
}

// A one-shot child of the desktop app. Inventory paths never enter the HTTP server.
pub fn inventory(roots: &[PathBuf], namespace: &Path) -> Result<()> {
    use lofty::{file::TaggedFileExt, probe::Probe};
    let scratch = PathBuf::from(std::env::var_os("KEPT_INVENTORY").ok_or("Inventory directory")?);
    let database = crate::store::database(namespace)?;
    let mut catalog = Catalog::scan(roots, &database)?;
    let mut pictures = std::collections::HashMap::new();
    for song in &mut catalog.songs {
        let path = &catalog.files[song["id"].as_str().ok_or("Track ID")?];
        if !allowed(path, roots) {
            return Err("File moved during scan".into());
        }
        let album = song["albumId"].as_str().ok_or("Album ID")?;
        if !pictures.contains_key(album) {
            if let Some(cover) = catalog.covers.get(album) {
                if !allowed(cover, roots) {
                    return Err("Artwork moved during scan".into());
                }
                pictures.insert(album.to_owned(), cover.clone());
            } else if let Ok(file) = Probe::open(path).and_then(|p| p.guess_file_type()?.read())
                && let Some(picture) = file.tags().iter().find_map(|tag| tag.pictures().first())
            {
                let target = scratch.join(pictures.len().to_string());
                std::fs::write(&target, picture.data())?;
                pictures.insert(album.to_owned(), target);
            }
        }
        if let Some(evidence) = catalog
            .title_evidence
            .remove(song["id"].as_str().ok_or("Track ID")?)
        {
            song["titleEvidence"] = evidence;
        }
        song["file"] = json!(path);
        song["version"] = json!(catalog.versions[song["id"].as_str().ok_or("Track ID")?]);
    }
    serde_json::to_writer(
        std::io::stdout().lock(),
        &json!({
            "songs":catalog.songs,"albums":catalog.albums,"pictures":pictures,"skipped":catalog.skipped,
            "unsupported":catalog.unsupported
        }),
    )?;
    Ok(())
}

// This pipe is inherited from the desktop parent. A network client can never set a file path.
// Parse and verify on a separate thread. A failed refresh retains the last complete catalog.
pub fn watch(engine: std::sync::Weak<crate::Engine>) -> Result<()> {
    use std::io::{BufRead, Write};
    std::thread::Builder::new()
        .name("kept-catalog".into())
        .spawn(move || {
            for line in std::io::stdin().lock().lines() {
                let (Ok(line), Some(engine)) = (line, engine.upgrade()) else {
                    break;
                };
                let response = if let Ok(catalog) = read(&engine.roots, line.as_bytes()) {
                    let mut state = engine.snapshot.lock().unwrap();
                    state.catalog = std::sync::Arc::new(catalog);
                    state.completed = Some(httpdate::fmt_http_date(std::time::SystemTime::now()));
                    engine.library.send_replace(state.catalog.clone());
                    "catalog ready"
                } else {
                    "catalog failed"
                };
                if writeln!(std::io::stdout().lock(), "{response}").is_err() {
                    break;
                }
            }
            // The desktop owns this server. Losing its only writer must
            // also release the audio device, queue and private listeners.
            std::process::exit(0);
        })?;
    Ok(())
}
