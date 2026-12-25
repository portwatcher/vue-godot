//! Sent sound: from the samples of a microphone to Opus packets.

use crate::audio::RATE;
use ropus::{Application, Bitrate, Channels, Encoder, InbandFec};
use std::time::Instant;

/// What a microphone can have. From a rate of 1 a short block would become hours of sound.
const RATES: std::ops::RangeInclusive<u32> = 8_000..=384_000;
const OPUS_RATES: [u32; 5] = [8_000, 12_000, 16_000, 24_000, 48_000];
/// Packets of 20 ms, as browsers send them.
const PACKETS: u32 = 50;
const TICKS: u64 = (RATE / PACKETS) as u64;
/// Blocks come unevenly. A longer gap means that the microphone was off, and the RTP time has to show it.
const GAP: i64 = RATE as i64 / 5;
/// The clock of the microphone is not the one of this computer. The two may move apart by this part of the time.
const DRIFT: usize = 100;
const MAX_PACKET: usize = 1275;

pub struct Packet {
    /// The RTP time.
    pub ticks: u64,
    pub data: Vec<u8>,
    /// How loud it is, from -127 to 0 dB.
    pub level: i8,
}

struct Voice {
    encoder: Encoder,
    /// The rate of the samples that come in.
    from: u32,
    to: u32,
    waiting: Vec<i16>,
    /// For a rate that Opus does not know: the place between two samples, and the last sample.
    place: f64,
    last: i16,
}

#[derive(Default)]
pub struct Microphone {
    voice: Option<Voice>,
    start: Option<Instant>,
    ticks: u64,
    /// How far the two clocks are apart since the start.
    drift: i64,
}

impl Voice {
    fn new(from: u32) -> Option<Voice> {
        let to = if OPUS_RATES.contains(&from) { from } else { RATE };
        let encoder = Encoder::builder(to, Channels::Mono, Application::Voip)
            .bitrate(Bitrate::Bits(32_000))
            .complexity(5)
            .inband_fec(InbandFec::Enabled)
            .packet_loss_perc(10)
            .build()
            .ok()?;
        Some(Voice { encoder, from, to, waiting: vec![], place: 0.0, last: 0 })
    }

    fn add(&mut self, samples: &[i16]) {
        if self.from == self.to {
            self.waiting.extend_from_slice(samples);
            return;
        }
        let step = f64::from(self.from) / f64::from(self.to);
        for &sample in samples {
            while self.place < 1.0 {
                self.waiting.push((f64::from(self.last) * (1.0 - self.place) + f64::from(sample) * self.place) as i16);
                self.place += step;
            }
            self.place -= 1.0;
            self.last = sample;
        }
    }
}

fn level(samples: &[i16]) -> i8 {
    let power: f64 = samples.iter().map(|&sample| (f64::from(sample) / 32768.0).powi(2)).sum::<f64>() / samples.len() as f64;
    (10.0 * power.log10()).clamp(-127.0, 0.0) as i8
}

impl Microphone {
    /// Takes a block of mono samples and gives the packets that are full.
    pub fn push(&mut self, samples: &[i16], rate: u32, now: Instant) -> Vec<Packet> {
        if !RATES.contains(&rate) {
            return vec![];
        }
        if self.voice.as_ref().is_none_or(|voice| voice.from != rate) {
            self.voice = Voice::new(rate);
        }
        let Some(voice) = &mut self.voice else { return vec![] };
        let start = *self.start.get_or_insert(now);
        let passed = ((now - start).as_micros() * u128::from(RATE) / 1_000_000) as i64 - self.drift;
        let ahead = passed - self.ticks as i64;
        if ahead > GAP {
            self.ticks = passed as u64;
            voice.waiting.clear();
        } else {
            let most = (samples.len() * RATE as usize / rate as usize / DRIFT) as i64;
            self.drift += ahead.clamp(-most, most);
        }
        voice.add(samples);
        let size = (voice.to / PACKETS) as usize;
        let full = voice.waiting.len() / size * size;
        let mut packets = vec![];
        for part in voice.waiting[..full].chunks_exact(size) {
            let mut data = vec![0; MAX_PACKET];
            if let Ok(length) = voice.encoder.encode(part, &mut data) {
                data.truncate(length);
                packets.push(Packet { ticks: self.ticks, data, level: level(part) });
            }
            self.ticks += TICKS;
        }
        voice.waiting.drain(..full);
        packets
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn tone(rate: u32, count: usize) -> Vec<i16> {
        (0..count).map(|n| ((n as f64 * 440.0 * std::f64::consts::TAU / f64::from(rate)).sin() * 8000.0) as i16).collect()
    }

    #[test]
    fn every_rate_makes_the_same_packets() {
        for rate in [16_000, 44_100, 48_000] {
            let mut microphone = Microphone::default();
            let (mut now, mut packets) = (Instant::now(), vec![]);
            // One second in blocks of 10 ms.
            for block in tone(rate, rate as usize).chunks(rate as usize / 100) {
                packets.extend(microphone.push(block, rate, now));
                now += Duration::from_millis(10);
            }
            assert!((49..=50).contains(&packets.len()), "{rate}: {}", packets.len());
            assert!(packets.iter().enumerate().all(|(n, packet)| packet.ticks == n as u64 * 960));
            assert!((-16..=-14).contains(&packets[20].level), "{rate}: {}", packets[20].level);
        }
    }

    #[test]
    fn not_the_rate_of_a_microphone() {
        for rate in [0, 1, 7_999, 384_001] {
            assert!(Microphone::default().push(&tone(48_000, 4800), rate, Instant::now()).is_empty(), "{rate}");
        }
        assert_eq!(Microphone::default().push(&tone(384_000, 38_400), 384_000, Instant::now()).len(), 5);
    }

    #[test]
    fn a_pause_moves_the_time() {
        let mut microphone = Microphone::default();
        let now = Instant::now();
        assert_eq!(microphone.push(&tone(48_000, 960), 48_000, now).len(), 1);
        let later = microphone.push(&tone(48_000, 960), 48_000, now + Duration::from_secs(2));
        assert_eq!(later[0].ticks, 96_000);
    }

    #[test]
    fn the_clock_of_a_device_is_wrong() {
        let block = tone(8_000, 800);
        for wrong in [-1e-3, 1e-3] {
            let (mut microphone, start) = (Microphone::default(), Instant::now());
            let mut ticks = vec![];
            // Ten minutes in blocks of 100 ms.
            for n in 0..6_000 {
                let now = start + Duration::from_secs_f64(f64::from(n) * 0.1 * (1.0 + wrong));
                ticks.extend(microphone.push(&block, 8_000, now).iter().map(|packet| packet.ticks));
            }
            assert_eq!(ticks.len(), 30_000);
            let jump = ticks.windows(2).position(|pair| pair[1] - pair[0] != TICKS);
            assert_eq!(jump, None, "{wrong}");
            // It is still seen when the microphone is off.
            let later = microphone.push(&block, 8_000, start + Duration::from_secs(700));
            assert!(later[0].ticks - ticks[29_999] > 90 * 48_000);
        }
    }
}
