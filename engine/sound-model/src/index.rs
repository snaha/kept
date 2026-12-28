//! Low-priority local indexer. Only the engine can supply catalog paths.
use super::*;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::{
    io::{BufRead, Read},
    process::Stdio,
    time::SystemTime,
};

const RATE_LOW: usize = 8000;
const METER: usize = RATE / 10;
const BATCH: usize = 32;
const MAX_WINDOWS: usize = 8640;
const AXES: usize = 3;

fn median(values: &[f64]) -> f64 {
    let mut x = values.to_vec();
    x.sort_unstable_by(f64::total_cmp);
    (x[x.len() / 2] + x[(x.len() - 1) / 2]) / 2.
}
fn standard(x: &[f64]) -> Vec<f64> {
    let m = median(x);
    let z: Vec<_> = x.iter().map(|v| v - m).collect();
    let scale = (1.4826 * median(&z.iter().map(|v| v.abs()).collect::<Vec<_>>())).max(1e-8);
    z.iter().map(|v| v / scale).collect()
}
fn dot(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}
fn bytes(x: &[f32]) -> Vec<u8> {
    x.iter().flat_map(|v| v.to_le_bytes()).collect()
}

// Stream one ten-second window at a time. Never ask the decoder to open a URL.
fn decode(path: &Path, rate: usize, mut consume: impl FnMut(&[f32]) -> Result<()>) -> Result<()> {
    let mut child = Command::new(env::var_os("KEPT_FFMPEG").ok_or("Missing decoder")?)
        .args([
            "-nostdin",
            "-v",
            "error",
            "-threads",
            "1",
            "-protocol_whitelist",
            "file,pipe",
            "-i",
        ])
        .arg(path)
        .args([
            "-map",
            "0:a:0",
            "-vn",
            "-ac",
            "1",
            "-ar",
            &rate.to_string(),
            "-f",
            "f32le",
            "pipe:1",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let result = (|| -> Result<()> {
        let mut out = child.stdout.take().ok_or("Decoder pipe")?;
        let limit = (rate * 10 * 4) as u64;
        let mut data = Vec::with_capacity(limit as usize);
        for _ in 0..=MAX_WINDOWS {
            data.clear();
            if out.by_ref().take(limit).read_to_end(&mut data)? == 0 {
                return Ok(());
            }
            if data.len() % 4 != 0 {
                return Err("Incomplete sample".into());
            }
            let x = floats(&data);
            if !x.iter().all(|v| v.is_finite()) {
                return Err("Bad audio".into());
            }
            consume(&x)?;
        }
        Err("Recording too long".into())
    })();
    if result.is_err() {
        let _ = child.kill();
    }
    let status = child.wait()?;
    result?;
    if !status.success() {
        return Err("Decode failed".into());
    }
    Ok(())
}

struct Model {
    audio: Option<Session>,
    dir: PathBuf,
    mel: Vec<f32>,
    axes: Vec<Vec<f32>>,
    prompts: Vec<(String, Vec<f32>)>,
}

impl Model {
    fn new(dir: &Path) -> Result<Self> {
        let config: Value = serde_json::from_slice(&fs::read(dir.join("search.json"))?)?;
        let axes: Vec<Vec<f32>> = serde_json::from_value(config["axes"].clone())?;
        let prompts: Vec<(String, Vec<f32>)> = serde_json::from_value(config["prompts"].clone())?;
        let mel = floats(&fs::read(dir.join("mel.bin"))?);
        if axes.len() != AXES
            || prompts.is_empty()
            || axes
                .iter()
                .chain(prompts.iter().map(|p| &p.1))
                .any(|a| a.len() != DIM)
            || mel.len() != (FFT / 2 + 1) * BANDS
        {
            return Err("Invalid model".into());
        }
        Ok(Self {
            audio: None,
            dir: dir.to_owned(),
            mel,
            axes,
            prompts,
        })
    }
    fn analyze(&mut self, db: &Connection, path: &Path, key: &str) -> Result<()> {
        if self.audio.is_none() {
            self.audio = Some(session(&self.dir.join("audio.onnx"))?);
        }
        let model = self.audio.as_mut().ok_or("Missing model")?;
        let mut samples = 0;
        let mut matrix = vec![];
        let mut wave = vec![];
        decode(path, RATE, |pcm| {
            samples += pcm.len();
            for sec in pcm.chunks(RATE) {
                let peak = sec
                    .chunks(METER)
                    .map(|r| r.iter().map(|v| v * v).sum::<f32>() / METER as f32)
                    .fold(0., f32::max);
                wave.push(
                    ((10. * peak.max(1e-10).log10() + 65.) * 100. / 65.)
                        .round()
                        .clamp(0., 100.) as u8,
                );
            }
            let input = Tensor::from_array(([1, 1, FRAMES, BANDS], features(pcm, &self.mel)))?;
            let result = model.run(ort::inputs![input])?;
            let v = result[0].try_extract_tensor::<f32>()?.1;
            if v.len() != DIM || !v.iter().all(|a| a.is_finite()) {
                return Err("Invalid audio output".into());
            }
            matrix.extend_from_slice(v);
            Ok(())
        })?;
        if samples == 0 {
            return Err("Empty recording".into());
        }
        let mut signals = super::signals::Signals::new();
        decode(path, RATE_LOW, |pcm| {
            signals.push(pcm);
            Ok(())
        })?;
        let (bass, bpm, points) = signals.finish(&matrix);
        let mut raw = vec![];
        for (i, row) in matrix.chunks_exact(DIM).enumerate() {
            raw.push([
                dot(row, &self.axes[0]),
                dot(row, &self.axes[1]),
                dot(row, &self.axes[2]),
                bass[i],
            ]);
        }
        let mut scores = vec![];
        for (_, v) in &self.prompts {
            scores.extend(matrix.chunks_exact(DIM).map(|x| dot(x, v)));
        }
        let timeline = json!({"duration":samples as f64/RATE as f64,"wave":wave,"points":points,"apple":false,"bpm":bpm});
        db.execute(
            "INSERT OR REPLACE INTO recording VALUES(?1,?2,?3,?4,?5)",
            params![
                key,
                timeline.to_string(),
                bytes(&matrix),
                serde_json::to_string(&raw)?,
                bytes(&scores)
            ],
        )?;
        Ok(())
    }
}

// Recalibrate against the entire active collection, including unchanged recordings.
// Readers see the previous complete generation until this transaction commits.
fn publish(db: &mut Connection) -> Result<()> {
    let tx = db.transaction()?;
    tx.execute_batch("DELETE FROM binding; INSERT INTO binding SELECT * FROM live;")?;
    let mut rows = vec![];
    let mut raw: Vec<[f64; 4]> = vec![];
    {
        let mut stmt = tx.prepare(
            "SELECT key,raw FROM recording WHERE key IN (SELECT key FROM binding) ORDER BY key",
        )?;
        let mut cursor = stmt.query([])?;
        while let Some(row) = cursor.next()? {
            let v: Vec<[f64; 4]> = serde_json::from_str(row.get_ref(1)?.as_str()?)?;
            let start = raw.len();
            raw.extend(v);
            rows.push((row.get::<_, String>(0)?, start..raw.len()));
        }
    }
    if !raw.is_empty() {
        let axis = |k: usize| standard(&raw.iter().map(|r| r[k]).collect::<Vec<_>>());
        let bass = standard(
            &axis(2)
                .iter()
                .zip(axis(3))
                .map(|(a, b)| a + b)
                .collect::<Vec<_>>(),
        );
        let axes = [axis(0), axis(1), bass];
        for (key, range) in rows {
            let traits: Vec<_> = range
                .map(|i| {
                    axes.each_ref()
                        .map(|z| (50. + 25. * z[i]).round_ties_even().clamp(0., 100.) as u8)
                })
                .collect();
            tx.execute(
                "UPDATE recording SET timeline=json_set(timeline,'$.traits',json(?1)) WHERE key=?2",
                params![serde_json::to_string(&traits)?, key],
            )?;
        }
    }
    tx.execute("UPDATE generation SET revision=revision+1", [])?;
    tx.commit()?;
    Ok(())
}

fn stat(path: &Path) -> Result<(u64, u64)> {
    if !path.is_absolute() || path.canonicalize()? != path {
        return Err("Unapproved source".into());
    }
    let s = path.metadata()?;
    if !s.is_file() {
        return Err("Missing recording".into());
    }
    Ok((
        s.len(),
        s.modified()?
            .duration_since(SystemTime::UNIX_EPOCH)?
            .as_nanos()
            .try_into()?,
    ))
}
fn bind(db: &mut Connection, model: &mut Model, path: &Path) -> Result<bool> {
    let location = format!("{:x}", md5::compute(path.as_os_str().as_encoded_bytes()));
    let (size, time) = stat(path)?;
    if db
        .query_row(
            "SELECT 1 FROM live WHERE location=? AND size=? AND modified=?",
            params![location, size, time],
            |_| Ok(()),
        )
        .optional()?
        .is_some()
    {
        return Ok(false);
    }
    let mut hash = Sha256::new();
    io::copy(&mut fs::File::open(path)?, &mut hash)?;
    let key = format!("{:x}", hash.finalize());
    let known = db
        .query_row("SELECT 1 FROM recording WHERE key=?", [&key], |_| Ok(()))
        .optional()?
        .is_some();
    if !known {
        model.analyze(db, path, &key)?;
    }
    if stat(path)? != (size, time) {
        if !known {
            db.execute("DELETE FROM recording WHERE key=?", [&key])?;
        }
        return Err("Changed file".into());
    }
    db.execute(
        "INSERT OR REPLACE INTO live VALUES(?,?,?,?)",
        params![location, key, size, time],
    )?;
    Ok(true)
}

pub fn run(dir: &Path) -> Result<()> {
    let mut line = String::new();
    io::stdin().lock().read_line(&mut line)?;
    let paths: Vec<PathBuf> = serde_json::from_str(&line)?;
    // The parent owns the lifetime of this process, even on abrupt desktop exit.
    std::thread::spawn(|| {
        let mut b = [0];
        let _ = io::stdin().read(&mut b);
        std::process::exit(0)
    });
    let mut db = Connection::open(env::var_os("KEPT_SOUND_AUTO").ok_or("Missing index")?)?;
    let mut model = Model::new(dir)?;
    db.execute_batch(
        "PRAGMA journal_mode=WAL; PRAGMA trusted_schema=OFF; PRAGMA synchronous=NORMAL;
        CREATE TEMP TABLE live(location TEXT PRIMARY KEY,key TEXT,size INTEGER,modified INTEGER);",
    )?;
    let tx = db.transaction()?;
    tx.execute_batch("CREATE TABLE IF NOT EXISTS binding(location TEXT PRIMARY KEY,key TEXT,size INTEGER,modified INTEGER);
        CREATE TABLE IF NOT EXISTS recording(key TEXT PRIMARY KEY,timeline TEXT,windows BLOB,raw TEXT,scores BLOB);
        CREATE VIEW IF NOT EXISTS quick AS SELECT key,timeline,scores FROM recording;
        CREATE TABLE IF NOT EXISTS prompt(text TEXT PRIMARY KEY,vector BLOB);
        CREATE TABLE IF NOT EXISTS generation(revision INTEGER);
        INSERT INTO generation SELECT 0 WHERE NOT EXISTS(SELECT 1 FROM generation);
        PRAGMA user_version=1;")?;
    for (text, vector) in &model.prompts {
        tx.execute(
            "INSERT OR IGNORE INTO prompt VALUES(?,?)",
            params![text, bytes(vector)],
        )?;
    }
    tx.commit()?;
    let before: i64 = db.query_row("SELECT COUNT(*) FROM binding", [], |row| row.get(0))?;
    let mut changed = 0;
    let mut failed = 0;
    // Keep old, eligible results searchable while work is in flight.
    for path in &paths {
        if let Ok((size, time)) = stat(path) {
            let id = format!("{:x}", md5::compute(path.as_os_str().as_encoded_bytes()));
            db.execute("INSERT OR IGNORE INTO live SELECT * FROM binding WHERE location=? AND size=? AND modified=?",params![id,size,time])?;
        }
    }
    for path in &paths {
        match bind(&mut db, &mut model, path) {
            Ok(true) => {
                changed += 1;
                if changed == 1 || changed % BATCH == 0 {
                    publish(&mut db)?;
                }
            }
            Ok(false) => {}
            Err(_) => {
                failed += 1;
            }
        }
    }
    let count: i64 = db.query_row("SELECT COUNT(*) FROM live", [], |row| row.get(0))?;
    if before != count || changed > 0 {
        publish(&mut db)?;
    }
    db.execute(
        "DELETE FROM recording WHERE key NOT IN (SELECT key FROM binding)",
        [],
    )?;
    if failed > 0 {
        return Err("Some recordings unavailable".into());
    }
    Ok(())
}
