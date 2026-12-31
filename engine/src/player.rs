#[cfg(feature = "opus")]
#[path = "opus.rs"]
mod opus;
use crate::{catalog::Catalog, store};
#[cfg(unix)]
#[path = "copy-status.rs"]
mod copy_status;
use rodio::{Decoder, Sink, Source};
#[cfg(all(target_os = "linux", target_arch = "arm"))]
#[path = "pi-output.rs"]
mod pi_output;
#[cfg(all(target_os = "linux", target_arch = "arm"))]
use pi_output::OutputStream;
#[cfg(not(all(target_os = "linux", target_arch = "arm")))]
use rodio::{OutputStream, OutputStreamBuilder};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs::File,
    path::Path,
    sync::{Arc, Mutex, mpsc},
    thread,
    time::{Duration, Instant},
};
use tokio::sync::oneshot;

const LOOKAHEAD: Duration = Duration::from_secs(5);
const TICK: Duration = Duration::from_millis(20);
const MAX_ITEMS: usize = 10000;
const BUFFER: usize = 32;
const MAX_VOLUME: u8 = 100;
const TEST_RATE: u32 = 48000;
const TEST_CHANNELS: u16 = 2;
type Outcome = Result<(), &'static str>;
type Message = (Value, oneshot::Sender<Value>);
pub struct Player(
    mpsc::SyncSender<Message>,
    std::sync::Arc<std::sync::atomic::AtomicBool>,
);

#[derive(Default, Serialize, Deserialize)]
struct Queue {
    entries: Vec<(String, String)>,
    #[serde(default)]
    order: Order,
    #[serde(default)]
    permutation: Vec<usize>,
    #[serde(default)]
    avoid_duplicates: bool,
    #[serde(default)]
    deferred: usize,
    index: usize,
    serial: u64,
    volume: u8,
}

#[derive(Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Order {
    #[default]
    Normal,
    Shuffle,
    Random,
}

impl Queue {
    fn cursor(&self) -> usize {
        self.permutation
            .iter()
            .position(|&n| n == self.index)
            .unwrap_or(self.index)
    }
    fn at(&self, position: usize) -> usize {
        self.permutation.get(position).copied().unwrap_or(position)
    }
    fn after(&self, cursor: usize) -> usize {
        if cursor + 1 >= self.entries.len().saturating_sub(self.deferred) {
            return self.entries.len();
        }
        self.at(cursor + 1)
    }
    fn next(&self) -> usize {
        self.after(self.cursor())
    }
    // Preserve the complete occurrence permutation for editing and restoring.
    // Keep repeated catalog IDs after the automatic playback boundary.
    fn apply_duplicates(&mut self, remix: bool) {
        self.deferred = 0;
        if !self.avoid_duplicates || self.order != Order::Shuffle || self.entries.is_empty() {
            return;
        }
        let first = self.cursor() + 1;
        let mut seen = std::collections::HashSet::new();
        let mut repeats = Vec::new();
        let mut end = 0;
        for pos in 0..self.permutation.len() {
            let index = self.permutation[pos];
            if seen.insert(&self.entries[index].0) || pos < first {
                self.permutation[end] = index;
                end += 1;
            } else {
                repeats.push(index);
            }
        }
        self.deferred = repeats.len();
        self.permutation[end..].copy_from_slice(&repeats);
        if remix {
            use std::hash::BuildHasher;
            let seed = std::collections::hash_map::RandomState::new();
            for i in (first + 1..end).rev() {
                let j = first + seed.hash_one(i) as usize % (i + 1 - first);
                self.permutation.swap(i, j);
            }
        }
    }
    fn reorder(&mut self, order: Order) {
        use std::hash::BuildHasher;
        self.order = order;
        self.deferred = 0;
        self.permutation.clear();
        if order == Order::Normal || self.entries.is_empty() {
            return;
        }
        let seed = std::collections::hash_map::RandomState::new();
        self.permutation.extend(0..self.entries.len());
        self.permutation.swap(0, self.index);
        for i in (2..self.entries.len()).rev() {
            let j = 1 + seed.hash_one(i) as usize % i;
            self.permutation.swap(i, j);
        }
        self.apply_duplicates(true);
    }
    fn after_jump(&mut self, previous: usize) {
        let target = self.cursor();
        if target > previous {
            self.permutation[previous + 1..=target].rotate_right(1);
        }
        self.apply_duplicates(false);
    }
    fn edit(&mut self, from: usize, to: Option<usize>) {
        let item = self.entries.remove(from);
        if let Some(to) = to {
            self.entries.insert(to, item);
        }
        self.permutation.retain_mut(|i| {
            if *i == from {
                if let Some(to) = to {
                    *i = to;
                    return true;
                }
                return false;
            }
            if *i > from {
                *i -= 1
            }
            if to.is_some_and(|to| *i >= to) {
                *i += 1
            }
            true
        });
    }
}
type Track = Decoder<std::io::BufReader<File>>;
type Audio = Box<dyn Source + Send>;
type Slot = Arc<Mutex<Option<Audio>>>;

struct Pending {
    slot: Slot,
    preload_at: Duration,
}

