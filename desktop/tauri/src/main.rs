mod spotify;

use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    io::{BufRead, BufReader},
    net::SocketAddrV4,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::mpsc,
    thread,
    time::Duration,
};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder, webview::NewWindowResponse};

const STARTUP: Duration = Duration::from_secs(15);
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

struct Service(Child);

impl Drop for Service {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn resources() -> Result<PathBuf> {
    let executable = env::current_exe()?;
    let root = executable.parent().ok_or("Missing application directory")?;
    if cfg!(target_os = "macos") {
        Ok(root.join("../Resources"))
    } else {
        Ok(root.to_owned())
    }
}

fn address(line: &str) -> Option<SocketAddrV4> {
    let addr: SocketAddrV4 = line
        .trim()
        .strip_prefix("Kept listening on http://")?
        .parse()
        .ok()?;
    (addr.ip() == &std::net::Ipv4Addr::LOCALHOST && addr.port() != 0).then_some(addr)
}

fn start() -> Result<()> {
    let local = env::args_os().skip(1).any(|arg| arg == "--local");
    let mut args = env::args_os().skip(1).filter(|arg| arg != "--local");
    let supplied = args
        .next()
        .map(PathBuf::from)
        .filter(|path| path.is_absolute());
    let Some(folder) = supplied.or_else(|| {
        rfd::FileDialog::new()
            .set_title("Open Music Folder")
            .pick_folder()
    }) else {
        return Ok(());
    };
    let folder = folder.canonicalize()?;
    if !folder.is_dir() {
        return Err("Choose a music folder".into());
    }
    // WebKit storage survives a restart, but the engine's loopback port does not.
    let library = format!(
        "{:x}",
        Sha256::digest(folder.as_os_str().as_encoded_bytes())
    );
    let root = resources()?;
    let app = tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            spotify::watch_spotify,
            spotify::spotify
        ])
        .build(tauri::generate_context!())?;
    let data = app.path().app_data_dir()?;
    fs::create_dir_all(&data)?;
    let helper = root.join("spotify/kept-spotify");
    let mixed = helper.is_file() && !local;
    // A second helper must not replace a token while the first is refreshing it.
    let lease = fs::File::options()
        .write(true)
        .create(true)
        .truncate(false)
        .open(data.join("player.lock"))?;
    lease
        .try_lock()
        .map_err(|_| "Kept Tauri is already open. Close it before choosing another folder.")?;
    let provider = if mixed {
        Some(spotify::Provider::start(&helper, &data)?)
    } else {
        None
    };
    let password = uuid::Uuid::new_v4().to_string();
    let mut engine = Service(
        Command::new(root.join("kept-engine"))
            .env_clear()
            .envs(env::vars_os().filter(|(k, _)| {
                !k.to_string_lossy().starts_with("KEPT_") && !k.to_string_lossy().starts_with("ND_")
            }))
            .env("ND_DATAFOLDER", &data)
            .env("ND_PORT", "0")
            .env("ND_DEVAUTOCREATEADMINPASSWORD", &password)
            .env("KEPT_DESKTOP_FOLDERS", serde_json::to_string(&[folder])?)
            .env("KEPT_LITE_PIPE", "1")
            .env("KEPT_AUDIO", if mixed { "mixed" } else { "native" })
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?,
    );
    let output = engine.0.stdout.take().ok_or("Missing player output")?;
    let (tx, rx) = mpsc::channel();
    let handle = app.handle().clone();
    thread::spawn(move || {
        let mut lines = BufReader::new(output).lines();
        let _ = tx.send(lines.next().and_then(|line| address(&line.ok()?)));
        for _ in lines {}
        handle.exit(1);
    });
    let endpoint = rx
        .recv_timeout(STARTUP)?
        .ok_or("The native music player failed to start")?;
    let settings = json!({"url": format!("http://{endpoint}"), "password":password, "spotify":mixed, "library":library});
    app.manage(provider);
    let _window = WebviewWindowBuilder::new(&app, "main", WebviewUrl::App("index.html".into()))
        .title("Kept Tauri")
        .inner_size(1100., 740.)
        .initialization_script(format!("window.keptLite = {settings}"))
        .on_navigation(|url| {
            url.scheme() == "tauri" && url.host_str() == Some("localhost") && url.port().is_none()
        })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()?;
    #[cfg(all(target_os = "macos", feature = "high-refresh"))]
    _window.with_webview(|webview| {
        unsafe extern "C" {
            fn keptConfigureRefresh(view: *mut std::ffi::c_void);
        }
        // SAFETY: Tauri lends the live WKWebView on the main thread for this call.
        unsafe { keptConfigureRefresh(webview.inner().cast()) }
    })?;
    app.run(move |app, event| {
        if let tauri::RunEvent::Exit = event {
            let _ = engine.0.kill();
            let _ = engine.0.wait();
            if let Some(provider) = app.state::<Option<spotify::Provider>>().as_ref() {
                provider.stop();
            }
            let _ = lease.unlock();
        }
    });
    Ok(())
}

fn main() {
    if let Err(error) = start() {
        rfd::MessageDialog::new()
            .set_title("Could not start Kept")
            .set_description(error.to_string())
            .show();
    }
}

#[test]
fn accepts_only_local_engine_output() {
    assert!(address("Kept listening on http://127.0.0.1:8080").is_some());
    for line in [
        "http://127.0.0.1:8080",
        "Kept listening on http://127.0.0.1:0",
        "Kept listening on http://0.0.0.0:8080",
    ] {
        assert!(address(line).is_none());
    }
}
