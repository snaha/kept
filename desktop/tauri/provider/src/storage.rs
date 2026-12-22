use crate::Result;
use aes_gcm::{Aes256Gcm, KeyInit, Nonce, Tag, aead::AeadInPlace};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::{Component, Path, PathBuf},
};

const NONCE: usize = 12;
const TAG: usize = 16;
const KEY: usize = 32;

fn random(size: usize) -> Result<Vec<u8>> {
    let mut bytes = vec![0; size];
    getrandom::fill(&mut bytes).map_err(|_| "Randomness unavailable")?;
    Ok(bytes)
}

fn vault(create: bool) -> Result<Aes256Gcm> {
    let entry = keyring::Entry::new("dev.musicapp.kept.tauri", "spotify")?;
    let key = match entry.get_secret() {
        Ok(bytes) => bytes,
        Err(keyring::Error::NoEntry) if create => {
            let bytes = random(KEY)?;
            entry.set_secret(&bytes)?;
            bytes
        }
        Err(e) => return Err(e.into()),
    };
    Aes256Gcm::new_from_slice(&key).map_err(|_| "Invalid vault key".into())
}

// Preserve the existing nonce | authentication tag | ciphertext layout.
fn encrypt(cipher: &Aes256Gcm, text: &str) -> Result<Vec<u8>> {
    let mut bytes = random(NONCE)?;
    let mut payload = text.as_bytes().to_vec();
    let tag = cipher
        .encrypt_in_place_detached(Nonce::from_slice(&bytes), b"", &mut payload)
        .map_err(|_| "Encryption failed")?;
    bytes.extend(tag);
    bytes.extend(payload);
    Ok(bytes)
}
fn decrypt(cipher: &Aes256Gcm, bytes: &[u8]) -> Result<String> {
    if bytes.len() < NONCE + TAG {
        return Err("Invalid encrypted data".into());
    }
    let mut payload = bytes[NONCE + TAG..].to_vec();
    cipher
        .decrypt_in_place_detached(
            Nonce::from_slice(&bytes[..NONCE]),
            b"",
            &mut payload,
            Tag::from_slice(&bytes[NONCE..NONCE + TAG]),
        )
        .map_err(|_| "Invalid encrypted data")?;
    Ok(String::from_utf8(payload)?)
}

fn resolve(root: &Path, path: &str) -> Result<PathBuf> {
    let relative = Path::new(path).strip_prefix("spotify")?;
    let mut dest = root.to_owned();
    for component in relative.components() {
        let Component::Normal(name) = component else {
            return Err("Invalid path".into());
        };
        dest.push(name);
        if dest.is_symlink() {
            return Err("Invalid path".into());
        }
    }
    Ok(dest)
}

pub fn call(root: &Path, req: Value) -> Result<Value> {
    let text = |key: &str| req[key].as_str().ok_or("Expected string");
    let path = || resolve(root, text("path")?);
    match text("op")? {
        "client" => {
            return Ok(json!(
                std::env::var("SPOTIFY_CLIENT_ID").unwrap_or_default()
            ));
        }
        "hash" if text("algorithm")? == "sha256" => {
            return Ok(json!(
                URL_SAFE_NO_PAD.encode(Sha256::digest(text("value")?))
            ));
        }
        "random" => {
            return Ok(json!(
                URL_SAFE_NO_PAD.encode(random(
                    req["size"]
                        .as_u64()
                        .filter(|n| *n <= 256)
                        .ok_or("Invalid size")? as usize
                )?)
            ));
        }
        "form" => {
            let mut form = url::form_urlencoded::Serializer::new(String::new());
            for (key, value) in req["values"].as_object().ok_or("Missing parameters")? {
                form.append_pair(key, value.as_str().ok_or("Invalid parameter")?);
            }
            return Ok(json!(form.finish()));
        }
        "encrypt" => {
            return Ok(json!(
                STANDARD.encode(encrypt(&vault(true)?, text("value")?)?)
            ));
        }
        "decrypt" => {
            return Ok(json!(decrypt(
                &vault(false)?,
                &STANDARD.decode(text("ciphertext")?)?
            )?));
        }
        "mkdir" => fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(path()?)?,
        "read" if req["encoding"] == "utf8" => return Ok(json!(fs::read_to_string(path()?)?)),
        "read" => return Ok(json!({"ciphertext":STANDARD.encode(fs::read(path()?)?)})),
        "write" => {
            let bytes = if let Some(value) = req["value"]["ciphertext"].as_str() {
                STANDARD.decode(value)?
            } else {
                text("value")?.as_bytes().to_vec()
            };
            fs::OpenOptions::new()
                .write(true)
                .truncate(true)
                .create(true)
                .mode(0o600)
                .open(path()?)?
                .write_all(&bytes)?;
        }
        "rename" => fs::rename(path()?, resolve(root, text("target")?)?)?,
        "remove" => {
            if let Err(error) = fs::remove_file(path()?)
                && error.kind() != std::io::ErrorKind::NotFound
            {
                return Err(error.into());
            }
        }
        _ => return Err("Unsupported adapter operation".into()),
    }
    Ok(json!(true))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn encrypted_grants_require_the_original_key_and_intact_tag() {
        let key = Aes256Gcm::new_from_slice(&[1; KEY]).unwrap();
        let other = Aes256Gcm::new_from_slice(&[2; KEY]).unwrap();
        let mut bytes = encrypt(&key, "fixture").unwrap();
        assert_eq!(decrypt(&key, &bytes).unwrap(), "fixture");
        assert!(decrypt(&other, &bytes).is_err());
        bytes[NONCE] ^= 1;
        assert!(decrypt(&key, &bytes).is_err());
        assert!(decrypt(&key, &[]).is_err());
    }
    #[test]
    fn limits_paths() {
        for name in ["/tmp/outside", "spotify/../outside", "elsewhere"] {
            assert!(resolve(Path::new("."), name).is_err());
        }
    }
}
