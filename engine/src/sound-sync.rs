//! Accept typed feature rows, never a remotely supplied SQLite database.
//! Paths come only from the Pi catalog. The current reader survives staging.
use crate::{Engine, catalog::Catalog, sound, store::Result};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Read,
    path::Path,
    sync::{Arc, Weak},
    time::UNIX_EPOCH,
};

#[derive(Deserialize)]
pub struct Row {
    key: String,
    timeline: String,
    windows: Option<String>,
    scores: Option<String>,
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Command {
    Claim,
    Software {
        action: String,
        version: Option<String>,
    },
    Poll,
    Disconnect,
    Answer {
        id: String,
        vector: Vec<f32>,
    },
    Status,
    Sizes,
    Begin {
        revision: String,
        keys: HashMap<String, u64>,
        versions: HashMap<String, String>,
        #[serde(default)]
        payloads: HashMap<String, (u64, String)>,
        prompts: Vec<(String, String)>,
    },
    Batch {
        revision: String,
        rows: Vec<Row>,
    },
    Finish {
        revision: String,
    },
}

#[derive(Default)]
pub struct Transfer {
    pending: Option<Pending>,
    catalog: Weak<Catalog>,
    serial: u64,
    partial: Option<(Weak<Catalog>, String)>,
    empty: Option<(Weak<Catalog>, String)>,
    limited: Option<(Weak<Catalog>, String)>,
    published: Option<(Weak<Catalog>, String, usize)>,
}
struct Pending {
    id: String,
    catalog: Weak<Catalog>,
    db: Connection,
    partial: bool,
    prompts: Vec<String>,
    versions: HashMap<String, String>,
    keys: HashMap<String, u64>,
    peer: String,
    missing: HashSet<String>,
    timelines: HashSet<String>,
    previous: Option<Connection>,
    bytes: usize,
    count: usize,
}
fn idle(e: &Engine) -> Result<()> {
    if e.player.as_ref().is_some_and(|p| p.playing()) {
        return Err("Playing".into());
    }
    let s = e.snapshot.lock().unwrap();
    if s.scanning || s.failed || s.catalog.files.is_empty() {
        return Err("Scanning".into());
    }
    Ok(())
}
fn stamp(path: &Path) -> Result<(u64, u64)> {
    let m = path.metadata()?;
    Ok((
        m.len(),
        m.modified()?
            .duration_since(UNIX_EPOCH)?
            .as_nanos()
            .try_into()?,
    ))
}
fn hash(e: &Engine, path: &Path, token: &str) -> Result<String> {
    let mut file = fs::File::open(path)?;
    let mut sha = Sha256::new();
    let mut buf = vec![0; 128 * 1024];
    loop {
        idle(e)?;
        if !e.link.as_ref().is_some_and(|l| l.authorized(token)) {
            return Err("Disconnected".into());
        }
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        sha.update(&buf[..n]);
    }
    Ok(format!("{:x}", sha.finalize()))
}
// Scores are prompt-major. Reuse the local windows even if the Mac changed its saved phrases.
fn rescore(e: &Engine, windows: &[u8], prompts: &[Vec<f32>]) -> Result<Vec<u8>> {
    let values = sound::floats(windows)?;
    if values.is_empty() || !values.len().is_multiple_of(512) {
        return Err("Invalid windows".into());
    }
    let mut scores = Vec::new();
    for prompt in prompts {
        idle(e)?;
        for window in values.chunks_exact(512) {
            let score: f32 = window.iter().zip(prompt).map(|(x, y)| x * y).sum();
            scores.extend_from_slice(&score.to_le_bytes());
        }
    }
    sound::floats(&scores)?;
    Ok(scores)
}

fn start(
    e: &Engine,
    catalog: &Arc<Catalog>,
    token: &str,
    id: String,
    keys: HashMap<String, u64>,
    versions: HashMap<String, String>,
    prompts: Vec<(String, String)>,
    payloads: HashMap<String, (u64, String)>,
) -> Result<Option<Pending>> {
    if id.len() != 64 || prompts.is_empty() || prompts.len() > 128 {
        return Err("Invalid manifest".into());
    }
    let live = e.database.with_file_name("sound.sqlite");
    let file = e.database.with_file_name("sound.incoming");
    if file.exists() {
        fs::remove_file(&file)?;
    }
    let mut db = Connection::open(file)?;
    db.execute_batch(
        "PRAGMA user_version=1;
    CREATE TABLE feature_version(key TEXT PRIMARY KEY, digest TEXT);
    CREATE TABLE binding(location TEXT PRIMARY KEY,key TEXT,size INTEGER,modified INTEGER);
    CREATE TABLE recording(key TEXT PRIMARY KEY,timeline TEXT,windows BLOB);
    CREATE TABLE quick(key TEXT PRIMARY KEY,timeline TEXT,scores BLOB);
    CREATE TABLE prompt(text TEXT PRIMARY KEY,vector BLOB);",
    )?;
    let old = if live.is_file() {
        Some(Connection::open_with_flags(
            live,
            OpenFlags::SQLITE_OPEN_READ_ONLY,
        )?)
    } else {
        None
    };
    // Separate autocommits keep verified files across an interrupted staging transaction.
    let hashes = Connection::open(e.database.with_file_name("sound-hashes.sqlite"))?;
    hashes.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
        CREATE TABLE IF NOT EXISTS verified(location TEXT PRIMARY KEY,key TEXT,size INTEGER,modified INTEGER);")?;
    let allowed: HashSet<_> = keys.values().copied().collect();
    let mut missing = HashSet::new();
    let mut partial = false;
    let mut count = 0;
    let tx = db.transaction()?;
    let mut vectors = Vec::with_capacity(prompts.len());
    for (text, encoded) in &prompts {
        let v = STANDARD.decode(encoded)?;
        let vector = sound::floats(&v)?;
        if text.is_empty() || text.chars().count() > 256 || vector.len() != 512 {
            return Err("Invalid prompt".into());
        }
        vectors.push(vector);
        tx.execute("INSERT INTO prompt VALUES(?,?)", params![text, v])?;
    }
    let quick = match &old {
        Some(db) => db.table_exists(None, "quick")?,
        None => false,
    };
    let reuse = quick
        && old
            .as_ref()
            .is_some_and(|db| db.table_exists(None, "feature_version").unwrap_or(false));
    // Only carry scores forward when the prompt columns still mean the same thing.
    let compatible = if let Some(old) = &old {
        let saved = old
            .prepare("SELECT text,vector FROM prompt ORDER BY rowid")?
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    STANDARD.encode(r.get::<_, Vec<u8>>(1)?),
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        saved == prompts
    } else {
        false
    };
    let mut carried = 0;
    let mut matched = HashSet::new();
    let mut timelines = HashSet::new();
    let mut estimate = 0u64;
    let mut bytes = 0;
    for path in catalog.files.values() {
        idle(e)?;
        let location = sound::location(path);
        let prior = match &old {
            Some(db) => db
                .query_row(
                    "SELECT key,size,modified FROM binding WHERE location=?",
                    [&location],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, u64>(1)?,
                            r.get::<_, u64>(2)?,
                        ))
                    },
                )
                .optional()?,
            None => None,
        };
        let observed = stamp(path).ok();
        let (size, time) = if let Some(stamp) = observed {
            stamp
        } else {
            partial = true;
            let Some((_, size, time)) = &prior else {
                continue;
            };
            (*size, *time)
        };
        if let Some(old) = &old
            && let Some((key, len, modified)) = &prior
            && (*len, *modified) == (size, time)
            && !keys.contains_key(key)
        {
            // The Mac may have only indexed its first batch, or a volume may be offline.
            let window_bytes: u64 = old.query_row(
                "SELECT length(windows) FROM recording WHERE key=?",
                [key],
                |r| r.get(0),
            )?;
            estimate = estimate.saturating_add(window_bytes);
            if estimate > sound::MAX_CACHE as u64 {
                return Ok(None);
            }
            tx.execute(
                "INSERT INTO binding VALUES(?,?,?,?)",
                params![location, key, size, time],
            )?;
            carried += 1;
            if matched.insert(key.clone()) {
                let (timeline, windows): (String, Vec<u8>) = old.query_row(
                    "SELECT timeline,windows FROM recording WHERE key=?",
                    [key],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?;
                let (summary, scores): (String, Vec<u8>) = if quick && compatible {
                    old.query_row(
                        "SELECT timeline,scores FROM quick WHERE key=?",
                        [key],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )?
                } else {
                    let t: Value = serde_json::from_str(&timeline)?;
                    let summary =
                        json!({"duration":t["duration"],"traits":t["traits"]}).to_string();
                    (summary, rescore(e, &windows, &vectors)?)
                };
                let digest = Sha256::new()
                    .chain_update(timeline.as_bytes())
                    .chain_update(&windows)
                    .chain_update(&scores)
                    .finalize();
                tx.execute(
                    "INSERT INTO feature_version VALUES(?,?)",
                    params![key, format!("{digest:x}")],
                )?;
                tx.execute(
                    "INSERT INTO recording VALUES(?,?,?)",
                    params![key, timeline, windows],
                )?;
                tx.execute(
                    "INSERT INTO quick VALUES(?,?,?)",
                    params![key, summary, scores],
                )?;
            }
            continue;
        }
        if !allowed.contains(&size) {
            continue;
        }
        let cached =
            prior.and_then(|(key, len, modified)| (size == len && time == modified).then_some(key));
        let cached = match cached {
            Some(key) => Some(key),
            None => hashes
                .query_row(
                    "SELECT key FROM verified WHERE location=? AND size=? AND modified=?",
                    params![location, size, time],
                    |r| r.get::<_, String>(0),
                )
                .optional()?,
        };
        let key = if let Some(key) = cached {
            key
        } else {
            let key = match hash(e, path, token) {
                Ok(key) => key,
                Err(err) if err.is::<std::io::Error>() => {
                    partial = true;
                    continue;
                }
                Err(err) => return Err(err),
            };
            if stamp(path).ok() != Some((size, time)) {
                partial = true;
                continue;
            }
            hashes.execute(
                "INSERT OR REPLACE INTO verified VALUES(?,?,?,?)",
                params![location, key, size, time],
            )?;
            key
        };
        if keys.get(&key) == Some(&size) {
            if observed.is_some() && stamp(path).ok() != Some((size, time)) {
                return Err("File changed during matching".into());
            }
            tx.execute(
                "INSERT INTO binding VALUES(?,?,?,?)",
                params![location, key, size, time],
            )?;
            count += 1;
            let digest = versions
                .get(&key)
                .filter(|s| s.len() == 64)
                .ok_or("Missing version")?;
            if let Some((size, _)) = payloads.get(&key) {
                estimate = estimate.saturating_add(*size);
                if estimate > sound::MAX_CACHE as u64 {
                    return Ok(None);
                }
            }
            if !matched.insert(key.clone()) {
                continue;
            }
            tx.execute(
                "INSERT INTO feature_version VALUES(?,?)",
                params![key, digest],
            )?;
            if reuse && let Some(db) = &old {
                let prior = db.query_row(
                    "SELECT r.timeline,r.windows,q.timeline,q.scores,digest FROM recording r JOIN quick q USING(key) JOIN feature_version USING(key) WHERE key=?",
                    [&key], |r| Ok((r.get::<_,String>(0)?,r.get::<_,Vec<u8>>(1)?,r.get::<_,String>(2)?,r.get::<_,Vec<u8>>(3)?,r.get::<_,String>(4)?))
                ).optional()?;
                if let Some((timeline, windows, summary, scores, prev)) = prior {
                    if &prev == digest && scores.len() == windows.len() / 512 * prompts.len() {
                        bytes += windows.len();
                        tx.execute(
                            "INSERT INTO recording VALUES(?,?,?)",
                            params![key, timeline, windows],
                        )?;
                        tx.execute(
                            "INSERT INTO quick VALUES(?,?,?)",
                            params![key, summary, scores],
                        )?;
                        continue;
                    }
                    if let Some((_, expected)) = payloads.get(&key) {
                        let hash = Sha256::new()
                            .chain_update(&windows)
                            .chain_update(&scores)
                            .finalize();
                        if &format!("{hash:x}") == expected {
                            timelines.insert(key.clone());
                        }
                    }
                }
            }
            missing.insert(key);
        }
    }

    tx.commit()?;
    Ok(Some(Pending {
        previous: old,
        partial,
        timelines,
        id,
        catalog: Arc::downgrade(catalog),
        db,
        prompts: prompts.into_iter().map(|(text, _)| text).collect(),
        missing,
        bytes,
        versions,
        keys,
        peer: format!("{:x}", Sha256::digest(token.as_bytes())),
        count: if count == 0 { 0 } else { count + carried },
    }))
}

