// CPAL 0.16 can loop on POLLERR without preparing the Pi headphone PCM
// after an underrun. Write directly so ALSA can recover the same stream.
use alsa::{
    Direction, ValueOr,
    pcm::{Access, Format, HwParams, PCM},
};
use rodio::{
    Sink,
    mixer::{self, Mixer, MixerSource},
    queue::SourcesQueueOutput,
};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread::{self, JoinHandle},
};

const AUDIO_NICE: i32 = -10;
const CHANNELS: usize = 2;
const RATE: u32 = 44100;
const FRAMES_PER_WRITE: usize = 1024;
const BUFFER: usize = FRAMES_PER_WRITE * 8;
const MAX_RETRIES: usize = 3;

#[derive(Default)]
struct Control {
    paused: AtomicBool,
    stop: AtomicBool,
}

pub struct OutputStream {
    mixer: Mixer,
    rate: u32,
    control: Arc<Control>,
    waiting: Option<SourcesQueueOutput>,
    worker: Option<JoinHandle<()>>,
}

impl OutputStream {
    pub fn open() -> Result<Self, Box<dyn std::error::Error>> {
        let pcm = PCM::new("default", Direction::Playback, false)?;
        let rate = {
            let hw = HwParams::any(&pcm)?;
            hw.set_access(Access::RWInterleaved)?;
            hw.set_format(Format::s16())?;
            hw.set_channels(CHANNELS as u32)?;
            let rate = hw.set_rate_near(RATE, ValueOr::Nearest)?;
            hw.set_period_size_near(FRAMES_PER_WRITE as _, ValueOr::Nearest)?;
            hw.set_buffer_size_near(BUFFER as _)?;
            pcm.hw_params(&hw)?;
            let sw = pcm.sw_params_current()?;
            sw.set_start_threshold(pcm.hw_params_current()?.get_buffer_size()?)?;
            pcm.sw_params(&sw)?;
            rate
        };
        let (mixer, source) = mixer::mixer(CHANNELS as u16, rate);
        let control = Arc::new(Control::default());
        let state = control.clone();
        let worker = thread::Builder::new()
            .name("kept-pcm".into())
            .spawn(move || {
                // Linux applies PRIO_PROCESS with id zero to this calling thread.
                // SAFETY: setpriority takes scalar arguments only. Unprivileged
                // installations without LimitNICE can still play at normal priority.
                if unsafe { libc::setpriority(libc::PRIO_PROCESS, 0, AUDIO_NICE) } != 0 {
                    eprintln!("Pi PCM using normal scheduling priority");
                }
                if let Err(e) = render(&pcm, source, &state) {
                    eprintln!("Pi audio stopped: {e}");
                }
            })?;
        Ok(Self {
            mixer,
            rate,
            control,
            waiting: None,
            worker: Some(worker),
        })
    }

    pub fn format(&self) -> (u16, u32) {
        (CHANNELS as u16, self.rate)
    }

    pub fn connect(&mut self) -> Sink {
        // A parked mixer cannot retire superseded sinks. Keep only the latest
        // paused seek off the mixer until the owner actually starts it.
        if self.control.paused.load(Ordering::Acquire) {
            let (sink, queue) = Sink::new();
            self.waiting = Some(queue);
            sink
        } else {
            Sink::connect_new(&self.mixer)
        }
    }

    pub fn set_paused(&mut self, paused: bool) {
        if !paused && let Some(queue) = self.waiting.take() {
            self.mixer.add(queue);
        }
        if self.control.paused.swap(paused, Ordering::AcqRel) && !paused {
            self.worker.as_ref().unwrap().thread().unpark();
        }
    }

    pub fn failed(&self) -> bool {
        self.worker.as_ref().is_some_and(JoinHandle::is_finished)
    }
}

impl Drop for OutputStream {
    fn drop(&mut self) {
        self.control.stop.store(true, Ordering::Release);
        if let Some(worker) = self.worker.take() {
            worker.thread().unpark();
            let _ = worker.join();
        }
    }
}

fn render(
    pcm: &PCM,
    mut source: MixerSource,
    control: &Control,
) -> Result<(), Box<dyn std::error::Error>> {
    let io = pcm.io_i16()?;
    let mut samples = [0i16; FRAMES_PER_WRITE * CHANNELS];
    let mut retries = 0;
    while !control.stop.load(Ordering::Acquire) {
        if control.paused.load(Ordering::Acquire) {
            // Finish already-rendered frames, then stop the hardware clock.
            // Keep the handle configured so resume needs no device reopen.
            pcm.drain()?;
            // Leave ALSA prepared, not in the driver's post-drain state.
            pcm.prepare()?;
            while control.paused.load(Ordering::Acquire) {
                if control.stop.load(Ordering::Acquire) {
                    return Ok(());
                }
                thread::park();
            }
            continue;
        }
        for sample in &mut samples {
            *sample = (source.next().unwrap_or_default() * f32::from(i16::MAX)) as i16;
        }
        let mut pending = &samples[..];
        while !pending.is_empty() {
            match io.writei(pending) {
                Ok(0) => return Err("PCM made no progress".into()),
                Ok(frames) => {
                    pending = &pending[frames * CHANNELS..];
                    retries = 0;
                }
                Err(err) if retries < MAX_RETRIES => {
                    retries += 1;
                    pcm.try_recover(err, true)?;
                    eprintln!("Pi audio recovered after interrupted write");
                }
                Err(err) => return Err(err.into()),
            }
        }
    }
    pcm.drain()?;
    Ok(())
}
