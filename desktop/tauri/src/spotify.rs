use crate::{Result, Service};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Arc, Mutex, mpsc},
    thread,
    time::{Duration, Instant},
};
use tauri::{State, ipc::Channel};
use tokio::sync::oneshot;

const MAX_PENDING: usize = 64;
const SHUTDOWN: Duration = Duration::from_secs(3);
const POLL: Duration = Duration::from_millis(25);
const TIMEOUT: Duration = Duration::from_secs(180);
const CLOSED: &str = "Spotify helper is unavailable. Restart Kept.";
type Reply = std::result::Result<Value, String>;

#[derive(Default)]
struct Session {
    changes: Option<Channel<Value>>,
    pending: HashMap<String, oneshot::Sender<Reply>>,
    closed: bool,
}

struct Helper {
    helper: Mutex<Option<Service>>,
    session: Arc<Mutex<Session>>,
    requests: mpsc::SyncSender<Option<Value>>,
}

impl Helper {
    pub fn stop(&self) {
        let Some(mut helper) = self.helper.lock().unwrap().take() else {
            return;
        };
        // EOF asks the adapter to pause its own Spotify session and flush usage.
        {
            let mut session = self.session.lock().unwrap();
            session.closed = true;
            session.changes = None;
        }
        let _ = self.requests.try_send(None);
        let deadline = Instant::now() + SHUTDOWN;
        while Instant::now() < deadline && matches!(helper.0.try_wait(), Ok(None)) {
            thread::sleep(POLL);
        }
    }

    pub fn start(executable: &Path, data: &Path, digest: Option<&str>) -> Result<Self> {
        let mut helper = Service(
            Command::new(executable)
                .arg(data.join("spotify"))
                .args(digest)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()?,
        );
        let mut input = helper.0.stdin.take().ok_or(CLOSED)?;
        let output = helper.0.stdout.take().ok_or(CLOSED)?;
        let (requests, queue) = mpsc::sync_channel(MAX_PENDING);
        thread::spawn(move || {
            while let Ok(Some(message)) = queue.recv() {
                if writeln!(input, "{message}").is_err() {
                    break;
                }
            }
        });
        let session = Arc::new(Mutex::new(Session::default()));
        let current = session.clone();
        thread::spawn(move || {
            for line in BufReader::new(output).lines().map_while(|line| line.ok()) {
                let Ok(mut message) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                if let Some(id) = message["id"].as_str() {
                    let sender = current.lock().unwrap().pending.remove(id);
                    if let Some(sender) = sender {
                        let reply = match message["error"].as_str() {
                            Some(error) => Err(error.to_owned()),
                            None => Ok(message["value"].take()),
                        };
                        let _ = sender.send(reply);
                    }
                } else if let Some(status) = message.get("status") {
                    let listener = current.lock().unwrap().changes.clone();
                    if let Some(listener) = listener {
                        let _ = listener.send(status.clone());
                    }
                }
            }
            let mut session = current.lock().unwrap();
            session.closed = true;
            session.pending.clear();
            let listener = session.changes.take();
            drop(session);
            if let Some(listener) = listener {
                let _ = listener.send(json!({"connected":false,"error":CLOSED,"account":"","clientId":"","deviceId":"","deviceName":""}));
            }
        });
        Ok(Self {
            helper: Mutex::new(Some(helper)),
            session,
            requests,
        })
    }
}

// The startup status probe needs the real adapter and vault. Once it reports
// signed out, retain just that reply until the first interactive operation.
pub struct Provider(Arc<Mutex<Slot>>);

struct Slot {
    executable: PathBuf,
    digest: Option<String>,
    data: PathBuf,
    helper: Option<Arc<Helper>>,
    changes: Option<Channel<Value>>,
    signed_out: Option<Value>,
    interactive: bool,
    closed: bool,
}

impl Provider {
    pub fn new(executable: &Path, data: &Path, digest: Option<String>) -> Self {
        Self(Arc::new(Mutex::new(Slot {
            digest,
            executable: executable.into(),
            data: data.into(),
            helper: None,
            changes: None,
            signed_out: None,
            interactive: false,
            closed: false,
        })))
    }

    pub fn stop(&self) {
        let mut slot = self.0.lock().unwrap();
        slot.closed = true;
        if let Some(helper) = slot.helper.take() {
            helper.stop();
        }
    }
}

enum Target {
    Cached(Value),
    Running(Arc<Helper>),
}

impl Slot {
    fn acquire(&mut self, probe: bool) -> std::result::Result<Target, String> {
        if self.closed {
            return Err(CLOSED.into());
        }
        if probe && let Some(status) = &self.signed_out {
            return Ok(Target::Cached(status.clone()));
        }
        self.retire_closed();
        if self.helper.is_none() {
            let helper = Helper::start(&self.executable, &self.data, self.digest.as_deref())
                .map_err(|e| e.to_string())?;
            helper.session.lock().unwrap().changes = self.changes.clone();
            self.helper = Some(Arc::new(helper));
            self.signed_out = None;
        }
        self.interactive |= !probe;
        Ok(Target::Running(self.helper.as_ref().unwrap().clone()))
    }

    fn retire_closed(&mut self) {
        if self
            .helper
            .as_ref()
            .is_some_and(|host| host.session.lock().unwrap().closed)
            && let Some(host) = self.helper.take()
        {
            host.stop();
            self.interactive = false;
        }
    }