// A VBR decoder can overestimate the remaining music by more than our
// lookahead. Use the earlier estimate only to schedule opening the next
// file. The renderer still plays the current track to its actual end.
fn preload_time(
    catalog: &Catalog,
    id: &str,
    decoded: Option<Duration>,
    offset: Duration,
) -> Duration {
    let scanned = catalog
        .songs
        .iter()
        .find(|song| song["id"] == id)
        .and_then(|song| song["duration"].as_u64())
        .map(Duration::from_secs);
    let duration = decoded.or(scanned).unwrap_or_default();
    duration
        .min(scanned.unwrap_or(duration))
        .saturating_sub(offset)
        .saturating_sub(LOOKAHEAD)
}

// Vorbis may start with a packet containing no PCM. A zero-length span
// stops Rodio's rate converter before it asks the decoder for the first
// sample. Let the decoder advance to audio (or actual EOF) instead.
struct Decoded(Track);

impl Iterator for Decoded {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        self.0.next()
    }
}

impl Source for Decoded {
    fn current_span_len(&self) -> Option<usize> {
        self.0.current_span_len().filter(|len| *len > 0)
    }
    fn channels(&self) -> u16 {
        self.0.channels()
    }
    fn sample_rate(&self) -> u32 {
        self.0.sample_rate()
    }
    fn total_duration(&self) -> Option<Duration> {
        self.0.total_duration()
    }
}

// A mixer span can straddle two sources. Normalize before appending so the
// first frames of a new format never use the previous track's conversion.
fn for_device(source: Audio, channels: u16, rate: u32) -> Audio {
    if source.channels() == channels && source.sample_rate() == rate {
        source
    } else {
        Box::new(rodio::source::UniformSourceIterator::new(
            source, channels, rate,
        ))
    }
}

// Rodio drains successive sources in the same render buffer. Claim the decoder
// only at the first sample, so an edit can still revoke a queued occurrence.
struct Prepared {
    slot: Slot,
    playing: Option<Audio>,
    channels: u16,
    rate: u32,
}

impl Iterator for Prepared {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        if self.playing.is_none() {
            self.playing = self.slot.lock().unwrap().take();
        }
        self.playing.as_mut()?.next()
    }
}

impl Source for Prepared {
    fn current_span_len(&self) -> Option<usize> {
        self.playing.as_ref().and_then(Source::current_span_len)
    }
    fn channels(&self) -> u16 {
        self.channels
    }
    fn sample_rate(&self) -> u32 {
        self.rate
    }
    fn total_duration(&self) -> Option<Duration> {
        None
    }
}

struct Owner {
    listen: u64,
    queue: Queue,
    output: Option<OutputStream>,
    simulated: bool,
    sink: Option<Sink>,
    pending: Option<Pending>,
    preload_at: Option<Duration>,
    offset: Duration,
    catalog: Arc<Catalog>,
    db: rusqlite::Connection,
    revision: u64,
    blocked: Option<String>,
    queue_dirty: bool,
    error: String,
}

