use crate::Result;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use tauri::State;

const MAX_MODULE: u64 = 1024 * 1024;
const FOLDER: &str = "music-folder.json";
pub const ADAPTER: &str = "spotify-module.sha256";

pub struct Preferences(pub PathBuf);

fn replace(path: &Path, bytes: &[u8]) -> Result<()> {
    let temp = path.with_extension(uuid::Uuid::new_v4().to_string());
    let mut f = fs::File::create_new(&temp)?;
    let result = f
        .write_all(bytes)
        .and_then(|_| f.sync_all())
        .and_then(|_| fs::rename(&temp, path));
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    Ok(result?)
}

pub fn remember(data: &Path, folder: &Path) -> Result<()> {
    replace(&data.join(FOLDER), &serde_json::to_vec(folder)?)
}

pub fn saved(data: &Path) -> Option<PathBuf> {
    let folder: PathBuf = serde_json::from_slice(&fs::read(data.join(FOLDER)).ok()?).ok()?;
    (folder.is_absolute() && folder.is_dir()).then_some(folder)
}

#[tauri::command]
pub fn choose_library(data: State<'_, Preferences>) -> std::result::Result<bool, String> {
    let Some(folder) = crate::dialogs::choose(false) else {
        return Ok(false);
    };
    remember(&data.0, &folder).map_err(|e| e.to_string())?;
    Ok(true)
}

fn module(path: &Path) -> Result<(String, Vec<u8>)> {
    if path.file_name().and_then(|n| n.to_str()) != Some("adapter.mjs") || !path.is_file() {
        return Err("Choose adapter.mjs from an enabled Spotify plugin folder.".into());
    }
    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take(MAX_MODULE + 1)
        .read_to_end(&mut bytes)?;
    let hash = format!("{:x}", Sha256::digest(&bytes));
    let marker = path.with_file_name("enabled.sha256");
    if bytes.is_empty()
        || bytes.len() as u64 > MAX_MODULE
        || !marker.is_file()
        || marker.metadata()?.len() > 128
        || fs::read_to_string(marker)?.trim() != hash
    {
        return Err("The Spotify plugin is disabled, incomplete or has changed.".into());
    }
    Ok((hash, bytes))
}

// Publish the pointer last. An active session keeps its original digest even
// when a parked helper starts again after an update.
fn install(data: &Path, hash: &str, bytes: &[u8]) -> Result<()> {
    replace(&data.join(format!("{hash}.mjs")), bytes)?;
    replace(&data.join(ADAPTER), hash.as_bytes())
}

#[tauri::command]
pub fn import_spotify(data: State<'_, Preferences>) -> std::result::Result<bool, String> {
    let Some(path) = crate::dialogs::choose(true) else {
        return Ok(false);
    };
    let (hash, bytes) = module(&path).map_err(|e| e.to_string())?;
    let description = format!(
        "This code can access your Spotify sign-in and control playback. Only continue if you trust its source.\n\n{}\nSHA-256 {hash}",
        path.display()
    );
    if !crate::dialogs::message("Trust this Spotify plugin?", &description, true) {
        return Ok(false);
    }
    install(&data.0, &hash, &bytes).map_err(|e| e.to_string())?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn import_pins_verified_bytes_and_keeps_profile_separate() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let target = root.join("app");
        fs::create_dir_all(&target).unwrap();
        let adapter = root.join("adapter.mjs");
        fs::write(&adapter, b"example").unwrap();
        assert!(module(&adapter).is_err());
        let digest = format!("{:x}", Sha256::digest(b"example"));
        fs::write(root.join("enabled.sha256"), &digest).unwrap();
        let (hash, bytes) = module(&adapter).unwrap();
        fs::write(&adapter, b"changed").unwrap();
        assert!(module(&adapter).is_err());
        install(&target, &hash, &bytes).unwrap();
        assert_eq!(fs::read_to_string(target.join(ADAPTER)).unwrap(), digest);
        assert_eq!(
            fs::read(target.join(format!("{digest}.mjs"))).unwrap(),
            b"example"
        );
        assert_eq!(fs::read_dir(&target).unwrap().count(), 2);
        remember(&target, &root).unwrap();
        assert_eq!(saved(&target), Some(root.clone()));
        remember(&target, &root.join("missing")).unwrap();
        assert_eq!(saved(&target), None);
        fs::remove_dir_all(root).unwrap();
    }
}