    fn finish_probe(&mut self, host: Arc<Helper>, status: Value) {
        // Only the slot and the final probe can own the helper. Acquire and
        // shutdown share this lock so two helpers never access the same vault.
        if self.interactive
            || self.closed
            || !self
                .helper
                .as_ref()
                .is_some_and(|current| Arc::ptr_eq(current, &host))
            || Arc::strong_count(&host) != 2
        {
            return;
        }
        if status["connected"] == false && status["error"] == "" && status["account"] == "" {
            host.stop();
            self.helper = None;
            self.signed_out = Some(status);
        }
    }
}

#[tauri::command]
pub async fn watch_spotify(
    provider: State<'_, Option<Provider>>,
    changes: Channel<Value>,
) -> std::result::Result<(), String> {
    let provider = provider.as_ref().ok_or(CLOSED)?;
    let mut slot = provider.0.lock().unwrap();
    if let Some(host) = &slot.helper {
        host.session.lock().unwrap().changes = Some(changes.clone());
    }
    slot.changes = Some(changes);
    Ok(())
}

#[tauri::command]
pub async fn spotify(
    provider: State<'_, Option<Provider>>,
    operation: String,
    request: Option<Value>,
) -> Reply {
    let slot = &provider.as_ref().ok_or(CLOSED)?.0;
    let owner = slot.clone();
    let probe = operation == "status";
    let target = tauri::async_runtime::spawn_blocking(move || owner.lock().unwrap().acquire(probe))
        .await
        .map_err(|e| e.to_string())??;
    let host = match target {
        Target::Cached(status) => return Ok(status),
        Target::Running(host) => host,
    };
    let outcome = send(&host, operation, request).await;
    if probe && let Ok(status) = &outcome {
        let owner = slot.clone();
        let status = status.clone();
        tauri::async_runtime::spawn_blocking(move || {
            owner.lock().unwrap().finish_probe(host, status);
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    outcome
}

async fn send(host: &Helper, operation: String, request: Option<Value>) -> Reply {
    let id = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = oneshot::channel();
    {
        let mut session = host.session.lock().unwrap();
        if session.closed {
            return Err(CLOSED.into());
        }
        if session.pending.len() >= MAX_PENDING {
            return Err("Spotify is busy".into());
        }
        session.pending.insert(id.clone(), tx);
    }
    let outcome = if host
        .requests
        .try_send(Some(
            json!({"id":id,"operation":operation,"request":request}),
        ))
        .is_ok()
    {
        match tokio::time::timeout(TIMEOUT, rx).await {
            Ok(Ok(reply)) => reply,
            Ok(Err(_)) => Err(CLOSED.into()),
            Err(_) => Err("Spotify timed out".into()),
        }
    } else {
        Err(CLOSED.into())
    };
    host.session.lock().unwrap().pending.remove(&id);
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;

    fn slot() -> Slot {
        let (requests, _) = mpsc::sync_channel(MAX_PENDING);
        Slot {
            executable: PathBuf::new(),
            digest: None,
            data: PathBuf::new(),
            helper: Some(Arc::new(Helper {
                helper: Mutex::new(None),
                session: Arc::default(),
                requests,
            })),
            changes: None,
            signed_out: None,
            interactive: false,
            closed: false,
        }
    }

    fn probe(slot: &mut Slot) -> Arc<Helper> {
        let Target::Running(host) = slot.acquire(true).unwrap() else {
            panic!("expected a live status probe");
        };
        host
    }

    #[test]
    fn only_the_last_clean_signed_out_probe_can_park() {
        let mut slot = slot();
        let status = json!({"connected":false,"error":"","account":"","clientId":"demo"});
        let first = probe(&mut slot);
        let last = probe(&mut slot);
        slot.finish_probe(first, status.clone());
        assert!(slot.helper.is_some());
        slot.finish_probe(last, status.clone());
        assert!(slot.helper.is_none());
        assert!(matches!(slot.acquire(true), Ok(Target::Cached(reply)) if reply == status));
        slot.closed = true;
        assert!(slot.acquire(true).is_err());
    }

    #[test]
    fn closed_helper_is_released_and_old_status_cannot_park_its_replacement() {
        let mut current = slot();
        let stale = probe(&mut current);
        stale.session.lock().unwrap().closed = true;
        current.retire_closed();
        assert!(current.helper.is_none());
        current.helper = slot().helper;
        current.finish_probe(stale, json!({"connected":false,"error":"","account":""}));
        assert!(current.helper.is_some());
        assert!(current.signed_out.is_none());
    }

    #[test]
    fn keep_sessions_with_credentials_errors_or_interactive_work() {
        let mut slot = slot();
        for status in [
            json!({"connected":true,"error":"","account":""}),
            json!({"connected":false,"error":"vault","account":""}),
            json!({"connected":false,"error":"","account":"demo"}),
            json!({}),
        ] {
            let host = probe(&mut slot);
            slot.finish_probe(host, status);
            assert!(slot.helper.is_some());
        }
        let host = probe(&mut slot);
        drop(slot.acquire(false).unwrap());
        slot.finish_probe(host, json!({"connected":false,"error":"","account":""}));
        assert!(slot.helper.is_some());
    }
}