impl Player {
    pub fn spawn(
        path: &Path,
        simulated: bool,
        mut library: tokio::sync::watch::Receiver<Arc<Catalog>>,
    ) -> store::Result<Self> {
        let db = store::player_db(path)?;
        #[cfg(any(target_os = "macos", feature = "desktop"))]
        if path == Path::new(":memory:") {
            db.execute_batch("CREATE TABLE player(id INTEGER PRIMARY KEY,state TEXT NOT NULL)")?;
        }
        let saved: Option<String> = db
            .query_row("SELECT state FROM player WHERE id=1", [], |row| row.get(0))
            .optional()?;
        let mut queue: Queue = match saved {
            Some(data) => serde_json::from_str(&data)?,
            None => Queue {
                volume: MAX_VOLUME,
                ..Queue::default()
            },
        };
        // Old databases contain the complete state in player. Small changes
        // live on their own SQLite page until the next structural queue edit.
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS playback_cursor(
            id INTEGER PRIMARY KEY, position INTEGER NOT NULL, volume INTEGER NOT NULL)",
        )?;
        if let Some((index, volume)) = db
            .query_row(
                "SELECT position, volume FROM playback_cursor WHERE id=1",
                [],
                |row| Ok((row.get::<_, usize>(0)?, row.get::<_, u8>(1)?)),
            )
            .optional()?
        {
            queue.index = index.min(queue.entries.len().saturating_sub(1));
            queue.volume = volume.min(MAX_VOLUME);
        }
        // A browser may stay open across service restarts. A new process
        // must not acknowledge the previous process's cached queue revision.
        let revision = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_micros() as u64;
        let (tx, rx) = mpsc::sync_channel::<Message>(BUFFER);
        #[cfg(unix)]
        let status = std::env::var_os("KEPT_COPY_SOCKET").and_then(|path| {
            copy_status::listen(Path::new(&path))
                .map_err(|e| {
                    eprintln!("Copy status unavailable: {e}");
                })
                .ok()
        });
        let active = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let flag = active.clone();
        thread::Builder::new()
            .name("kept-audio".into())
            .spawn(move || {
                let mut owner = Owner {
                    listen:revision,
                    queue,
                    db,
                    simulated,
                    output: None,
                    sink: None,
                    pending: None,
                    preload_at: None,
                    offset: Duration::ZERO,
                    catalog: library.borrow_and_update().clone(),
                    revision,
                    blocked: None,
                    queue_dirty: false,
                    error: String::new(),
                };
                loop {
                    let wait = if owner.sink.is_some() {
                        TICK
                    } else {
                        Duration::from_secs(1)
                    };
                    let message = rx.recv_timeout(wait);
                    let refresh = library.has_changed().unwrap_or(false);
                    let edit = matches!(&message, Ok((cmd,_)) if matches!(cmd["name"].as_str(), Some("move" | "remove" | "order" | "random")));
                    owner.sync_pending(refresh || edit);
                    if refresh {
                        let next = library.borrow_and_update().clone();
                        // A rescan may change the file map without changing the
                        // queue payload. Always adopt the new playback paths.
                        if next.songs != owner.catalog.songs {
                            owner.revision += 1;
                        }
                        owner.catalog = next;
                    }
                    #[cfg(all(target_os = "linux", target_arch = "arm"))]
                    if owner.output.as_ref().is_some_and(OutputStream::failed) {
                        owner.pending = None;
                        owner.sink = None;
                        owner.output = None;
                        owner.error = "Audio device stopped. Press play to retry.".into();
                    }
                    if owner.sink.as_ref().is_some_and(Sink::empty) {
                        owner.sync_pending(false);
                        owner.sink = None;
                        let next = owner.queue.next();
                        if next < owner.queue.entries.len()
                            && let Err(e) = owner.advance(next)
                        {
                            owner.error = e.into()
                        }
                        if owner.sink.is_none() {
                            owner.output = None
                        }
                        owner.persist();
                    }
                    match message {
                        Ok((cmd, reply)) => {
                            if cmd["name"] != "state" {
                                owner.error.clear();
                                let result = owner.command(&cmd);
                                if result.is_ok() && edit {
                                    owner.blocked = None;
                                }
                                #[cfg(all(target_os = "linux", target_arch = "arm"))]
                                if let (Some(output), Some(sink)) = (&mut owner.output, &owner.sink) {
                                    output.set_paused(sink.is_paused());
                                }
                                if let Err(e) = result {
                                    // A rejected seek belongs to its caller. The decoder
                                    // may already be playing the following occurrence.
                                    if cmd["name"] == "seek" {
                                        let mut state = owner.response(&cmd);
                                        state["error"] = json!(e);
                                        let _ = reply.send(state);
                                        continue;
                                    }
                                    owner.error = e.into()
                                } else if !matches!(
                                    cmd["name"].as_str(),
                                    Some("seek" | "pause" | "toggle" | "play-current")
                                ) {
                                    owner.persist()
                                }
                            }
                            let _ = reply.send(owner.response(&cmd));
                        }
                        Err(mpsc::RecvTimeoutError::Disconnected) => break,
                        Err(mpsc::RecvTimeoutError::Timeout) => {}
                    }
                    let playing = owner.sink.as_ref().is_some_and(|s| !s.is_paused());
                    flag.store(playing,std::sync::atomic::Ordering::Release);
                    #[cfg(unix)]
                    if let Some(status) = &status {
                        status.store(playing, std::sync::atomic::Ordering::Release);
                    }
                    owner.prepare_next();
                }
            })?;
        Ok(Self(tx, active))
    }
    pub fn playing(&self) -> bool {
        self.1.load(std::sync::atomic::Ordering::Acquire)
    }
    pub async fn request(&self, cmd: Value) -> Option<Value> {
        let (tx, rx) = oneshot::channel();
        self.0.try_send((cmd, tx)).ok()?;
        rx.await.ok()
    }
}

impl Owner {
    fn persist(&mut self) {
        if self.save_state().is_err() {
            self.error = "Could not save queue".into();
        }
    }

    fn save_state(&mut self) -> store::Result<()> {
        if self.queue_dirty {
            let tx = self.db.transaction()?;
            tx.execute(
                "INSERT OR REPLACE INTO player VALUES(1,?)",
                [serde_json::to_string(&self.queue)?],
            )?;
            tx.execute("DELETE FROM playback_cursor WHERE id=1", [])?;
            tx.commit()?;
            self.queue_dirty = false;
        } else {
            self.db.execute(
                "INSERT INTO playback_cursor VALUES(1,?,?)
                 ON CONFLICT(id) DO UPDATE SET position=excluded.position, volume=excluded.volume
                 WHERE position<>excluded.position OR volume<>excluded.volume",
                rusqlite::params![self.queue.index, self.queue.volume],
            )?;
        }
        Ok(())
    }

    fn sync_pending(&mut self, revoke: bool) {
        let Some(pending) = &self.pending else { return };
        let mut ready = pending.slot.lock().unwrap();
        if ready.is_some() && !revoke {
            return;
        }
        let cancelled = ready.take();
        drop(ready);
        self.preload_at = Some(pending.preload_at);
        self.pending = None;
        if cancelled.is_none() {
            self.listen += 1;
            self.queue.index = self.queue.next();
            self.offset = Duration::ZERO;
            self.persist();
        } else {
            self.preload_at = Some(Duration::ZERO);
        }
    }

    fn format(&self) -> (u16, u32) {
        let Some(output) = &self.output else {
            return (TEST_CHANNELS, TEST_RATE);
        };
        #[cfg(all(target_os = "linux", target_arch = "arm"))]
        return output.format();
        #[cfg(not(all(target_os = "linux", target_arch = "arm")))]
        (
            output.config().channel_count(),
            output.config().sample_rate(),
        )
    }

