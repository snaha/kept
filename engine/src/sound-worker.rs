//! Own the optional background process independently of playback and HTTP requests.
use crate::{Engine, catalog::Catalog, store::Result};
use std::{
    io::Write,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex, Weak},
    time::{Duration, Instant},
};
const POLL: Duration = Duration::from_millis(200);
const SETTLE: Duration = Duration::from_secs(2);
const MAX_RETRIES: u32 = 3;
const RETRY: Duration = Duration::from_secs(60);
pub struct Worker {
    settings: Option<PathBuf>,
    pub state: Mutex<&'static str>,
}
impl Worker {
    pub fn new() -> Self {
        Self {
            settings: std::env::var_os("KEPT_SOUND_SETTINGS").map(PathBuf::from),
            state: Mutex::new("waiting"),
        }
    }
    fn paused(&self) -> bool {
        self.settings
            .as_ref()
            .and_then(|path| std::fs::read(path).ok())
            .and_then(|s| serde_json::from_slice::<serde_json::Value>(&s).ok())
            .is_some_and(|v| v["paused"] == true)
    }
}
struct Task(Child);
impl Drop for Task {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
fn start(encoder: &Path, index: &Path, catalog: &Catalog) -> Result<Task> {
    let mut files: Vec<_> = catalog.files.values().collect();
    files.sort_unstable();
    files.dedup();
    let mut data = serde_json::to_vec(&files)?;
    data.push(b'\n');
    let mut task = Task(
        Command::new("/usr/bin/nice")
            .args(["-n", "15"])
            .arg(encoder)
            .arg("--index")
            .env("KEPT_SOUND_AUTO", index)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()?,
    );
    task.0
        .stdin
        .as_mut()
        .ok_or("Worker closed")?
        .write_all(&data)?;
    Ok(task)
}
pub(super) fn watch(engine: &Arc<Engine>) {
    let Some(service) = engine.sound.clone() else {
        return;
    };
    if service.worker.is_none() {
        return;
    }
    let engine = Arc::downgrade(engine);
    std::thread::spawn(move || {
        let Some(worker) = service.worker.as_ref() else {
            return;
        };
        let Some(encoder) = service.encoder.as_ref() else {
            return;
        };
        let mut failures = 0;
        let mut current: Weak<Catalog> = Weak::new();
        let mut task: Option<Task> = None;
        let mut next = Some(Instant::now() + SETTLE);
        loop {
            std::thread::sleep(POLL);
            let Some(host) = engine.upgrade() else { break };
            let catalog = host.snapshot.lock().unwrap().catalog.clone();
            let set = |s| *worker.state.lock().unwrap() = s;
            if !current.ptr_eq(&Arc::downgrade(&catalog)) {
                task = None;
                failures = 0;
                current = Arc::downgrade(&catalog);
                next = Some(Instant::now() + SETTLE);
                set("waiting");
            }
            if failures > MAX_RETRIES {
                set("failed");
                continue;
            }
            if next.is_none() && task.is_none() {
                continue;
            }
            let playing = host.player.as_ref().is_some_and(|p| p.playing());
            if playing || worker.paused() {
                task = None;
                next = Some(Instant::now() + SETTLE);
                set(if playing { "playback" } else { "paused" });
                continue;
            }
            if let Some(active) = task.as_mut() {
                match active.0.try_wait() {
                    Ok(None) => continue,
                    Ok(Some(status)) if status.success() => {
                        set("ready");
                        next = None;
                    }
                    _ => {
                        failures += 1;
                        set("retry");
                        next = Some(Instant::now() + RETRY * failures);
                    }
                }
                task = None;
            } else if next.is_some_and(|at| Instant::now() >= at) {
                match start(encoder, &service.path, &catalog) {
                    Ok(child) => {
                        task = Some(child);
                        set("indexing");
                        next = None;
                    }
                    Err(_) => {
                        failures += 1;
                        set("retry");
                        next = Some(Instant::now() + RETRY * failures);
                    }
                }
            }
        }
    });
}