impl Pending {
    fn append(&mut self, rows: Vec<Row>) -> Result<()> {
        let tx = self.db.transaction()?;
        for Row {
            key,
            timeline,
            windows,
            scores,
        } in rows
        {
            if !self.missing.remove(&key) {
                return Err("Unexpected recording".into());
            }
            let (windows, scores) = match (windows, scores) {
                (Some(w), Some(s)) => (STANDARD.decode(w)?, STANDARD.decode(s)?),
                (None, None) if self.timelines.contains(&key) => {
                    self.previous.as_ref().ok_or("Missing source")?.query_row(
                        "SELECT windows,scores FROM recording JOIN quick USING(key) WHERE key=?",
                        [&key],
                        |r| Ok((r.get::<_, Vec<u8>>(0)?, r.get::<_, Vec<u8>>(1)?)),
                    )?
                }
                _ => return Err("Missing features".into()),
            };
            let digest = Sha256::new()
                .chain_update(timeline.as_bytes())
                .chain_update(&windows)
                .chain_update(&scores)
                .finalize();
            if self.versions.get(&key) != Some(&format!("{digest:x}")) {
                return Err("Row mismatch".into());
            }
            let t: Value = serde_json::from_str(&timeline)?;
            let duration = t["duration"]
                .as_f64()
                .filter(|d| *d > 0.)
                .ok_or("Duration")?;
            let traits: Vec<[u8; 3]> = serde_json::from_value(t["traits"].clone())?;
            let n = traits.len();
            if n == 0
                || n != (duration / 10.).ceil() as usize
                || windows.len() != n * 512 * 4
                || scores.len() != n * self.prompts.len() * 4
                || !t["wave"].is_array()
            {
                return Err("Invalid timeline".into());
            }
            sound::floats(&windows)?;
            sound::floats(&scores)?;
            let copies: usize =
                tx.query_row("SELECT count(*) FROM binding WHERE key=?", [&key], |r| {
                    r.get(0)
                })?;
            self.bytes = self
                .bytes
                .checked_add(windows.len().checked_mul(copies).ok_or("Too large")?)
                .ok_or("Too large")?;
            if self.bytes > sound::MAX_CACHE {
                return Err("Memory budget".into());
            }
            let quick = json!({"duration":duration,"traits":traits}).to_string();
            tx.execute(
                "INSERT INTO recording VALUES(?,?,?)",
                params![key, timeline, windows],
            )?;
            tx.execute(
                "INSERT INTO quick VALUES(?,?,?)",
                params![key, quick, scores],
            )?;
        }
        tx.commit()?;
        Ok(())
    }
}

