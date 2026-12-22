// Ogg Opus mapping family 0. Keep just one packet of PCM, including on seek.
// The default Rodio/Symphonia decoder handles Vorbis but not Opus.
use ogg::reading::PacketReader;
use opus_decoder::OpusDecoder;
use rodio::Source;
use std::{fs::File, io::BufReader, time::Duration};

const RATE: u32 = 48_000;
const PREROLL: u64 = 3840; // 80 ms at the Opus clock rate
const HEADER_LEN: usize = 19;
const GAIN_SCALE: f32 = 20.0 * 256.0;

pub struct Opus {
    packets: PacketReader<BufReader<File>>,
    decoder: OpusDecoder,
    serial: u32,
    channels: u16,
    gain: f32,
    pcm: Vec<f32>,
    cursor: usize,
    end: usize,
    frame: u64,
    start: u64,
    finished: bool,
}

impl Opus {
    pub fn open(file: File, offset: Duration) -> Option<Self> {
        let mut packets = PacketReader::new(BufReader::new(file));
        let header = packets.read_packet_expected().ok()?;
        let data = &header.data;
        if data.len() < HEADER_LEN || !data.starts_with(b"OpusHead") || data[18] != 0 {
            return None;
        }
        let channels = u16::from(data[9]);
        let skip = u16::from_le_bytes([data[10], data[11]]);
        let gain = i16::from_le_bytes([data[16], data[17]]);
        let serial = header.stream_serial();
        let tags = packets.read_packet_expected().ok()?;
        if tags.stream_serial() != serial || !tags.data.starts_with(b"OpusTags") {
            return None;
        }
        let decoder = OpusDecoder::new(RATE, channels.into()).ok()?;
        let capacity = decoder.max_frame_size_per_channel() * usize::from(channels);
        let mut source = Self {
            packets,
            decoder,
            serial,
            channels,
            gain: 10_f32.powf(f32::from(gain) / GAIN_SCALE),
            pcm: vec![0.0; capacity],
            cursor: 0,
            end: 0,
            frame: 0,
            start: ((offset.as_secs_f64() * f64::from(RATE)) as u64)
                .saturating_add(u64::from(skip)),
            finished: false,
        };
        // A rounded duration can seek just past the final granule. A
        // valid, exhausted stream should let the queue advance normally.
        source.fill()?;
        Some(source)
    }

    fn fill(&mut self) -> Option<()> {
        while self.cursor == self.end && !self.finished {
            let packet = self.packets.read_packet_expected().ok()?;
            if packet.stream_serial() != self.serial || packet.data.is_empty() {
                return None;
            }
            let granule = packet.absgp_page();
            self.finished = packet.last_in_stream();
            if granule < self.start.saturating_sub(PREROLL) {
                if packet.last_in_page() {
                    self.frame = granule;
                }
                continue;
            }
            let frames = self
                .decoder
                .decode_float(&packet.data, &mut self.pcm, false)
                .ok()? as u64;
            let mut end = self.frame.checked_add(frames)?;
            if self.finished {
                end = end.min(granule);
            }
            let count = end.checked_sub(self.frame)?;
            let channels = usize::from(self.channels);
            self.cursor = self.start.saturating_sub(self.frame).min(count) as usize * channels;
            self.end = count as usize * channels;
            self.frame = end;
        }
        Some(())
    }
}

impl Iterator for Opus {
    type Item = f32;

    fn next(&mut self) -> Option<f32> {
        if self.cursor == self.end {
            self.fill()?;
            if self.cursor == self.end {
                return None;
            }
        }
        let sample = self.pcm[self.cursor] * self.gain;
        self.cursor += 1;
        Some(sample)
    }
}

impl Source for Opus {
    fn current_span_len(&self) -> Option<usize> {
        None
    }
    fn channels(&self) -> u16 {
        self.channels
    }
    fn sample_rate(&self) -> u32 {
        RATE
    }
    fn total_duration(&self) -> Option<Duration> {
        None
    }
}
