//! Streaming equivalent of the 8 kHz pulse and spectral-change analysis.
use super::*;
use std::sync::Arc;
const SIZE: usize = 512;
const STEP: usize = SIZE / 2;
const N: usize = 96;
const FPS: f64 = 8000. / STEP as f64;
const SECOND: usize = 31;
type Frame = [f32; N];

pub struct Signals {
    plan: Arc<dyn rustfft::Fft<f32>>,
    hann: [f32; SIZE],
    edges: [usize; N],
    frames: Vec<Frame>,
    tail: Vec<f32>,
}
fn median(x: &mut [f32]) -> f32 {
    x.sort_unstable_by(f32::total_cmp);
    (x[x.len() / 2] + x[(x.len() - 1) / 2]) / 2.
}
fn pulse(flux: &[f32]) -> usize {
    if flux.len() < 125 {
        return 0;
    }
    let mean = flux.iter().sum::<f32>() / flux.len() as f32;
    let corr = |lag: usize| {
        flux.iter()
            .zip(&flux[lag..])
            .map(|(x, y)| (x - mean) * (y - mean))
            .sum::<f32>()
    };
    let power = corr(0);
    if power < 1e-8 {
        return 0;
    }
    let lag = (10..=31)
        .max_by(|&a, &b| corr(a).total_cmp(&corr(b)))
        .unwrap_or(10);
    let (a, b, c) = (corr(lag - 1), corr(lag), corr(lag + 1));
    if b < 0.2 * power {
        return 0;
    }
    let offset = (0.5 * (a - c) / (a - 2. * b + c + 1e-8)).clamp(-0.5, 0.5);
    (60. * FPS / (lag as f64 + offset as f64)).round() as usize
}
fn peaks(x: &[f32], distance: usize, min: f32) -> Vec<usize> {
    let mut candidates: Vec<_> = (1..x.len().saturating_sub(1))
        .filter(|&i| x[i] > x[i - 1] && x[i] >= x[i + 1])
        .collect();
    candidates.sort_by(|&a, &b| x[b].total_cmp(&x[a]));
    let mut out = vec![];
    for i in candidates {
        if out.iter().any(|&j| i.abs_diff(j) < distance) {
            continue;
        }
        let left = x[..i]
            .iter()
            .rev()
            .take_while(|&&v| v <= x[i])
            .copied()
            .fold(x[i], f32::min);
        let right = x[i + 1..]
            .iter()
            .take_while(|&&v| v <= x[i])
            .copied()
            .fold(x[i], f32::min);
        if x[i] - left.max(right) >= min {
            out.push(i)
        }
    }
    out.sort_unstable();
    out
}
impl Signals {
    pub fn new() -> Self {
        Self {
            plan: FftPlanner::new().plan_fft_forward(SIZE),
            hann: std::array::from_fn(|i| {
                (0.5 - 0.5 * (std::f64::consts::TAU * i as f64 / (SIZE - 1) as f64).cos()) as f32
            }),
            edges: std::array::from_fn(|i| {
                i + 160f64.powf(i as f64 / (N - 1) as f64).round() as usize
            }),
            frames: vec![],
            tail: vec![],
        }
    }
    pub fn push(&mut self, pcm: &[f32]) {
        self.tail.extend_from_slice(pcm);
        let mut start = 0;
        while start + SIZE <= self.tail.len() {
            let mut input: [Complex<f32>; SIZE] =
                std::array::from_fn(|i| Complex::new(self.tail[start + i] * self.hann[i], 0.));
            self.plan.process(&mut input);
            self.frames.push(std::array::from_fn(|i| {
                let end = self.edges.get(i + 1).copied().unwrap_or(SIZE / 2 + 1);
                let power = input[self.edges[i]..end]
                    .iter()
                    .map(|z| z.norm_sqr())
                    .sum::<f32>();
                (128. + 8. * (1e-10 + power).ln()).clamp(0., 255.).floor()
            }));
            start += STEP;
        }
        self.tail.drain(..start);
    }
    pub fn finish(self, matrix: &[f32]) -> (Vec<f32>, usize, Vec<usize>) {
        let frames = self.frames;
        let mut bass = vec![];
        let mut tempo = vec![];
        let flux: Vec<f32> = frames
            .windows(2)
            .map(|p| {
                p[1].iter()
                    .zip(p[0])
                    .map(|(a, b)| (a - b).max(0.))
                    .sum::<f32>()
                    / N as f32
            })
            .collect();
        for i in 0..matrix.len() / DIM {
            let at = i as f64 * 10. * FPS;
            let block = frames
                .get(at as usize..((at + 10. * FPS).round_ties_even() as usize).min(frames.len()))
                .unwrap_or_default();
            let mut values: Vec<_> = block
                .iter()
                .map(|f| {
                    f[1..8].iter().copied().fold(0., f32::max) - f[15..65].iter().sum::<f32>() / 50.
                })
                .collect();
            bass.push(if values.is_empty() {
                bass.last().copied().unwrap_or(0.)
            } else {
                median(&mut values)
            });
            let start = (at - 7. * FPS).round() as usize;
            let end = ((at + 17. * FPS).round() as usize).min(flux.len());
            let bpm = pulse(flux.get(start..end).unwrap_or_default());
            if bpm > 0 {
                tempo.push(bpm as f32)
            }
        }
        let bpm = if tempo.is_empty() {
            0
        } else {
            median(&mut tempo).round_ties_even() as usize
        };
        let summary: Vec<Frame> = frames
            .chunks(SECOND)
            .map(|s| std::array::from_fn(|k| s.iter().map(|f| f[k]).sum::<f32>() / s.len() as f32))
            .collect();
        let mut changes = vec![0.; summary.len()];
        for i in 4..summary.len().saturating_sub(4) {
            changes[i] = (0..N)
                .map(|k| {
                    (0..4)
                        .map(|j| (summary[i + j][k] - summary[i + j - 4][k]) / 4.)
                        .sum::<f32>()
                        .powi(2)
                })
                .sum::<f32>()
                .sqrt();
        }
        let mut sorted = changes.clone();
        sorted.sort_by(f32::total_cmp);
        let threshold = sorted
            .get(sorted.len() * 4 / 5)
            .copied()
            .unwrap_or_default()
            * 0.55;
        let cues = peaks(&changes, 12, threshold.max(1.));
        let novelty: Vec<_> = matrix
            .chunks_exact(DIM)
            .zip(matrix.chunks_exact(DIM).skip(1))
            .map(|(a, b)| 1. - a.iter().zip(b).map(|(x, y)| x * y).sum::<f32>())
            .collect();
        let points = peaks(&novelty, 2, 0.05)
            .into_iter()
            .map(|i| {
                let t = (i + 1) * 10;
                cues.iter()
                    .copied()
                    .min_by_key(|v| t.abs_diff(*v))
                    .filter(|&v| t.abs_diff(v) <= 5)
                    .unwrap_or(t)
            })
            .collect();
        (bass, bpm, points)
    }
}