    fn prepare_next(&mut self) {
        let (Some(sink), Some(at)) = (&self.sink, self.preload_at) else {
            return;
        };
        let Some((id, _)) = self.queue.entries.get(self.queue.next()) else {
            return;
        };
        if sink.is_paused() || sink.get_pos() < at {
            return;
        }
        // On failure let the existing end-of-track path retry and report the
        // error only after the current track has finished.
        self.preload_at = None;
        if let Ok(source) = self.decode(id, Duration::ZERO) {
            let preload_at =
                preload_time(&self.catalog, id, source.total_duration(), Duration::ZERO);
            let (channels, rate) = self.format();
            let source = for_device(source, channels, rate);
            let slot = Arc::new(Mutex::new(Some(source)));
            sink.append(Prepared {
                slot: slot.clone(),
                playing: None,
                channels,
                rate,
            });
            self.pending = Some(Pending { slot, preload_at });
        }
    }

    fn decode(&self, id: &str, offset: Duration) -> Result<Audio, &'static str> {
        let path = self.catalog.files.get(id).ok_or("Track unavailable")?;
        if path.canonicalize().as_ref().ok() != Some(path) {
            return Err("Track unavailable");
        }
        let file = File::open(path).map_err(|_| "Track unavailable")?;
        #[cfg(any(target_os = "macos", feature = "desktop"))]
        if let Some(expected) = self.catalog.versions.get(id)
            && !file
                .metadata()
                .is_ok_and(|m| crate::desktop::version(&m) == *expected)
        {
            return Err("File changed. Rescan the library before playing this track.");
        }
        #[cfg(feature = "opus")]
        if path.extension().is_some_and(|ext| {
            ["opus", "ogg", "oga"]
                .iter()
                .any(|name| ext.eq_ignore_ascii_case(name))
        }) {
            use std::os::unix::fs::FileExt;
            let mut header = [0; 8];
            if file.read_exact_at(&mut header, 28).is_ok() && &header == b"OpusHead" {
                return opus::Opus::open(file, offset)
                    .map(|s| Box::new(s) as Audio)
                    .ok_or("Unable to decode Opus");
            }
        }
        let mut source = Decoder::try_from(file).map_err(|_| "Unable to decode track")?;
        // Sink::try_seek runs decoder work on the output callback. Prepare the
        // replacement here so PCM can keep draining the old source meanwhile.
        if !offset.is_zero() {
            source.try_seek(offset).map_err(|_| "Seek failed")?;
        }
        Ok(Box::new(Decoded(source)))
    }

    fn load(&mut self, id: &str, offset: Duration) -> Result<Sink, &'static str> {
        let source = self.decode(id, offset)?;
        let preload_at = preload_time(&self.catalog, id, source.total_duration(), offset);
        let sink = if self.simulated {
            // Exercise the real decoder and Sink controls without an audio device.
            let (sink, output) = Sink::new();
            sink.pause();
            sink.append(for_device(source, TEST_CHANNELS, TEST_RATE));
            thread::spawn(move || {
                let mut stream =
                    rodio::source::UniformSourceIterator::new(output, TEST_CHANNELS, TEST_RATE);
                let samples =
                    (TEST_RATE as f64 * TICK.as_secs_f64()) as usize * usize::from(TEST_CHANNELS);
                let mut deadline = Instant::now();
                loop {
                    if stream.by_ref().take(samples).count() < samples {
                        break;
                    }
                    deadline += TICK;
                    thread::sleep(deadline.saturating_duration_since(Instant::now()));
                }
            });
            sink
        } else {
            if self.output.is_none() {
                self.output =
                    Some(open_output().map_err(|_| "No audio output. Check your audio device.")?);
            }
            #[cfg(all(target_os = "linux", target_arch = "arm"))]
            let sink = self.output.as_mut().unwrap().connect();
            #[cfg(not(all(target_os = "linux", target_arch = "arm")))]
            let sink = Sink::connect_new(self.output.as_ref().unwrap().mixer());
            sink.pause();
            let (channels, rate) = self.format();
            sink.append(for_device(source, channels, rate));
            sink
        };
        sink.set_volume(f32::from(self.queue.volume) / f32::from(MAX_VOLUME));
        self.blocked = None;
        self.pending = None;
        self.preload_at = Some(preload_at);
        self.offset = offset;
        Ok(sink)
    }
    fn advance(&mut self, index: usize) -> Outcome {
        let result = self.start(index);
        if result.is_err() {
            self.blocked = self.queue.entries.get(index).map(|entry| entry.1.clone());
        }
        result
    }
    fn start(&mut self, index: usize) -> Outcome {
        let id = self
            .queue
            .entries
            .get(index)
            .ok_or("No track at that position")?
            .0
            .clone();
        let sink = self.load(&id, Duration::ZERO)?;
        self.sink = Some(sink);
        self.queue.index = index;
        self.listen += 1;
        self.sink.as_ref().unwrap().play();
        Ok(())
    }
    fn position(&self, cmd: &Value, key: &str) -> Result<usize, &'static str> {
        self.queue
            .entries
            .iter()
            .position(|(_, entry)| cmd[key] == *entry)
            .ok_or("Queue changed")
    }
    // Only the contiguous local portion of the desktop queue crosses this boundary.
    // Occurrence IDs distinguish repeated assets and survive edits to the mixed queue.
    #[cfg(any(target_os = "macos", feature = "desktop"))]
    fn local_run(&mut self, cmd: &Value, follow: bool) -> Outcome {
        let mut entries: Vec<(String, String)> =
            serde_json::from_value(cmd["entries"].clone()).map_err(|_| "Invalid local run")?;
        let first = entries.first().ok_or("Empty local run")?;
        if entries.len() > MAX_ITEMS || entries.iter().any(|(_, entry)| entry.is_empty()) {
            return Err("Invalid local run");
        }
        if !follow && !self.catalog.files.contains_key(&first.0) {
            return Err("Selection changed");
        }
        // A rescan can retire an upcoming asset. Preserve the playing
        // occurrence and stop preloading at the gap, leaving the decision to Kept.
        let length = entries
            .iter()
            .enumerate()
            .skip(1)
            .find(|(_, (id, _))| !self.catalog.files.contains_key(id))
            .map_or(entries.len(), |(i, _)| i);
        entries.truncate(length);
        let first = &entries[0];
        if follow {
            // The decoder may already have consumed the prepared source. Never
            // replace the audible occurrence with an edit for its predecessor.
            if self.queue.entries.get(self.queue.index) != Some(first) {
                return Ok(());
            }
            // Extending a run must not discard an already prepared, unchanged successor.
            let revoke = self.queue.entries.get(self.queue.next()) != entries.get(1);
            self.sync_pending(revoke);
            if self.queue.entries.get(self.queue.index) != Some(first) {
                return Ok(());
            }
        } else {
            let volume = cmd["volume"]
                .as_u64()
                .filter(|v| *v <= u64::from(MAX_VOLUME))
                .ok_or("Invalid volume")? as u8;
            let sink = self.load(&first.0, Self::start_offset(cmd)?)?;
            self.queue.volume = volume;
            sink.set_volume(f32::from(volume) / f32::from(MAX_VOLUME));
            self.listen += 1;
            self.sink = Some(sink);
            self.sink.as_ref().unwrap().play();
        }
        self.queue.entries = entries;
        self.queue.index = 0;
        self.queue.reorder(Order::Normal);
        self.revision += 1;
        self.queue_dirty = true;
        Ok(())
    }

    fn start_offset(cmd: &Value) -> Result<Duration, &'static str> {
        const MAX_OFFSET_SECONDS: f64 = 604_800.0;
        let Some(value) = cmd.get("offset") else {
            return Ok(Duration::ZERO);
        };
        let seconds = value
            .as_f64()
            .filter(|s| (0.0..=MAX_OFFSET_SECONDS).contains(s))
            .ok_or("Invalid start time")?;
        Duration::try_from_secs_f64(seconds).map_err(|_| "Invalid start time")
    }

    fn command(&mut self, cmd: &Value) -> Outcome {
        let name = cmd["name"].as_str().ok_or("Missing command")?;
        let current = self.queue.index;
        match name {
            #[cfg(any(target_os = "macos", feature = "desktop"))]
            "run" | "follow" => self.local_run(cmd, name == "follow")?,
            #[cfg(any(target_os = "macos", feature = "desktop"))]
            "resume" => self.sink.as_ref().ok_or("Playback finished")?.play(),
            "pause" => {
                if let Some(s) = &self.sink {
                    s.pause()
                }
            }
            "toggle" | "play-current" => {
                if let Some(s) = &self.sink {
                    if s.is_paused() {
                        s.play()
                    } else if name == "toggle" {
                        s.pause()
                    }
                } else {
                    self.start(current)?
                }
            }
            "order" if cmd["order"] != "random" => {
                let order = match cmd["order"].as_str() {
                    Some("normal") => Order::Normal,
                    Some("shuffle") => Order::Shuffle,
                    _ => return Err("Unknown playback order"),
                };
                let avoid = cmd["avoidDuplicates"]
                    .as_bool()
                    .unwrap_or(self.queue.avoid_duplicates);
                if self.queue.order != order || avoid != self.queue.avoid_duplicates {
                    self.queue.avoid_duplicates = avoid;
                    if self.queue.order == order {
                        self.queue.apply_duplicates(true);
                    } else {
                        self.queue.reorder(order);
                    }
                    self.revision += 1;
                    self.queue_dirty = true;
                }
            }
            "next" => {
                let next = self
                    .blocked
                    .as_ref()
                    .and_then(|id| self.queue.entries.iter().position(|entry| &entry.1 == id))
                    .map(|index| {
                        self.queue
                            .permutation
                            .iter()
                            .position(|i| *i == index)
                            .unwrap_or(index)
                    })
                    .filter(|cursor| *cursor > self.queue.cursor())
                    .map_or_else(|| self.queue.next(), |cursor| self.queue.after(cursor));
                self.advance(next)?;
            }
            "prev" => self.start(self.queue.at(self.queue.cursor().saturating_sub(1)))?,
            "jump" => {
                let previous = self.queue.cursor();
                self.start(self.position(cmd, "entryId")?)?;
                if self.queue.avoid_duplicates && self.queue.order == Order::Shuffle {
                    self.queue.after_jump(previous);
                    self.revision += 1;
                    self.queue_dirty = true;
                }
            }
            "volume" => {
                let volume = cmd["value"]
                    .as_u64()
                    .filter(|v| *v <= u64::from(MAX_VOLUME))
                    .ok_or("Invalid volume")? as u8;
                if let Some(s) = &self.sink {
                    s.set_volume(f32::from(volume) / f32::from(MAX_VOLUME))
                }
                self.queue.volume = volume;
            }
            "seek" => {
                if self.position(cmd, "entryId")? != current {
                    return Err("Track changed");
                }
                let fraction = cmd["value"]
                    .as_f64()
                    .filter(|v| (0.0..=1.0).contains(v))
                    .ok_or("Invalid seek")?;
                let seconds = self
                    .song()
                    .and_then(|s| s["duration"].as_f64())
                    .ok_or("Unknown duration")?;
                let paused = self
                    .sink
                    .as_ref()
                    .ok_or("Start playback first")?
                    .is_paused();
                let id = self.queue.entries[current].0.clone();
                let offset = Duration::from_secs_f64(fraction * seconds);
                let sink = self.load(&id, offset)?;
                self.sink = Some(sink);
                if !paused {
                    self.sink.as_ref().unwrap().play();
                }
            }
            "move" | "remove" => {
                let from = self.position(cmd, "entryId")?;
                let active = self.queue.entries[current].1.clone();
                let cursor = self.queue.cursor();
                let to = if name == "move" {
                    Some(self.position(cmd, "targetId")?)
                } else {
                    None
                };
                let has_successor = self.queue.next() < self.queue.entries.len();
                self.queue.edit(from, to);
                self.revision += 1;
                self.queue_dirty = true;
                if let Some(i) = self.queue.entries.iter().position(|(_, id)| id == &active) {
                    self.queue.index = i
                } else {
                    let playing = self.sink.take().is_some_and(|s| !s.is_paused());
                    self.queue.index = self.queue.at(if has_successor {
                        cursor
                    } else {
                        cursor.saturating_sub(1)
                    });
                    if playing
                        && has_successor
                        && let Err(e) = self.start(self.queue.index)
                    {
                        self.error = e.into();
                    }
                    if self.sink.is_none() {
                        self.output = None
                    }
                }
                self.queue.apply_duplicates(false);
            }
            "replace" | "append" | "random" | "order" => {
                let random = matches!(name, "random" | "order");
                let ids = cmd["ids"].as_array().ok_or("Missing selection")?;
                let append = name == "append";
                let mut songs = Vec::new();
                let mut albums = std::collections::HashMap::<&str, Vec<&str>>::new();
                for s in &self.catalog.songs {
                    albums
                        .entry(s["albumId"].as_str().unwrap())
                        .or_default()
                        .push(s["id"].as_str().unwrap());
                }
                let selected = cmd["index"].as_u64().unwrap_or_default() as usize;
                if !append && !random && selected >= ids.len() {
                    return Err("Invalid selection");
                }
                let mut start = 0;
                let mut selected_index = 0;
                if ids.len() > MAX_ITEMS && !append && !random {
                    start = selected;
                }
                for (i, v) in ids.iter().enumerate().skip(start) {
                    let before = songs.len();
                    if i == selected {
                        selected_index = before;
                    }
                    let id = v.as_str().ok_or("Invalid selection")?;
                    if let Some(group) = albums.get(id) {
                        if let Some(position) = cmd["samples"].get(i).and_then(Value::as_f64) {
                            let index = (position * group.len() as f64) as usize;
                            songs.push(*group.get(index).ok_or("Invalid sample")?);
                        } else {
                            songs.extend_from_slice(group)
                        }
                    } else if let Some(list) = self.catalog.playlists.iter().find(|p| p["id"] == id)
                    {
                        songs.extend(
                            list["ids"]
                                .as_array()
                                .into_iter()
                                .flatten()
                                .filter_map(Value::as_str)
                                .filter(|id| self.catalog.files.contains_key(*id)),
                        );
                    } else if id.starts_with("artist-") || id.starts_with("artist:") {
                        for album in &self.catalog.albums {
                            if album["artist"].as_str().is_some_and(|name| {
                                id.strip_prefix("artist:").map_or_else(
                                    || crate::catalog::artist_id(name) == id,
                                    |n| n == name,
                                )
                            }) && let Some(group) =
                                album["id"].as_str().and_then(|key| albums.get(key))
                            {
                                songs.extend_from_slice(group)
                            }
                        }
                    } else if self.catalog.files.contains_key(id) {
                        songs.push(id)
                    }
                    if songs.len() == before && (append || (!random && i == selected)) {
                        return Err("Selection changed");
                    }
                    if append && songs.len() + self.queue.entries.len() > MAX_ITEMS {
                        return Err("Queue too large");
                    }
                    if songs.len() >= MAX_ITEMS && !append {
                        if !random && i < selected {
                            songs.clear();
                            continue;
                        }
                        songs.truncate(MAX_ITEMS);
                        break;
                    }
                }
                if songs.is_empty() {
                    return Err("Empty selection");
                }
                let mut entries = Vec::new();
                for id in songs {
                    self.queue.serial += 1;
                    entries.push((id.to_owned(), self.queue.serial.to_string()));
                }
                if append {
                    if self.queue.order != Order::Normal {
                        self.queue.permutation.extend(
                            self.queue.entries.len()..self.queue.entries.len() + entries.len(),
                        );
                    }
                    self.queue.entries.extend(entries);
                    self.queue.apply_duplicates(false);
                } else {
                    use std::hash::BuildHasher;
                    let shuffle_view =
                        self.queue.order == Order::Shuffle && cmd["playView"] == true;
                    let index = if random || shuffle_view {
                        std::collections::hash_map::RandomState::new().hash_one(self.queue.serial)
                            as usize
                            % entries.len()
                    } else {
                        selected_index
                    };
                    // Enter Random without cutting off the current decoder.
                    if name == "order" && !self.queue.entries.is_empty() {
                        let current = self.queue.entries[current].clone();
                        if let Some(i) = entries.iter().position(|e| e.0 == current.0) {
                            entries.remove(i);
                        }
                        entries.insert(0, current);
                        entries.truncate(MAX_ITEMS);
                        self.queue.entries = entries;
                        self.queue.index = 0;
                        self.queue.reorder(Order::Random);
                        self.revision += 1;
                        self.queue_dirty = true;
                        return Ok(());
                    }
                    let sink = self.load(
                        &entries.get(index).ok_or("Invalid selection")?.0,
                        Self::start_offset(cmd)?,
                    )?;
                    self.listen += 1;
                    self.queue.entries = entries;
                    self.queue.index = index;
                    let order = if random {
                        Order::Random
                    } else if let Some(mode) = cmd.get("order") {
                        serde_json::from_value(mode.clone()).unwrap_or_default()
                    } else if self.queue.order == Order::Shuffle {
                        Order::Shuffle
                    } else {
                        Order::Normal
                    };
                    self.queue.reorder(order);
                    if order == Order::Shuffle
                        && let Some(sequence) = cmd.get("permutation")
                        && let Ok(numbers) = serde_json::from_value::<Vec<usize>>(sequence.clone())
                    {
                        let mut sorted = numbers.clone();
                        sorted.sort_unstable();
                        if sorted.iter().copied().eq(0..self.queue.entries.len()) {
                            self.queue.permutation = numbers;
                            self.queue.apply_duplicates(false);
                        }
                    }
                    self.sink = Some(sink);
                    self.sink.as_ref().unwrap().play();
                }
                self.revision += 1;
                self.queue_dirty = true;
            }
            _ => return Err("This playback mode is unavailable on the native player"),
        }
        Ok(())
    }
    fn song(&self) -> Option<&Value> {
        let id = &self.queue.entries.get(self.queue.index)?.0;
        self.catalog.songs.iter().find(|s| s["id"] == *id)
    }
    fn response(&self, cmd: &Value) -> Value {
        #[cfg(any(target_os = "macos", feature = "desktop"))]
        if cmd["mixed"] == true {
            let mut state = self.state(Some(self.revision));
            state["entryId"] = json!(self.queue.entries.get(self.queue.index).map(|e| &e.1));
            state["ended"] = json!(self.sink.is_none());
            return state;
        }
        self.state(cmd["revision"].as_u64())
    }

    fn state(&self, revision: Option<u64>) -> Value {
        let mut data = json!({
            "playing":self.sink.as_ref().is_some_and(|s|!s.is_paused()),
            "time":self.sink.as_ref().map(|s|(self.offset + s.get_pos()).as_secs_f64()).unwrap_or_default(),
            "index":if self.queue.entries.is_empty(){-1}else{self.queue.index as i64},
            "avoidDuplicates":self.queue.avoid_duplicates,"listen":self.listen,"order":self.queue.order,"revision":self.revision,"volume":self.queue.volume,"error":self.error
        });
        if revision != Some(self.revision) {
            data["permutation"] = json!(&self.queue.permutation);
            let songs: std::collections::HashMap<_, _> = self
                .catalog
                .songs
                .iter()
                .map(|s| (s["id"].as_str().unwrap(), s))
                .collect();
            data["queue"] = Value::Array(
                self.queue
                    .entries
                    .iter()
                    .map(|(id, entry)| {
                        let mut song = songs.get(id.as_str()).map(|s| (*s).clone()).unwrap_or_else(
                            || json!({"id":id,"title":"Unavailable","missing":true}),
                        );
                        song["entryId"] = json!(entry);
                        song
                    })
                    .collect(),
            );
        }
        data
    }
}

