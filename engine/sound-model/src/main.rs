//! Optional CPU encoder. Only the engine supplies the path, never a network client.
//! One bounded request per process so weights are released on memory-constrained hosts.
mod index;
mod signals;
use ort::{session::Session, value::Tensor};
use rustfft::{FftPlanner, num_complex::Complex};
use serde_json::Value;
use std::{
    env, fs,
    io::{self, Write},
    path::Path,
    process::Command,
};
use tokenizers::{Tokenizer, TruncationParams};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
const RATE: usize = 48000;
const WINDOW: usize = RATE * 10;
const LOOKBACK: f64 = 15.;
const FFT: usize = 1024;
const HOP: usize = 480;
const BANDS: usize = 64;
const FRAMES: usize = WINDOW / HOP + 1;
const DIM: usize = 512;

const QUERY_THREADS: usize = 2;

fn session(path: &Path) -> Result<Session> {
    session_with_threads(path, QUERY_THREADS)
}
fn session_with_threads(path: &Path, threads: usize) -> Result<Session> {
    Ok(Session::builder()?
        .with_intra_threads(threads)?
        .with_inter_threads(1)?
        .commit_from_file(path)?)
}

fn text(dir: &Path, phrase: &str) -> Result<Vec<f32>> {
    let mut tokenizer = Tokenizer::from_file(dir.join("tokenizer.json"))?;
    tokenizer.with_truncation(Some(TruncationParams {
        max_length: 256,
        ..Default::default()
    }))?;
    let encoded = tokenizer.encode(phrase, true)?;
    let ids = encoded
        .get_ids()
        .iter()
        .map(|x| i64::from(*x))
        .collect::<Vec<_>>();
    let shape = [1, ids.len()];
    let mask = vec![1i64; ids.len()];
    let mut model = session(&dir.join("text.onnx"))?;
    let outputs = model.run(ort::inputs![
        Tensor::from_array((shape, ids))?,
        Tensor::from_array((shape, mask))?
    ])?;
    Ok(outputs[0].try_extract_tensor::<f32>()?.1.to_vec())
}

fn floats(data: &[u8]) -> Vec<f32> {
    data.chunks_exact(4)
        .map(|v| f32::from_le_bytes(v.try_into().unwrap()))
        .collect()
}

// CLAP unfused uses a centered periodic Hann window with reflected edges.
// Keep bin order and precision. Each FFT bin contributes to very few mel bands.
struct MelBank(Vec<(usize, usize, f64)>);
impl MelBank {
    fn new(weights: &[f32]) -> Self {
        Self(
            weights
                .iter()
                .enumerate()
                .filter(|(_, w)| **w != 0.)
                .map(|(i, w)| (i / BANDS, i % BANDS, f64::from(*w)))
                .collect(),
        )
    }
}
fn features(samples: &[f32], mel: &MelBank) -> Vec<f32> {
    let fft = FftPlanner::<f64>::new().plan_fft_forward(FFT);
    let mut frame = vec![Complex::default(); FFT];
    let hann: Vec<_> = (0..FFT)
        .map(|i| 0.5 - 0.5 * (std::f64::consts::TAU * i as f64 / FFT as f64).cos())
        .collect();
    let mut out = Vec::with_capacity(FRAMES * BANDS);
    for center in (0..=WINDOW).step_by(HOP) {
        for (j, v) in frame.iter_mut().enumerate() {
            let i = (center + j).abs_diff(FFT / 2);
            let i = if i >= WINDOW { 2 * WINDOW - 2 - i } else { i };
            *v = Complex::new(f64::from(samples[i % samples.len()]) * hann[j], 0.);
        }
        fft.process(&mut frame);
        let mut bands = [0f64; BANDS];
        for &(bin, band, weight) in &mel.0 {
            bands[band] += frame[bin].norm_sqr() * weight;
        }
        out.extend(bands.map(|v| (10. * v.max(1e-10).log10()) as f32));
    }
    out
}

fn reference(dir: &Path, file: &str, end: f64) -> Result<Vec<f32>> {
    let start = (end - LOOKBACK).max(0.);
    let result = Command::new(env::var_os("KEPT_FFMPEG").unwrap_or_else(|| "ffmpeg".into()))
        .args([
            "-nostdin",
            "-v",
            "error",
            "-threads",
            "1",
            "-protocol_whitelist",
            "file,pipe",
            "-ss",
            &start.to_string(),
            "-i",
            file,
            "-t",
            &(end - start).to_string(),
            "-map",
            "0:a:0",
            "-vn",
            "-ac",
            "1",
            "-ar",
            &RATE.to_string(),
            "-f",
            "f32le",
            "pipe:1",
        ])
        .output()?;
    if !result.status.success() || result.stdout.is_empty() {
        return Err("Audio unavailable".into());
    }
    let mut pcm = floats(&result.stdout);
    pcm.truncate(((end * RATE as f64).round() - (start * RATE as f64).round()) as usize);
    if pcm.is_empty() {
        return Err("Empty recording".into());
    }
    let mel = floats(&fs::read(dir.join("mel.bin"))?);
    if mel.len() != (FFT / 2 + 1) * BANDS {
        return Err("Invalid filters".into());
    }
    let mel = MelBank::new(&mel);
    let mut model = session(&dir.join("audio.onnx"))?;
    let mut encode = |samples: &[f32]| -> Result<Vec<f32>> {
        let input = Tensor::from_array(([1, 1, FRAMES, BANDS], features(samples, &mel)))?;
        let outputs = model.run(ort::inputs![input])?;
        Ok(outputs[0].try_extract_tensor::<f32>()?.1.to_vec())
    };
    let mut v = encode(&pcm[..pcm.len().min(WINDOW)])?;
    if pcm.len() > WINDOW {
        for (x, y) in v.iter_mut().zip(encode(&pcm[pcm.len() - WINDOW..])?) {
            *x = (*x + y) / 2.;
        }
    }
    Ok(v)
}
fn main() -> Result<()> {
    let path = env::var_os("KEPT_SOUND_MODELS").ok_or("Missing model directory")?;
    let dir = Path::new(&path);
    if env::args().nth(1).as_deref() == Some("--index") {
        return index::run(dir);
    }
    let q: Value = serde_json::from_reader(io::stdin())?;
    let v = if let Some(phrase) = q["text"].as_str() {
        text(dir, phrase)?
    } else {
        reference(
            dir,
            q["file"].as_str().ok_or("Missing path")?,
            q["end"].as_f64().filter(|x| *x > 0.).ok_or("Invalid end")?,
        )?
    };
    if v.len() != DIM || !v.iter().all(|x| x.is_finite()) {
        return Err("Invalid model response".into());
    }
    io::stdout().write_all(&v.into_iter().flat_map(f32::to_le_bytes).collect::<Vec<_>>())?;
    Ok(())
}
