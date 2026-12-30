//! Read-only sound index. Identity and display metadata always come from the live catalog.
use crate::{catalog::Catalog, store::Result};
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    env,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Arc, Mutex, Weak},
    time::{Duration, Instant, SystemTime},
};

const INDEX_VERSION: i64 = 1;
const CUTOFF_QUANTILE: f64 = 0.75;
const DIM: usize = 512;
const LIMIT: usize = 40;
const WINDOW: f64 = 10.;
const TRAIT_GAIN: f64 = 3.;
const TIMEOUT: Duration = Duration::from_secs(45);
const MAX_ALBUMS: usize = 100_000;
const MAX_PROMPT: usize = 256;
const MAX_PENDING: usize = 4;
pub(super) const MAX_CACHE: usize = if cfg!(target_pointer_width = "32") {
    80 << 20
} else {
    512 << 20
};

#[derive(Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Request {
    pub(super) kind: String,
    pub(super) use_mac: bool,
    #[serde(skip)]
    pub(super) embedding: Option<Vec<f32>>,
    pub(super) text: String,
    id: Option<String>,
    end: Option<f64>,
    weights: Option<[f64; 3]>,
    album_ids: Option<Vec<String>>,
}
struct Item {
    id: String,
    key: String,
    album: String,
    meta: Value,
    duration: f64,
    traits: Vec<[u8; 3]>,
    vectors: Vec<f32>,
    size: u64,
    modified: u64,
}
fn valid_file(path: &Path, size: u64, modified: u64) -> bool {
    path.metadata().is_ok_and(|s| {
        s.len() == size
            && s.modified()
                .ok()
                .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
                .is_some_and(|d| d.as_nanos() == u128::from(modified))
    })
}
#[derive(Default)]
struct Progress {
    catalog: Weak<Catalog>,
    generation: i64,
    count: usize,
}
#[derive(Default)]
struct Cache {
    generation: i64,
    catalog: Weak<Catalog>,
    items: Arc<Vec<Item>>,
}
pub struct Sound {
    pub(super) worker: Option<crate::sound_worker::Worker>,
    pub(super) path: PathBuf,
    pub(super) encoder: Option<PathBuf>,
    assistant: Option<PathBuf>,
    progress: Mutex<Progress>,
    cache: Mutex<Cache>,
    quick: Mutex<Cache>,
    slots: Arc<tokio::sync::Semaphore>,
    metadata: Arc<tokio::sync::Semaphore>,
}
pub(super) fn floats(bytes: &[u8]) -> Result<Vec<f32>> {
    let data: Vec<_> = bytes
        .chunks_exact(4)
        .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
        .collect();
    if !bytes.len().is_multiple_of(4) || data.iter().any(|x| !x.is_finite() || x.abs() > 2.) {
        return Err("Invalid embedding".into());
    }
    Ok(data)
}
pub(super) fn location(path: &Path) -> String {
    format!("{:x}", md5::compute(path.as_os_str().as_encoded_bytes()))
}