#[cfg(not(all(target_os = "linux", target_arch = "arm")))]
fn open_output() -> Result<OutputStream, rodio::StreamError> {
    OutputStreamBuilder::open_default_stream()
}

#[cfg(all(target_os = "linux", target_arch = "arm"))]
fn open_output() -> Result<OutputStream, Box<dyn std::error::Error>> {
    OutputStream::open()
}

#[cfg(test)]
mod tests {
    use super::*;
    use rodio::buffer::SamplesBuffer;

    #[test]
    fn preloads_before_the_earlier_end_even_after_seeking() {
        let catalog = Catalog {
            songs: vec![
                json!({"id":"first", "duration":60}),
                json!({"id":"next", "duration":30}),
            ],
            ..Catalog::default()
        };
        let seconds = Duration::from_secs;
        let at = |decoded, offset| preload_time(&catalog, "next", decoded, seconds(offset));
        assert_eq!(at(Some(seconds(45)), 0), seconds(30) - LOOKAHEAD);
        assert_eq!(at(Some(seconds(45)), 20), seconds(10) - LOOKAHEAD);
        assert_eq!(at(Some(seconds(45)), 29), Duration::ZERO);
        assert_eq!(at(Some(seconds(20)), 0), seconds(20) - LOOKAHEAD);
        assert_eq!(at(None, 0), seconds(30) - LOOKAHEAD);
    }

