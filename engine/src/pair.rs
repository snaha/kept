//! A Mac initiates every request over the existing HTTPS proxy. No outbound
//! connection, remote command or filesystem path supplied by a peer.
use crate::sound_sync::{Command, Transfer};
use crate::{Engine, Params, authenticated, store::Result};
use axum::{
    Json,
    extract::{Query, State},
    http::StatusCode,
};
use base64::{
    Engine as _,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use tokio::sync::{Notify, oneshot};

const EXPIRY: Duration = Duration::from_secs(300);
const ONLINE: Duration = Duration::from_secs(25);
const POLL: Duration = Duration::from_secs(12);
const ANSWER: Duration = Duration::from_secs(24);
fn random() -> Result<String> {
    let mut secret = [0; 32];
    fs::File::open("/dev/urandom")?.read_exact(&mut secret)?;
    Ok(URL_SAFE_NO_PAD.encode(secret))
}
fn digest(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}
fn matches(expected: &str, token: &str) -> bool {
    bool::from(expected.as_bytes().ct_eq(digest(token).as_bytes()))
}

struct Question {
    id: String,
    text: String,
    sent: bool,
    reply: oneshot::Sender<Vec<f32>>,
}
#[derive(Default)]
struct Session {
    token: String,
    invite: Option<(String, Instant)>,
    last: Option<Instant>,
    question: Option<Question>,
    recent: Option<(String, Vec<f32>)>,
}
impl Session {
    fn online(&self) -> bool {
        self.last.is_some_and(|t| t.elapsed() < ONLINE)
    }
}
pub struct Link {
    cert: std::path::PathBuf,
    pub epoch: String,
    pub prompts: Mutex<Option<Vec<String>>>,
    queue: tokio::sync::Mutex<()>,
    state: Mutex<Session>,
    notify: Notify,
    pub transfer: Mutex<Transfer>,
}
fn certificate_pin(cert: &Path) -> Option<String> {
    let pem = fs::read_to_string(cert).ok()?;
    let body = pem
        .split_once("-----BEGIN CERTIFICATE-----")?
        .1
        .split_once("-----END CERTIFICATE-----")?
        .0;
    let der = STANDARD
        .decode(body.split_whitespace().collect::<String>())
        .ok()?;
    Some(URL_SAFE_NO_PAD.encode(Sha256::digest(der)))
}
fn saved_prompts(path: &Path) -> Option<Vec<String>> {
    let db =
        rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .ok()?;
    db.prepare("SELECT text FROM prompt ORDER BY rowid")
        .ok()?
        .query_map([], |r| r.get(0))
        .ok()?
        .collect::<rusqlite::Result<_>>()
        .ok()
}
impl Link {
    pub fn open(db: &Path) -> Option<Self> {
        if std::env::var_os("KEPT_SOUND_INDEX").is_some()
            || std::env::var_os("KEPT_SOUND_AUTO").is_some()
        {
            return None;
        }
        let cert = std::env::var_os("KEPT_HTTPS_CERT")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| db.with_file_name("..").join("private/cert.pem"));
        certificate_pin(&cert)?;
        let token = fs::read_to_string(db.with_file_name("sound-peer")).unwrap_or_default();
        Some(Self {
            cert,
            epoch: random().ok()?,
            prompts: Mutex::new(saved_prompts(&db.with_file_name("sound.sqlite"))),
            queue: tokio::sync::Mutex::new(()),
            state: Mutex::new(Session {
                token,
                ..Session::default()
            }),
            notify: Notify::new(),
            transfer: Mutex::default(),
        })
    }
    pub fn authorized(&self, token: &str) -> bool {
        matches(&self.state.lock().unwrap().token, token)
    }
    pub fn publish(&self, token: &str, action: impl FnOnce() -> Result<()>) -> Result<()> {
        let session = self.state.lock().unwrap();
        if !matches(&session.token, token) {
            return Err("Unpaired".into());
        }
        action()
    }
    pub async fn embed(&self, text: String) -> Option<Vec<f32>> {
        if text.trim().is_empty() || text.chars().count() > 256 {
            return None;
        }
        let peer = {
            let session = self.state.lock().unwrap();
            if let Some((phrase, vector)) = &session.recent
                && phrase == &text
            {
                return Some(vector.clone());
            }
            if !session.online() {
                return None;
            }
            session.token.clone()
        };
        let deadline = tokio::time::Instant::now() + ANSWER;
        let _slot = tokio::time::timeout_at(deadline, self.queue.lock())
            .await
            .ok()?;
        let id = random().ok()?;
        let (reply, rx) = oneshot::channel();
        {
            let mut session = self.state.lock().unwrap();
            if !session.online() || session.token != peer {
                return None;
            }
            session.question = Some(Question {
                id: id.clone(),
                text: text.clone(),
                sent: false,
                reply,
            });
        }
        self.notify.notify_one();
        let value = tokio::time::timeout_at(deadline, rx)
            .await
            .ok()
            .and_then(|v| v.ok());
        let mut session = self.state.lock().unwrap();
        if session.question.as_ref().is_some_and(|q| q.id == id) {
            session.question = None;
        }
        let vector =
            value.filter(|v| v.len() == 512 && v.iter().all(|n| n.is_finite() && n.abs() <= 2.))?;
        if session.token != peer {
            return None;
        }
        session.recent = Some((text, vector.clone()));
        Some(vector)
    }
    fn take(&self, token: &str) -> std::result::Result<Option<Value>, StatusCode> {
        let mut session = self.state.lock().unwrap();
        if !matches(&session.token, token) {
            return Err(StatusCode::UNAUTHORIZED);
        }
        session.last = Some(Instant::now());
        if let Some(q) = &mut session.question
            && !q.sent
            && !q.reply.is_closed()
        {
            q.sent = true;
            return Ok(Some(json!({"id":q.id,"text":q.text})));
        }
        Ok(None)
    }
}
type Reply = std::result::Result<Json<Value>, StatusCode>;
pub async fn admin(
    State(engine): State<Arc<Engine>>,
    Query(q): Query<Params>,
    Json(input): Json<Value>,
) -> Reply {
    let link = engine.link.as_ref().ok_or(StatusCode::NOT_FOUND)?;
    if !authenticated(&q, &engine.password, "admin") {
        return Err(StatusCode::UNAUTHORIZED);
    }
    let mut s = link.state.lock().unwrap();
    let path = engine.database.with_file_name("sound-peer");
    match input["kind"].as_str() {
        Some("invite") => {
            let pin = certificate_pin(&link.cert).ok_or(StatusCode::SERVICE_UNAVAILABLE)?;
            let code = random().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
            s.invite = Some((digest(&code), Instant::now()));
            return Ok(Json(json!({"code":format!("{}.{}",pin,code)})));
        }
        Some("forget") => {
            if path.exists() {
                fs::remove_file(path).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
            }
            *s = Session::default();
            link.notify.notify_waiters();
        }
        Some("status") => {}
        _ => return Err(StatusCode::BAD_REQUEST),
    }
    Ok(Json(
        json!({"prompts":*link.prompts.lock().unwrap(),"paired":!s.token.is_empty(),"online":s.online(),"indexed":engine.sound.lock().unwrap().is_some()}),
    ))
}
pub async fn peer(State(engine): State<Arc<Engine>>, request: axum::extract::Request) -> Reply {
    let link = engine.link.as_ref().ok_or(StatusCode::NOT_FOUND)?;
    let token = request
        .headers()
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .filter(|t| t.len() == 43)
        .ok_or(StatusCode::UNAUTHORIZED)?;
    let token = token.to_owned();
    let token = token.as_str();
    {
        let session = link.state.lock().unwrap();
        if !matches(&session.token, token)
            && !session
                .invite
                .as_ref()
                .is_some_and(|(key, start)| start.elapsed() < EXPIRY && matches(key, token))
        {
            return Err(StatusCode::UNAUTHORIZED);
        }
    }
    use axum::extract::FromRequest;
    let Json(input) = Json::<Command>::from_request(request, &())
        .await
        .map_err(|_| StatusCode::BAD_REQUEST)?;
    if matches!(input, Command::Claim) {
        let mut s = link.state.lock().unwrap();
        if !s
            .invite
            .as_ref()
            .is_some_and(|(key, start)| start.elapsed() < EXPIRY && matches(key, token))
        {
            return Err(StatusCode::UNAUTHORIZED);
        }
        let access = random().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        let hash = digest(&access);
        let file = engine.database.with_file_name("sound-peer");
        let temp = file.with_extension("new");
        let save = || -> Result<()> {
            let mut f = fs::File::create(&temp)?;
            f.write_all(hash.as_bytes())?;
            f.sync_all()?;
            fs::rename(&temp, &file)?;
            Ok(())
        };
        save().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        *s = Session {
            token: hash,
            ..Session::default()
        };
        link.notify.notify_waiters();
        return Ok(Json(json!({"access":access})));
    }
    if !link.authorized(token) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    match input {
        Command::Disconnect => {
            let mut s = link.state.lock().unwrap();
            if !matches(&s.token, token) {
                return Err(StatusCode::UNAUTHORIZED);
            }
            fs::remove_file(engine.database.with_file_name("sound-peer"))
                .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
            *s = Session::default();
            link.notify.notify_waiters();
            Ok(Json(json!({})))
        }
        Command::Poll => {
            if let Some(job) = link.take(token)? {
                return Ok(Json(job));
            }
            let _ = tokio::time::timeout(POLL, link.notify.notified()).await;
            Ok(Json(link.take(token)?.unwrap_or_else(|| json!({}))))
        }
        Command::Answer { id, vector } => {
            let mut s = link.state.lock().unwrap();
            if matches(&s.token, token)
                && s.question.as_ref().is_some_and(|q| q.id == id)
                && let Some(q) = s.question.take()
            {
                let _ = q.reply.send(vector);
            }
            Ok(Json(json!({})))
        }
        _ => {
            let token = token.to_owned();
            tokio::task::spawn_blocking(move || crate::sound_sync::handle(&engine, &token, input))
                .await
                .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
                .map(Json)
                .map_err(|_| StatusCode::CONFLICT)
        }
    }
}