pub fn handle(e: &Arc<Engine>, token: &str, cmd: Command) -> Result<Value> {
    let link = e.link.as_ref().ok_or("Disabled")?;
    if !link.authorized(token) {
        return Err("Unpaired".into());
    }
    // Only the locally enabled supervisor chooses packages and paths. The
    // paired desktop can request the public stable release, never send code.
    if let Command::Software { action, version } = &cmd {
        let Some(dir) = std::env::var_os("KEPT_UPDATE_CHANNEL").map(std::path::PathBuf::from)
        else {
            return Ok(json!({"phase":"disabled"}));
        };
        let status: Value = serde_json::from_slice(&fs::read(dir.join("status"))?)?;
        if action == "status" {
            return Ok(status);
        }
        let apply = action == "apply";
        let _transfer = if apply {
            Some(link.transfer.try_lock().map_err(|_| "Busy")?)
        } else {
            None
        };
        if apply {
            idle(e)?;
            if status["phase"] != "ready"
                || version.is_none()
                || status["next"].as_str() != version.as_deref()
            {
                return Err("Update changed".into());
            }
        } else if action != "prepare"
            || matches!(status["phase"].as_str(), Some("downloading" | "restarting"))
        {
            return Err("Unexpected command".into());
        }
        let message = json!({"action":action,"version":version,"owner":format!("{:x}", Sha256::digest(token.as_bytes()))});
        link.publish(token, || {
            let path = dir.join("request");
            if path.exists() {
                return Err("Busy".into());
            }
            fs::write(dir.join("pending"), serde_json::to_vec(&message)?)?;
            fs::rename(dir.join("pending"), path)?;
            Ok(())
        })?;
        return Ok(json!({"phase": if apply {"restarting"} else {"downloading"}}));
    }
    let mut transfer = link.transfer.try_lock().map_err(|_| "Busy")?;
    if !link.authorized(token) {
        return Err("Unpaired".into());
    }
    let catalog = e.snapshot.lock().unwrap().catalog.clone();
    let owner = Arc::downgrade(&catalog);
    if !transfer.catalog.ptr_eq(&owner) {
        transfer.catalog = owner.clone();
        transfer.serial = transfer.serial.wrapping_add(1);
        transfer.pending = None;
    }
    if matches!(cmd, Command::Status) {
        let partial = transfer
            .partial
            .as_ref()
            .filter(|(c, _)| c.ptr_eq(&owner))
            .map(|(_, id)| id);
        let empty = transfer
            .empty
            .as_ref()
            .filter(|(c, _)| c.ptr_eq(&owner))
            .map(|(_, id)| id);
        let limited = transfer
            .limited
            .as_ref()
            .filter(|(c, _)| c.ptr_eq(&owner))
            .map(|(_, id)| id);
        let published = transfer
            .published
            .as_ref()
            .filter(|(c, _, _)| c.ptr_eq(&owner));
        return Ok(
            json!({"catalog":format!("{}-{}",link.epoch,transfer.serial),"partial":partial,"empty":empty,"limited":limited,"idle":idle(e).is_ok(),"revision":published.map(|(_,id,_)|id),"count":published.map(|(_,_,n)|n)}),
        );
    }
    idle(e)?;
    match cmd {
        Command::Sizes => {
            let mut sizes = HashSet::new();
            let live = e.database.with_file_name("sound.sqlite");
            if live.is_file() {
                let db = Connection::open_with_flags(live, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
                for size in db
                    .prepare("SELECT size FROM binding")?
                    .query_map([], |r| r.get::<_, u64>(0))?
                {
                    idle(e)?;
                    sizes.insert(size?);
                }
            }
            for path in catalog.files.values() {
                idle(e)?;
                if let Ok((size, _)) = stamp(path) {
                    sizes.insert(size);
                }
            }
            Ok(json!({"sizes":sizes}))
        }
        Command::Begin {
            revision,
            keys,
            versions,
            payloads,
            prompts,
        } => {
            if let Some(p) = transfer.pending.as_ref()
                && p.peer == format!("{:x}", Sha256::digest(token.as_bytes()))
                && p.catalog.ptr_eq(&owner)
                && p.id == revision
                && p.versions == versions
                && p.keys == keys
            {
                let timelines: Vec<_> = p.timelines.intersection(&p.missing).collect();
                return Ok(json!({"timelines":timelines,"wanted":p.missing,"count":p.count}));
            }
            transfer.pending = None;
            transfer.empty = None;
            transfer.partial = None;
            let Some(pending) = start(
                e,
                &catalog,
                token,
                revision.clone(),
                keys,
                versions,
                prompts,
                payloads,
            )?
            else {
                transfer.limited = Some((owner, revision));
                return Ok(json!({"limited":true}));
            };
            transfer.limited = None;
            if pending.count == 0 {
                if pending.partial {
                    transfer.partial = Some((owner, revision));
                    return Ok(json!({"partial":true}));
                }
                transfer.empty = Some((owner, revision));
                return Ok(json!({"empty":true}));
            }
            let response = json!({"timelines":pending.timelines,"wanted":pending.missing,"count":pending.count});
            transfer.pending = Some(pending);
            Ok(response)
        }
        Command::Batch { revision, rows } => {
            let mut p = transfer.pending.take().ok_or("No transfer")?;
            if p.peer != format!("{:x}", Sha256::digest(token.as_bytes()))
                || p.id != revision
                || !p.catalog.ptr_eq(&owner)
            {
                return Err("Stale".into());
            }
            p.append(rows)?;
            transfer.pending = Some(p);
            Ok(json!({}))
        }
        Command::Finish { revision } => {
            let p = transfer.pending.as_ref().ok_or("No transfer")?;
            if !p.missing.is_empty()
                || p.peer != format!("{:x}", Sha256::digest(token.as_bytes()))
                || p.id != revision
                || !p.catalog.ptr_eq(&owner)
            {
                return Err("Incomplete".into());
            }
            let matrix: u64 = p.db.query_row(
                "SELECT sum(length(windows)) FROM binding JOIN recording USING(key)",
                [],
                |r| r.get(0),
            )?;
            if matrix > sound::MAX_CACHE as u64 {
                return Err("Memory budget".into());
            }
            let engine = Arc::downgrade(e);
            p.db.progress_handler(
                1000,
                Some(move || engine.upgrade().is_none_or(|engine| idle(&engine).is_err())),
            );
            let check =
                p.db.query_row("PRAGMA quick_check", [], |row| row.get::<_, String>(0));
            p.db.progress_handler(0, None::<fn() -> bool>);
            if check? != "ok" {
                transfer.pending = None;
                return Err("Damaged".into());
            }
            let count = p.count;
            let partial = p.partial;
            idle(e)?;
            link.publish(token, || {
                let s = e.snapshot.lock().unwrap();
                if s.scanning || !Arc::ptr_eq(&s.catalog, &catalog) {
                    return Err("Rescan".into());
                }
                let mut sound = e.sound.lock().unwrap();
                fs::rename(
                    e.database.with_file_name("sound.incoming"),
                    e.database.with_file_name("sound.sqlite"),
                )?;
                *sound = sound::Sound::open(&e.database);
                *link.prompts.lock().unwrap() = Some(p.prompts.clone());
                Ok(())
            })?;
            transfer.pending = None;
            transfer.partial = partial.then(|| (owner.clone(), revision.clone()));
            transfer.published = Some((owner, revision, count));
            Ok(json!({"count":count, "partial":partial}))
        }
        _ => Err("Unknown operation".into()),
    }
}