    fn queued(samples: Vec<f32>) -> Prepared {
        Prepared {
            slot: Arc::new(Mutex::new(Some(Box::new(SamplesBuffer::new(
                TEST_CHANNELS,
                TEST_RATE,
                samples,
            ))))),
            playing: None,
            channels: TEST_CHANNELS,
            rate: TEST_RATE,
        }
    }

    #[cfg(any(target_os = "macos", feature = "desktop"))]
    #[test]
    fn mixed_edits_preserve_the_next_decoder_until_its_occurrence_changes() {
        let first = ("tone".to_owned(), "first".to_owned());
        let again = ("tone".to_owned(), "again".to_owned());
        let prepared = queued(vec![0.25, -0.25]);
        let mut owner = Owner {
            queue: Queue {
                entries: vec![first.clone(), again.clone()],
                ..Queue::default()
            },
            catalog: Arc::new(Catalog {
                files: [("tone".into(), Path::new("synthetic").into())].into(),
                ..Catalog::default()
            }),
            pending: Some(Pending {
                slot: prepared.slot.clone(),
                preload_at: Duration::ZERO,
            }),
            simulated: true,
            listen: 1,
            output: None,
            sink: None,
            preload_at: None,
            offset: Duration::ZERO,
            db: rusqlite::Connection::open_in_memory().unwrap(),
            revision: 1,
            blocked: None,
            queue_dirty: false,
            error: String::new(),
        };
        let other = ("tone".to_owned(), "other".to_owned());
        owner
            .local_run(&json!({"entries":[first, again, other]}), true)
            .unwrap();
        assert!(prepared.slot.lock().unwrap().is_some());
        // A stale edit for another occurrence of the very same asset is ignored.
        owner.local_run(&json!({"entries":[again]}), true).unwrap();
        assert_eq!(owner.queue.entries.len(), 3);
        assert!(prepared.slot.lock().unwrap().is_some());
        owner
            .local_run(&json!({"entries":[first, other]}), true)
            .unwrap();
        assert!(prepared.slot.lock().unwrap().is_none());
        assert_eq!(owner.queue.entries[1], other);
        assert_eq!(owner.listen, 1);
        owner
            .local_run(&json!({"entries":[first, ["gone","removed"],other]}), true)
            .unwrap();
        assert_eq!(owner.queue.entries, vec![first]);
    }

