use crate::Result;
use curl::easy::{Easy, List};
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};
use url::Url;

const BODY_LIMIT: usize = 16 * 1024 * 1024;
const CALLBACK: &str = "127.0.0.1:8888";
const LOGIN: Duration = Duration::from_secs(150);

fn allowed(url: &Url, op: &str) -> bool {
    if url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return false;
    }
    match (op, url.host_str()) {
        ("open", Some("open.spotify.com")) => true,
        ("authorize", Some("accounts.spotify.com")) => url.path() == "/authorize",
        ("fetch", Some("accounts.spotify.com")) => url.path() == "/api/token",
        ("fetch", Some("api.spotify.com")) => url.path().starts_with("/v1/"),
        _ => false,
    }
}

fn open(url: &Url) -> Result<()> {
    let program = if cfg!(target_os = "macos") {
        "/usr/bin/open"
    } else {
        "/usr/bin/xdg-open"
    };
    let status = Command::new(program)
        .arg(url.as_str())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .status()?;
    if !status.success() {
        return Err("Failed to open Spotify".into());
    }
    Ok(())
}

fn callback(line: &str, state: &str) -> Option<Result<Value>> {
    let mut parts = line.split_whitespace();
    if parts.next()? != "GET" {
        return None;
    }
    let path = parts.next()?;
    if !path.starts_with("/callback?") {
        return None;
    }
    let url = Url::parse(&format!("http://{CALLBACK}{path}")).ok()?;
    let param = |key: &str| {
        url.query_pairs()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.into_owned())
    };
    if param("state").as_deref() != Some(state) {
        return None;
    }
    Some(match (param("code"), param("error")) {
        (Some(code), None) if !code.is_empty() => Ok(json!(code)),
        _ => Err("Cancelled".into()),
    })
}

fn authorize(url: &Url, state: &str, cancel: &AtomicBool) -> Result<Value> {
    let listener = TcpListener::bind(CALLBACK)?;
    listener.set_nonblocking(true)?;
    // A caller running without focus can hand the user a one-time local
    // link instead of activating the default browser. Never log the OAuth URL.
    let manual = std::env::var("KEPT_SPOTIFY_LOGIN_PATH").ok();
    if let Some(path) = &manual {
        if path.len() != 32 || !path.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("Invalid sign-in link".into());
        }
    } else {
        open(url)?;
    }
    let start = Instant::now();
    while start.elapsed() < LOGIN && !cancel.load(Ordering::Relaxed) {
        match listener.accept() {
            Ok((mut stream, _)) => {
                stream.set_read_timeout(Some(Duration::from_secs(1)))?;
                let mut line = String::new();
                if BufReader::new((&stream).take(8192))
                    .read_line(&mut line)
                    .is_err()
                {
                    continue;
                }
                if manual
                    .as_ref()
                    .is_some_and(|path| line.starts_with(&format!("GET /signin/{path} ")))
                {
                    let _ = write!(
                        stream,
                        "HTTP/1.1 302 Found\r\nLocation: {url}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    );
                    continue;
                }
                let result = callback(&line, state);
                let message = if result.is_some() {
                    "200 OK"
                } else {
                    "400 Bad Request"
                };
                let _ = write!(
                    stream,
                    "HTTP/1.1 {message}\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\nReturn to Kept."
                );
                if let Some(reply) = result {
                    return reply;
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(40))
            }
            Err(error) => return Err(error.into()),
        }
    }
    Err("Sign-in cancelled".into())
}

pub fn run(req: &Value, cancel: &AtomicBool) -> Result<Value> {
    let url = Url::parse(req["url"].as_str().ok_or("Missing URL")?)?;
    let op = req["op"].as_str().ok_or("Missing operation")?;
    if !allowed(&url, op) || cancel.load(Ordering::Relaxed) {
        return Err("Invalid operation".into());
    }
    if op == "authorize" {
        return authorize(&url, req["state"].as_str().ok_or("Missing state")?, cancel);
    }
    if op == "open" {
        open(&url)?;
        return Ok(json!(true));
    }
    let mut easy = Easy::new();
    easy.url(url.as_str())?;
    easy.follow_location(false)?;
    easy.timeout(Duration::from_millis(
        req["timeout"].as_u64().unwrap_or(15000).clamp(1, 15000),
    ))?;
    easy.progress(true)?;
    easy.accept_encoding("")?;
    let mut headers = List::new();
    for (name, value) in req["headers"].as_object().ok_or("Missing headers")? {
        let text = value.as_str().ok_or("Invalid header")?;
        if !matches!(
            name.as_str(),
            "Authorization" | "Content-Type" | "If-None-Match"
        ) || text.contains(['\n', '\r'])
        {
            return Err("Invalid header".into());
        }
        headers.append(&format!("{name}: {text}"))?;
    }
    easy.http_headers(headers)?;
    if let Some(body) = req["body"].as_str() {
        easy.post_fields_copy(body.as_bytes())?;
    }
    match req["method"].as_str() {
        Some("GET") => easy.get(true)?,
        Some("PUT") => easy.custom_request("PUT")?,
        Some("POST") => easy.post(true)?,
        _ => return Err("Invalid method".into()),
    }
    let mut data = Vec::new();
    let mut response = json!({});
    {
        let mut transfer = easy.transfer();
        transfer.progress_function(|_, _, _, _| !cancel.load(Ordering::Relaxed))?;
        transfer.write_function(|chunk| {
            if data.len() + chunk.len() > BODY_LIMIT {
                return Ok(0);
            }
            data.extend_from_slice(chunk);
            Ok(chunk.len())
        })?;
        transfer.header_function(|line| {
            if let Ok(line) = std::str::from_utf8(line)
                && let Some((name, value)) = line.split_once(':')
            {
                let name = name.to_ascii_lowercase();
                if matches!(name.as_str(), "etag" | "retry-after") {
                    response[name] = json!(value.trim())
                }
            }
            true
        })?;
        transfer.perform()?;
    }
    let status = easy.response_code()?;
    Ok(
        json!({"status":status,"ok":(200..300).contains(&status),"headers":response,"body":String::from_utf8(data)?}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restrict_origins() {
        assert!(allowed(
            &Url::parse("https://api.spotify.com/v1/me").unwrap(),
            "fetch"
        ));
        for url in [
            "https://api.spotify.com.invalid/v1/me",
            "https://api.spotify.com@invalid.com/v1/me",
            "http://api.spotify.com/v1/me",
            "https://accounts.spotify.com/authorize",
        ] {
            assert!(!allowed(&Url::parse(url).unwrap(), "fetch"));
        }
    }
    #[test]
    fn unrelated_callbacks_cannot_complete_login() {
        assert!(callback("GET /callback?code=x&state=y HTTP/1.1", "z").is_none());
        assert!(
            callback("GET /callback?state=z&error=denied HTTP/1.1", "z")
                .unwrap()
                .is_err()
        );
        assert_eq!(
            callback("GET /callback?code=x&state=z HTTP/1.1", "z")
                .unwrap()
                .unwrap(),
            "x"
        );
    }
}
