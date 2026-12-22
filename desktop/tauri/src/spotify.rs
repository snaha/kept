use crate::{Result, Service};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Write},
    path::Path,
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

pub struct Provider {
    helper: Mutex<Option<Service>>,
    session: Arc<Mutex<Session>>,
    requests: mpsc::SyncSender<Option<Value>>,
}

impl Provider {
    pub fn stop(&self) {
        let Some(mut helper) = self.helper.lock().unwrap().take() else {
            return;
        };
        // EOF asks the adapter to pause its own Spotify session and flush usage.
        self.session.lock().unwrap().closed = true;
        let _ = self.requests.try_send(None);
        let deadline = Instant::now() + SHUTDOWN;
        while Instant::now() < deadline && matches!(helper.0.try_wait(), Ok(None)) {
            thread::sleep(POLL);
        }
    }

    pub fn start(script: &Path, data: &Path) -> Result<Self> {
        let node = [
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "/usr/bin/node",
        ]
        .into_iter()
        .find(|binary| Path::new(binary).is_file())
        .ok_or("Spotify needs Node.js 22 or newer. Install Node or use the local edition.")?;
        let mut helper = Service(
            Command::new(node)
                .arg(script)
                .arg(data.join("spotify"))
                .env_remove("NODE_OPTIONS")
                .env_remove("NODE_PATH")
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

#[tauri::command]
pub fn watch_spotify(
    provider: State<'_, Option<Provider>>,
    changes: Channel<Value>,
) -> std::result::Result<(), String> {
    let host = provider.as_ref().ok_or(CLOSED)?;
    host.session.lock().unwrap().changes = Some(changes);
    Ok(())
}

#[tauri::command]
pub async fn spotify(
    provider: State<'_, Option<Provider>>,
    operation: String,
    request: Option<Value>,
) -> Reply {
    let host = provider.as_ref().ok_or(CLOSED)?;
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