    #[test]
    fn handoff_renders_adjacent_frames_and_skips_revoked_audio() {
        let (sink, output) = Sink::new();
        let revoked = queued(vec![1.0, 1.0]);
        let cancel = revoked.slot.clone();
        let next = queued(vec![0.25, -0.25]);
        let ready = next.slot.clone();
        sink.append(SamplesBuffer::new(
            TEST_CHANNELS,
            TEST_RATE,
            vec![0.5, -0.5],
        ));
        sink.append(revoked);
        sink.append(next);
        cancel.lock().unwrap().take();
        let mut frames = output.take(4);
        assert_eq!(frames.next(), Some(0.5));
        assert_eq!(frames.next(), Some(-0.5));
        assert!(ready.lock().unwrap().is_some());
        assert_eq!(frames.next(), Some(0.25));
        assert!(ready.lock().unwrap().is_none());
        assert_eq!(frames.next(), Some(-0.25));
    }
}

#[test]
fn shuffle_keeps_duplicate_occurrences_distinct_across_edits_and_restore() {
    let mut q = Queue {
        entries: vec![
            ("a".into(), "1".into()),
            ("b".into(), "2".into()),
            ("a".into(), "3".into()),
        ],
        index: 2,
        ..Queue::default()
    };
    q.reorder(Order::Shuffle);
    assert_eq!(q.cursor(), 0);
    let next = q.entries[q.next()].1.clone();
    q.edit(2, Some(0));
    q.index = 0;
    assert_eq!(q.entries[q.next()].1, next);
    q.index = q.next();
    let mut q: Queue = serde_json::from_str(&serde_json::to_string(&q).unwrap()).unwrap();
    assert_eq!(q.entries[q.at(q.cursor() - 1)].1, "3");
    q.edit(q.next(), None);
    assert_eq!(q.permutation.len(), 2);
}

