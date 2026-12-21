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
pub struct Player(mpsc::SyncSender<Message>);

#[derive(Default, Serialize, Deserialize)]
struct Queue {
    entries: Vec<(String, String)>,
    index: usize,
    serial: u64,
    volume: u8,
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
    let duration = decoded.unwrap_or_default();
    let scanned = catalog
        .songs
        .iter()
        .find(|song| song["id"] == id)
        .and_then(|song| song["duration"].as_u64())
        .map(Duration::from_secs);
    duration
        .min(scanned.unwrap_or(duration))
        .saturating_sub(offset)
        .saturating_sub(LOOKAHEAD)
}

// A mixer span can straddle two sources. Normalize before appending so the
// first frames of a new format never use the previous track's conversion.
fn for_device(source: Track, channels: u16, rate: u32) -> Audio {
    if source.channels() == channels && source.sample_rate() == rate {
        Box::new(source)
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
        thread::Builder::new()
            .name("kept-audio".into())
            .spawn(move || {
                let mut owner = Owner {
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
                    let edit = matches!(&message, Ok((cmd,_)) if matches!(cmd["name"].as_str(), Some("move" | "remove")));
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
                        let next = owner.queue.index + 1;
                        if next < owner.queue.entries.len()
                            && let Err(e) = owner.start(next)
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
                                #[cfg(all(target_os = "linux", target_arch = "arm"))]
                                if let (Some(output), Some(sink)) = (&mut owner.output, &owner.sink) {
                                    output.set_paused(sink.is_paused());
                                }
                                if let Err(e) = result {
                                    owner.error = e.into()
                                } else if !matches!(
                                    cmd["name"].as_str(),
                                    Some("seek" | "pause" | "toggle")
                                ) {
                                    owner.persist()
                                }
                            }
                            let _ = reply.send(owner.state(cmd["revision"].as_u64()));
                        }
                        Err(mpsc::RecvTimeoutError::Disconnected) => break,
                        Err(mpsc::RecvTimeoutError::Timeout) => {}
                    }
                    #[cfg(unix)]
                    if let Some(status) = &status {
                        let playing = owner.sink.as_ref().is_some_and(|s| !s.is_paused());
                        status.store(playing, std::sync::atomic::Ordering::Release);
                    }
                    owner.prepare_next();
                }
            })?;
        Ok(Self(tx))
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
            self.queue.index += 1;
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
        let Some((id, _)) = self.queue.entries.get(self.queue.index + 1) else {
            return;
        };
        if sink.is_paused() || sink.get_pos() < at {
            return;
        }
        // On failure let the existing end-of-track path retry and report the
        // error only after the current track has finished.
        self.preload_at = None;
        if let Ok(source) = self.decode(id) {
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

    fn decode(&self, id: &str) -> Result<Track, &'static str> {
        let path = self.catalog.files.get(id).ok_or("Track unavailable")?;
        if path.canonicalize().as_ref().ok() != Some(path) {
            return Err("Track unavailable");
        }
        let file = File::open(path).map_err(|_| "Track unavailable")?;
        #[cfg(target_os = "macos")]
        if let Some(expected) = self.catalog.versions.get(id)
            && !file
                .metadata()
                .is_ok_and(|m| crate::desktop::version(&m) == *expected)
        {
            return Err("File changed. Rescan the library before playing this track.");
        }
        Decoder::try_from(file).map_err(|_| "Unable to decode track")
    }

    fn load(&mut self, id: &str, offset: Duration) -> Result<Sink, &'static str> {
        let mut source = self.decode(id)?;
        let preload_at = preload_time(&self.catalog, id, source.total_duration(), offset);
        // Sink::try_seek runs decoder work on the output callback. Prepare the
        // replacement here so PCM can keep draining the old source meanwhile.
        if !offset.is_zero() {
            source.try_seek(offset).map_err(|_| "Seek failed")?;
        }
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
                    Some(open_output().map_err(|_| "No audio output. Check the Pi audio device.")?);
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
        self.pending = None;
        self.preload_at = Some(preload_at);
        self.offset = offset;
        Ok(sink)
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
    fn command(&mut self, cmd: &Value) -> Outcome {
        let name = cmd["name"].as_str().ok_or("Missing command")?;
        let current = self.queue.index;
        match name {
            "pause" => {
                if let Some(s) = &self.sink {
                    s.pause()
                }
            }
            "toggle" => {
                if let Some(s) = &self.sink {
                    if s.is_paused() { s.play() } else { s.pause() }
                } else {
                    self.start(current)?
                }
            }
            "next" => self.start(current + 1)?,
            "prev" => self.start(current.saturating_sub(1))?,
            "jump" => self.start(self.position(cmd, "entryId")?)?,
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
                if name == "move" {
                    let to = self.position(cmd, "targetId")?;
                    let item = self.queue.entries.remove(from);
                    self.queue.entries.insert(to, item);
                } else {
                    self.queue.entries.remove(from);
                }
                self.revision += 1;
                self.queue_dirty = true;
                if let Some(i) = self.queue.entries.iter().position(|(_, id)| id == &active) {
                    self.queue.index = i
                } else {
                    let playing = self.sink.take().is_some_and(|s| !s.is_paused());
                    self.queue.index = current.min(self.queue.entries.len().saturating_sub(1));
                    if playing
                        && current < self.queue.entries.len()
                        && let Err(e) = self.start(current)
                    {
                        self.error = e.into();
                    }
                    if self.sink.is_none() {
                        self.output = None
                    }
                }
            }
            "replace" | "append" => {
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
                for v in ids {
                    let id = v.as_str().ok_or("Invalid selection")?;
                    if let Some(group) = albums.get(id) {
                        songs.extend_from_slice(group)
                    } else if self.catalog.files.contains_key(id) {
                        songs.push(id)
                    } else {
                        return Err("Selection changed");
                    }
                    if songs.len() + if append { self.queue.entries.len() } else { 0 } > MAX_ITEMS {
                        return Err("Queue too large");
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
                    self.queue.entries.extend(entries)
                } else {
                    let index = cmd["index"].as_u64().unwrap_or_default() as usize;
                    let sink = self.load(
                        &entries.get(index).ok_or("Invalid selection")?.0,
                        Duration::ZERO,
                    )?;
                    self.queue.entries = entries;
                    self.queue.index = index;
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
    fn state(&self, revision: Option<u64>) -> Value {
        let mut data = json!({
            "playing":self.sink.as_ref().is_some_and(|s|!s.is_paused()),
            "time":self.sink.as_ref().map(|s|(self.offset + s.get_pos()).as_secs_f64()).unwrap_or_default(),
            "index":if self.queue.entries.is_empty(){-1}else{self.queue.index as i64},
            "revision":self.revision,"volume":self.queue.volume,"error":self.error
        });
        if revision != Some(self.revision) {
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
        assert_eq!(at(None, 0), Duration::ZERO);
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