// An additive scan may complete a query against its original subset. Revocations,
// replacements and renamed assets require a fresh query before publishing.
pub(super) fn compatible(old: &Catalog, new: &Catalog) -> bool {
    old.files.iter().all(|(id, path)| {
        if new.files.get(id) != Some(path) || old.modified.get(id) != new.modified.get(id) {
            return false;
        }
        #[cfg(any(target_os = "macos", feature = "desktop"))]
        if old.versions.get(id) != new.versions.get(id) {
            return false;
        }
        true
    })
}
impl Sound {
    pub fn open(database: &Path) -> Option<Arc<Self>> {
        let mut path = env::var_os("KEPT_SOUND_INDEX")
            .map(PathBuf::from)
            .unwrap_or_else(|| database.with_file_name("sound.sqlite"));
        let auto = env::var_os("KEPT_SOUND_AUTO").is_some()
            && env::var_os("KEPT_SOUND_INDEX").is_none()
            && !path.is_file();
        if auto {
            path = database.with_file_name("sound-clap-v2.sqlite");
        }
        if !auto && !path.is_file() {
            return None;
        }
        let encoder = env::var_os("KEPT_SOUND_ENCODER")
            .map(PathBuf::from)
            .filter(|p| {
                p.is_absolute() && p.is_file() && env::var_os("KEPT_SOUND_MODELS").is_some()
            });
        if auto && encoder.is_none() {
            return None;
        }
        Some(Arc::new(Self {
            worker: auto.then(crate::sound_worker::Worker::new),
            path,
            assistant: env::var_os("KEPT_SOUND_SOCKET")
                .map(PathBuf::from)
                .filter(|p| p.is_absolute() && encoder.is_none()),
            encoder,
            progress: Mutex::default(),
            cache: Mutex::default(),
            quick: Mutex::default(),
            slots: Arc::new(tokio::sync::Semaphore::new(1)),
            metadata: Arc::new(tokio::sync::Semaphore::new(MAX_PENDING)),
        }))
    }
    pub async fn run(self: Arc<Self>, catalog: Arc<Catalog>, q: Request) -> Result<Value> {
        // Waiting for a search slot is asynchronous. A disconnected HTTP request
        // drops its waiter, and progress and timeline requests never queue behind inference.
        let slots = if q.kind == "search" {
            &self.slots
        } else {
            &self.metadata
        };
        let permit = slots.clone().acquire_owned().await?;
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            self.query(&catalog, q)
        })
        .await?
    }
    pub(super) fn count(&self, catalog: &Arc<Catalog>) -> Result<usize> {
        let db = Connection::open_with_flags(&self.path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        db.execute_batch("PRAGMA trusted_schema=OFF;BEGIN;")?;
        if !db.table_exists(None, "generation")? {
            return Ok(0);
        }
        let generation = db.query_row("SELECT revision FROM generation", [], |row| row.get(0))?;
        let owner = Arc::downgrade(catalog);
        let mut saved = self.progress.lock().map_err(|_| "Progress unavailable")?;
        if saved.generation != generation || !saved.catalog.ptr_eq(&owner) {
            let mut query = db.prepare("SELECT size,modified FROM binding WHERE location=?")?;
            let mut count = 0;
            for path in catalog.files.values() {
                let Some((size, time)) = query
                    .query_row([location(path)], |row| {
                        Ok((row.get::<_, u64>(0)?, row.get::<_, u64>(1)?))
                    })
                    .optional()?
                else {
                    continue;
                };
                if valid_file(path, size, time) {
                    count += 1;
                }
            }
            *saved = Progress {
                catalog: owner,
                generation,
                count,
            };
        }
        Ok(saved.count)
    }
    fn query(&self, catalog: &Arc<Catalog>, q: Request) -> Result<Value> {
        if let Some(worker) = &self.worker
            && q.kind == "status"
        {
            // Observe completion before counting so ready cannot use a pre-publication count.
            let (mut state, progress, starter) = worker.status(catalog);
            let indexed = if self.path.is_file() {
                self.count(catalog)?
            } else {
                0
            };
            if state == "ready" && indexed < catalog.files.len() {
                state = "partial"
            }
            return Ok(
                json!({"encoder":true,"prompts":[],"assisted":false,"state":state,"starter":starter,"progress":progress,"indexed":indexed,"total":catalog.files.len()}),
            );
        }
        let db = Connection::open_with_flags(&self.path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN;")?;
        if db.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))? != INDEX_VERSION {
            return Err("Unsupported sound index".into());
        }
        match q.kind.as_str() {
            "status" => {
                let prompts = db
                    .prepare("SELECT text FROM prompt ORDER BY rowid")?
                    .query_map([], |r| r.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                return Ok(
                    json!({"prompts":prompts,"encoder":self.encoder.is_some() || self.assistant.is_some(), "assisted":self.assistant.is_some()}),
                );
            }
            "timeline" => {
                let path =
                    q.id.as_ref()
                        .and_then(|id| catalog.files.get(id))
                        .ok_or("Unknown track")?;
                let (size, modified, timeline) = db.query_row(
                    "SELECT b.size,b.modified,r.timeline FROM binding b
                     JOIN recording r USING(key) WHERE b.location=?",
                    [location(path)],
                    |r| {
                        Ok((
                            r.get::<_, u64>(0)?,
                            r.get::<_, u64>(1)?,
                            r.get::<_, String>(2)?,
                        ))
                    },
                )?;
                let stat = path.metadata()?;
                if size != stat.len()
                    || stat
                        .modified()?
                        .duration_since(SystemTime::UNIX_EPOCH)?
                        .as_nanos()
                        != u128::from(modified)
                {
                    return Err("Recording changed".into());
                }
                return Ok(serde_json::from_str(&timeline)?);
            }
            "search" => {}
            _ => return Err("Unsupported request".into()),
        }
        if q.text.chars().count() > MAX_PROMPT
            || q.weights.is_some_and(|w| w.iter().any(|v| v.abs() > 1.))
            || q.album_ids.as_ref().is_some_and(|a| a.len() > MAX_ALBUMS)
        {
            return Err("Invalid sound request".into());
        }
        let saved = if q.id.is_none()
            && q.weights.is_none()
            && !q.text.trim().is_empty()
            && (self.worker.is_some() || db.table_exists(None, "quick")?)
        {
            db.query_row(
                "SELECT rowid FROM prompt WHERE text=? COLLATE NOCASE",
                [q.text.trim()],
                |r| r.get::<_, usize>(0),
            )
            .optional()?
        } else {
            None
        };
        let store = if saved.is_some() {
            &self.quick
        } else {
            &self.cache
        };
        let mut cache = store.lock().map_err(|_| "Search unavailable")?;
        let generation = if self.worker.is_some() {
            db.query_row("SELECT revision FROM generation", [], |row| {
                row.get::<_, i64>(0)
            })?
        } else {
            0
        };
        if generation != cache.generation || !cache.catalog.ptr_eq(&Arc::downgrade(catalog)) {
            *cache = Cache::default();
            cache.generation = generation;
            cache.items = Arc::new(load(&db, catalog, saved.is_some())?);
            cache.catalog = Arc::downgrade(catalog)
        }
        let snapshot = cache.items.clone();
        drop(cache);
        let items: Vec<_> = snapshot
            .iter()
            .filter(|r| valid_file(&catalog.files[&r.id], r.size, r.modified))
            .collect();
        if items.is_empty() {
            return Err("No indexed tracks".into());
        }
        let albums = q
            .album_ids
            .map(|ids| ids.into_iter().collect::<HashSet<_>>());
        if let Some(row) = saved {
            // A saved text-only search uses one score per window. Standardizing
            // this one channel cannot change its order or quantile membership.
            let mut scores = Vec::new();
            for item in &items {
                let n = item.traits.len();
                let block = row
                    .checked_sub(1)
                    .and_then(|i| item.vectors.chunks_exact(n).nth(i))
                    .ok_or("Missing prompt")?;
                scores.extend(block.iter().map(|x| f64::from(*x)));
            }
            return Ok(rank_scores(&items, scores, None, albums.as_ref()));
        }
        let mut vectors = vec![];
        if !q.text.trim().is_empty() {
            let data = db
                .query_row(
                    "SELECT vector FROM prompt WHERE text=? COLLATE NOCASE",
                    [q.text.trim()],
                    |r| r.get::<_, Vec<u8>>(0),
                )
                .optional()?;
            vectors.push(match data {
                Some(bytes) => floats(&bytes)?,
                None => match q.embedding {
                    Some(v) => v,
                    None => self.encode(json!({"text":q.text.trim()}))?,
                },
            })
        }
        drop(db);
        let mut omit = None;
        if let Some(id) = &q.id {
            let item = items
                .iter()
                .find(|r| r.id == *id)
                .ok_or("Unindexed reference")?;
            let end = q
                .end
                .filter(|x| *x > 0.)
                .ok_or("Invalid position")?
                .min(item.duration);
            if catalog.files[id].canonicalize()? != catalog.files[id] {
                return Err("Source changed".into());
            }
            omit = Some(item.key.as_str());
            vectors.push(if self.assistant.is_some() {
                self.encode(json!({"key":item.key,"end":end}))?
            } else if self.encoder.is_some() {
                self.encode(json!({"file":catalog.files[id],"end":end}))?
            } else {
                // Explicit offline mode uses the indexed window ending at or containing the pause.
                let at = ((end / WINDOW).ceil() as usize)
                    .saturating_sub(1)
                    .min(item.traits.len() - 1);
                item.vectors[at * DIM..(at + 1) * DIM].to_vec()
            });
        }
        if vectors.iter().any(|v| v.len() != DIM) || vectors.is_empty() && q.weights.is_none() {
            return Err("Missing vector".into());
        }
        Ok(rank(
            &items,
            &vectors,
            q.weights.unwrap_or_default(),
            omit,
            albums.as_ref(),
        ))
    }
    fn encode(&self, input: Value) -> Result<Vec<f32>> {
        if let Some(path) = &self.assistant {
            // An explicitly configured private Unix socket, e.g. forwarded over SSH.
            // Never forward library paths, credentials, metadata or audio.
            let mut socket = std::os::unix::net::UnixStream::connect(path)?;
            socket.set_read_timeout(Some(TIMEOUT))?;
            socket.set_write_timeout(Some(TIMEOUT))?;
            serde_json::to_writer(&mut socket, &input)?;
            socket.write_all(b"\n")?;
            let mut data = [0; DIM * 4];
            socket.read_exact(&mut data)?;
            return floats(&data);
        }
        let mut proc = Command::new(self.encoder.as_ref().ok_or("No encoder")?)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let result = (|| -> Result<_> {
            proc.stdin
                .take()
                .ok_or("Encoder input")?
                .write_all(&serde_json::to_vec(&input)?)?;
            let started = Instant::now();
            loop {
                if let Some(status) = proc.try_wait()? {
                    if !status.success() {
                        return Err("Encoder failed".into());
                    }
                    let mut data = [0; DIM * 4];
                    proc.stdout
                        .take()
                        .ok_or("Encoder output")?
                        .read_exact(&mut data)?;
                    return floats(&data);
                }
                if started.elapsed() > TIMEOUT {
                    return Err("Encoder timed out".into());
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        })();
        if result.is_err() {
            let _ = proc.kill();
            let _ = proc.wait();
        }
        result
    }
}

fn load(db: &Connection, catalog: &Catalog, quick: bool) -> Result<Vec<Item>> {
    let (sql, width) = if quick {
        (
            "SELECT b.key,b.size,b.modified,r.timeline,r.scores FROM binding b
         JOIN quick r USING(key) WHERE b.location=?",
            db.query_row("SELECT count(*) FROM prompt", [], |row| {
                row.get::<_, usize>(0)
            })?,
        )
    } else {
        (
            "SELECT b.key,b.size,b.modified,r.timeline,r.windows FROM binding b
         JOIN recording r USING(key) WHERE b.location=?",
            DIM,
        )
    };
    let mut statement = db.prepare(sql)?;
    let mut items = vec![];
    let mut seen = HashSet::new();
    let mut bytes = 0;
    for song in &catalog.songs {
        let Some(id) = song["id"].as_str() else {
            continue;
        };
        if !seen.insert(id) {
            continue;
        }
        let Some(path) = catalog.files.get(id) else {
            continue;
        };
        let mut rows = statement.query([location(path)])?;
        let Some(row) = rows.next()? else { continue };
        let mut timeline: Value = serde_json::from_str(row.get_ref(3)?.as_str()?)?;
        let duration = timeline["duration"]
            .as_f64()
            .filter(|d| *d > 0.)
            .ok_or("Invalid duration")?;
        let traits: Vec<[u8; 3]> = serde_json::from_value(timeline["traits"].take())?;
        let raw = row.get_ref(4)?.as_blob()?;
        if raw.len() > MAX_CACHE - bytes {
            return Err("Index exceeds memory budget".into());
        }
        bytes += raw.len();
        if traits.is_empty()
            || traits.len() != (duration / WINDOW).ceil() as usize
            || Some(raw.len())
                != traits
                    .len()
                    .checked_mul(width)
                    .and_then(|n| n.checked_mul(4))
        {
            return Err("Invalid windows".into());
        }
        let album = song["albumId"].as_str().unwrap_or_default().to_owned();
        let meta = json!({
            "id":id, "albumId":album, "duration":duration, "occurrence":song["occurrence"],"coverArt":song["coverArt"],
            "title":song["title"].as_str().unwrap_or_default(),
            "artist":song["artist"].as_str().unwrap_or_default(),
            "album":song["album"].as_str().unwrap_or_default(),
        });
        items.push(Item {
            id: id.to_owned(),
            key: row.get(0)?,
            size: row.get(1)?,
            modified: row.get(2)?,
            duration,
            traits,
            album,
            meta,
            vectors: floats(raw)?,
        });
    }
    Ok(items)
}

struct Hit<'a> {
    item: &'a Item,
    at: usize,
    median: f64,
    mean: f64,
    peak: f64,
    coverage: f64,
}
fn sorted<'a>(
    mut hits: Vec<&'a Hit<'a>>,
    score: impl Fn(&Hit) -> [f64; 3],
    sections: bool,
    mut totals: Option<&mut HashMap<String, usize>>,
) -> Vec<Value> {
    hits.sort_by(|a, b| {
        score(b)
            .partial_cmp(&score(a))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let mut seen = HashSet::new();
    let mut out = vec![];
    for h in hits {
        if !seen.insert(&h.item.key) {
            continue;
        }
        if let Some(counts) = totals.as_mut()
            && !h.item.album.is_empty()
        {
            *counts.entry(h.item.album.clone()).or_default() += 1;
        }
        if out.len() < LIMIT {
            let mut meta = h.item.meta.clone();
            meta["at"] = json!(if sections { h.at as f64 * WINDOW } else { 0. });
            out.push(meta);
        }
    }
    out
}

fn score(items: &[&Item], vectors: &[Vec<f32>], weights: [f64; 3]) -> Vec<f64> {
    let mut scores: Vec<f64> = items
        .iter()
        .flat_map(|i| i.traits.iter())
        .map(|t| {
            (0..3)
                .map(|k| TRAIT_GAIN * weights[k] * f64::from(t[k]) / 100.)
                .sum()
        })
        .collect();
    for v in vectors {
        let similarities: Vec<f64> = items
            .iter()
            .flat_map(|r| r.vectors.chunks_exact(DIM))
            .map(|row| {
                let mut acc = [0f32; 8];
                for (a, b) in row.chunks_exact(8).zip(v.chunks_exact(8)) {
                    for k in 0..8 {
                        acc[k] += a[k] * b[k];
                    }
                }
                f64::from(acc.iter().sum::<f32>())
            })
            .collect();
        let n = similarities.len() as f64;
        let mean = similarities.iter().sum::<f64>() / n;
        let std = (similarities.iter().map(|x| (x - mean).powi(2)).sum::<f64>() / n)
            .sqrt()
            .max(1e-8);
        for (s, x) in scores.iter_mut().zip(similarities) {
            *s += (x - mean) / std / vectors.len() as f64;
        }
    }
    scores
}
fn rank(
    items: &[&Item],
    vectors: &[Vec<f32>],
    weights: [f64; 3],
    omit: Option<&str>,
    albums: Option<&HashSet<String>>,
) -> Value {
    rank_scores(items, score(items, vectors, weights), omit, albums)
}
fn rank_scores(
    items: &[&Item],
    scores: Vec<f64>,
    omit: Option<&str>,
    albums: Option<&HashSet<String>>,
) -> Value {
    let mut population = scores.clone();
    population.sort_unstable_by(f64::total_cmp);
    let pos = (population.len() - 1) as f64 * CUTOFF_QUANTILE;
    let cutoff = population[pos.floor() as usize] * (1. - pos.fract())
        + population[pos.ceil() as usize] * pos.fract();
    let matches = |v: f64| v >= cutoff && v > population[0];
    let mut ranges = HashMap::new();
    let mut durations = HashMap::new();
    let mut offset = 0;
    let mut hits = vec![];
    for item in items {
        let n = item.traits.len();
        let span = &scores[offset..offset + n];
        offset += n;
        let mut windows = Vec::with_capacity(n);
        let mut intervals: Vec<[f64; 2]> = vec![];
        let mut total = 0.;
        let mut covered = 0.;
        let mut at = 0;
        for (i, &value) in span.iter().enumerate() {
            let start = i as f64 * WINDOW;
            let end = (start + WINDOW).min(item.duration);
            let width = end - start;
            windows.push((value, width));
            total += value * width;
            if width == WINDOW && value > span[at] {
                at = i
            }
            if matches(value) {
                covered += width;
                if let Some(last) = intervals.last_mut().filter(|last| last[1] == start) {
                    last[1] = end
                } else {
                    intervals.push([start, end])
                }
            }
        }
        ranges.insert(&item.id, intervals);
        durations.insert(&item.id, item.duration);
        if omit == Some(&item.key) || albums.is_some_and(|scope| !scope.contains(&item.album)) {
            continue;
        }
        windows.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
        let mut remaining = item.duration / 2.;
        let mut median = span[0];
        for (value, width) in windows {
            remaining -= width;
            if remaining <= 0. {
                median = value;
                break;
            }
        }
        hits.push(Hit {
            item,
            at,
            median,
            mean: total / item.duration,
            peak: span[at],
            coverage: covered / item.duration,
        });
    }
    let songs: Vec<_> = hits.iter().filter(|h| matches(h.median)).collect();
    let sections: Vec<_> = hits.iter().filter(|h| matches(h.peak)).collect();
    let mut counts = HashMap::new();
    let sustained = |h: &Hit| [h.median, h.mean, 0.];
    let consistent = |h: &Hit| [h.coverage, h.median, h.mean];
    json!({
        "songs":sorted(songs.clone(),sustained,false,Some(&mut counts)),
        "consistentSongs":sorted(songs.clone(),consistent,false,None),
        "peakSongs":sorted(songs,|h|[h.peak,h.median,h.mean],false,None),
        "sections":sorted(sections.clone(),|h|[h.peak,0.,0.],true,None),
        "consistentSections":sorted(sections.clone(),consistent,true,None),
        "sustainedSections":sorted(sections,sustained,true,None),
        "ranges":ranges,"durations":durations,"albumMatches":counts
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_additive_scans_can_keep_in_flight_matches() {
        let mut old = Catalog::default();
        old.files.insert("first".into(), PathBuf::from("a"));
        let mut new = Catalog::default();
        assert!(!compatible(&old, &new));
        new.files = old.files.clone();
        new.files.insert("second".into(), PathBuf::from("b"));
        assert!(compatible(&old, &new));
        new.files.insert("first".into(), PathBuf::from("c"));
        assert!(!compatible(&old, &new));
    }
    fn recording(id: &str, values: &[u8], duration: f64) -> Item {
        Item {
            id: id.to_owned(),
            key: id.to_owned(),
            album: "album".into(),
            duration,
            meta: json!({"id":id}),
            traits: values.iter().map(|&x| [x, 0, 0]).collect(),
            vectors: vec![],
            size: 0,
            modified: 0,
        }
    }
    #[test]
    fn ranking_uses_actual_airtime_and_omits_reference_copies() {
        let peak = recording("peak", &[100, 0, 0], 30.);
        let sustained = recording("sustained", &[70, 70, 0], 25.);
        let tail = recording("tail", &[0, 0, 100], 21.);
        let background = recording("quiet", &[0; 12], 120.);
        let mut copy = recording("copy", &[70, 70, 0], 25.);
        copy.key = sustained.key.clone();
        let items = [&peak, &sustained, &tail, &background, &copy];
        let result = rank(&items, &[], [1., 0., 0.], None, None);
        assert_eq!(result["songs"], json!([{"id":"sustained","at":0.0}]));
        assert_eq!(result["albumMatches"]["album"], 1);
        assert_eq!(result["sections"][0]["id"], "peak");
        assert_eq!(result["sections"].as_array().unwrap().len(), 2);
        assert_eq!(result["ranges"]["tail"], json!([[20., 21.]]));
        assert_eq!(result["ranges"]["sustained"], json!([[0., 20.]]));
        let filtered = rank(&items, &[], [1., 0., 0.], Some("sustained"), None);
        assert_eq!(filtered["songs"], json!([]));
        assert_eq!(filtered["sections"].as_array().unwrap().len(), 1);
    }
    #[test]
    fn album_scope_and_sorts_precede_truncation() {
        let mut rows: Vec<_> = (0..LIMIT + 1)
            .map(|i| recording(&i.to_string(), &[100, 100, 0], 30.))
            .collect();
        let mut consistent = recording("last", &[80; 3], 30.);
        consistent.album = "other".into();
        rows.push(consistent);
        rows.push(recording(
            "background",
            &[0; LIMIT * 6],
            WINDOW * LIMIT as f64 * 6.,
        ));
        let items = rows.iter().collect::<Vec<_>>();
        let rank_scope =
            |scope: Option<&HashSet<String>>| rank(&items, &[], [1., 0., 0.], None, scope);
        let all = rank_scope(None);
        assert_eq!(all["songs"].as_array().unwrap().len(), LIMIT);
        assert_eq!(all["albumMatches"]["album"], LIMIT + 1);
        assert_eq!(all["consistentSongs"][0]["id"], "last");
        let filtered = rank_scope(Some(&HashSet::from(["other".to_string()])));
        assert_eq!(filtered["songs"][0]["id"], "last");
        assert_eq!(rank_scope(Some(&HashSet::new()))["songs"], json!([]));
    }
    #[test]
    fn rejects_invalid_index_vectors() {
        assert!(floats(&f32::NAN.to_le_bytes()).is_err());
        assert!(floats(&[1, 2, 3]).is_err());
    }
}