#[test]
fn unique_shuffle_keeps_current_and_restores_duplicates_on_request() {
    let mut q = Queue {
        entries: ["one", "two", "one", "three", "two"]
            .iter()
            .enumerate()
            .map(|(i, name)| (name.to_string(), i.to_string()))
            .collect(),
        index: 2,
        avoid_duplicates: true,
        ..Queue::default()
    };
    q.reorder(Order::Shuffle);
    assert_eq!(q.at(0), 2);
    let mut played = std::collections::HashSet::new();
    while q.index < q.entries.len() {
        assert!(played.insert(q.entries[q.index].0.clone()));
        let next = q.next();
        if next == q.entries.len() {
            break;
        }
        q.index = next;
    }
    assert_eq!(played.len(), 3);
    let mut q: Queue = serde_json::from_str(&serde_json::to_string(&q).unwrap()).unwrap();
    assert_eq!(q.next(), q.entries.len());
    q.avoid_duplicates = false;
    q.apply_duplicates(false);
    assert!(q.next() < q.entries.len());
}

#[test]
fn unique_jump_preserves_the_visited_prefix_and_defers_repeats() {
    let mut queue = Queue {
        entries: ["one", "two", "three", "four", "two"]
            .iter()
            .enumerate()
            .map(|(i, name)| (name.to_string(), i.to_string()))
            .collect(),
        order: Order::Shuffle,
        avoid_duplicates: true,
        permutation: (0..5).collect(),
        index: 3,
        ..Queue::default()
    };
    queue.after_jump(1);
    assert_eq!(queue.permutation, vec![0, 1, 3, 2, 4]);
    assert_eq!(queue.next(), 2);
    queue.index = 2;
    assert_eq!(queue.next(), queue.entries.len());
}
