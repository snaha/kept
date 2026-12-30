//! Own the optional background process independently of playback and HTTP requests.
use crate::{Engine, catalog::Catalog, store::Result};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex, Weak},
    time::{Duration, Instant},
};
const POLL: Duration = Duration::from_millis(200);
const SETTLE: Duration = Duration::from_secs(2);
const MAX_RETRIES: u32 = 3;
const RETRY: Duration = Duration::from_secs(60);
#[derive(Default)]
struct Status {
    catalog: Weak<Catalog>,
    state: &'static str,
    starter: bool,
    progress: serde_json::Value,
}
pub struct Worker {
    settings: Option<PathBuf>,
    status: Mutex<Status>,
}
impl Worker {
    pub fn new() -> Self {
        Self {
            settings: std::env::var_os("KEPT_SOUND_SETTINGS").map(PathBuf::from),
            status: Mutex::default(),
        }
    }
    pub fn status(&self, catalog: &Arc<Catalog>) -> (&'static str, serde_json::Value, bool) {
        let status = self.status.lock().unwrap();
        if !status.catalog.ptr_eq(&Arc::downgrade(catalog)) {
            return ("waiting", serde_json::Value::default(), false);
        }
        (status.state, status.progress.clone(), status.starter)
    }
    fn paused(&self) -> bool {
        self.settings
            .as_ref()
            .and_then(|path| std::fs::read(path).ok())
            .and_then(|s| serde_json::from_slice::<serde_json::Value>(&s).ok())
            .is_some_and(|v| v["paused"] == true)
    }
}
struct Task {
    child: Child,
    progress: Arc<Mutex<serde_json::Value>>,
    reader: Option<std::thread::JoinHandle<()>>,
}
impl Drop for Task {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
    }
}
fn start(encoder: &Path, index: &Path, catalog: &Catalog) -> Result<Task> {
    let mut files: Vec<_> = catalog.files.values().collect();
    files.sort_unstable();
    files.dedup();
    let durations: HashMap<_, _> = catalog
        .songs
        .iter()
        .filter_map(|song| {
            let path = catalog.files.get(song["id"].as_str()?)?;
            Some((path, song["duration"].as_f64()?))
        })
        .collect();
    let input: Vec<_> = files
        .into_iter()
        .map(|file| (file, durations.get(file).copied().unwrap_or_default()))
        .collect();
    let mut data = serde_json::to_vec(&input)?;
    data.push(b'\n');
    let mut task = Task {
        child: Command::new("/usr/bin/nice")
            .args(["-n", "15"])
            .arg(encoder)
            .args(["--index", "--progress"])
            .env("KEPT_SOUND_AUTO", index)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?,
        reader: None,
        progress: Arc::default(),
    };
    let stdout = task.child.stdout.take().ok_or("Missing progress pipe")?;
    let progress = task.progress.clone();
    // Each process writes only to its own sample. Killing it also closes the pipe.
    task.reader = Some(std::thread::Builder::new().spawn(move || {
        for line in BufReader::new(stdout)
            .lines()
            .map_while(std::result::Result::ok)
        {
            if let Ok(sample) = serde_json::from_str(&line) {
                *progress.lock().unwrap() = sample;
            }
        }
    })?);
    task.child
        .stdin
        .as_mut()
        .ok_or("Worker closed")?
        .write_all(&data)?;
    Ok(task)
}
pub(super) fn watch(engine: &Arc<Engine>) {
    let Some(service) = engine.sound.lock().unwrap().clone() else {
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
            let set = |state| {
                let mut status = worker.status.lock().unwrap();
                let owner = Arc::downgrade(&catalog);
                if !status.catalog.ptr_eq(&owner)
                    || matches!(state, "indexing" | "ready" | "failed" | "retry")
                {
                    status.progress = serde_json::Value::default();
                }
                status.catalog = owner;
                status.state = state;
            };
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
                let progress = active.progress.lock().unwrap().clone();
                if progress.is_object() {
                    worker.status.lock().unwrap().progress = progress;
                }
                match active.child.try_wait() {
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
                // Only gate a cold start. A small collection that has already
                // published results stays searchable through additions and resume.
                let starter =
                    !service.path.is_file() || service.count(&catalog).unwrap_or_default() == 0;
                if host.player.as_ref().is_some_and(|p| p.playing())
                    || worker.paused()
                    || !Arc::ptr_eq(&host.snapshot.lock().unwrap().catalog, &catalog)
                {
                    continue;
                }
                worker.status.lock().unwrap().starter = starter;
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
