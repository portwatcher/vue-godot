//! Received sound: from the packets of a track to the samples that an audio thread asks for.

use crate::clock::{StreamClock, micros};
use neteq::{AudioFrame, Config, NetEq, RtpHeader, RtpPacketInfo, SdpAudioFormat};
use serde::Serialize;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, TryLockError};
use std::time::Instant;

pub const RATE: u32 = 48_000;
/// The number of the format inside the jitter buffer. The one in the packets does not matter.
const OPUS: u8 = 111;
/// Packets for four seconds. An audio thread that does not come for so long has stopped.
const MAX_PACKETS: usize = 200;
/// The audio thread asks in bursts, for a block of some milliseconds at once.
const BURST: i64 = 2_000;
/// The audio thread does not come, for example because the app stops its scene tree for a time.
const LOST: i64 = 200_000;
/// Blocks do not come evenly. Their times count together over about so long.
const EVEN: i64 = 80_000;
const MAX_DELAY: i32 = 2_000;

struct Packet {
    sequence: u16,
    ticks: i64,
    data: Arc<[u8]>,
}

#[derive(Clone, Copy, Default, Serialize)]
pub struct AudioStats {
    pub samples: u64,
    pub concealed: u64,
    pub concealments: u64,
    /// Seconds that all samples together waited, and their number.
    pub delay: f64,
    pub emitted: u64,
    /// From 0 to 1, of the newest block.
    pub level: f64,
}

/// What the loudspeaker plays, as a line: the place on the line of the sound, less the time.
#[derive(Clone, Copy)]
struct Heard {
    offset: i64,
    at: i64,
}

struct Shared {
    closed: bool,
    playing: bool,
    packets: Vec<Packet>,
    /// The sender counts anew since the last packets that the player has.
    is_new: bool,
    clock: StreamClock,
    heard: Option<Heard>,
    /// From the audio thread to the ear, in microseconds.
    latency: i64,
    /// How long the app and the picture want the sound to wait, in milliseconds.
    app_delay: i32,
    picture_delay: i32,
    stats: AudioStats,
}

/// Belongs to the audio thread.
struct Player {
    buffer: NetEq,
    frame: AudioFrame,
    packets: Vec<Packet>,
    /// The RTP time of the newest sample from the buffer.
    end: Option<i64>,
    /// There was sound, so without a new time the old one goes on.
    runs: bool,
    /// When the audio thread was here.
    pulled: Option<i64>,
    ready: Vec<[f32; 2]>,
    taken: usize,
    delay: i32,
}

impl Player {
    fn new() -> Player {
        let mut buffer = NetEq::builder(Config::default()).build();
        buffer.register_payload_type(OPUS.into(), &SdpAudioFormat::new("opus", RATE as i32, 2));
        Player { buffer, frame: AudioFrame::new(), packets: vec![], end: None, runs: false, pulled: None, ready: vec![], taken: 0, delay: 0 }
    }

    /// The next 10 ms.
    fn decode(&mut self) {
        self.ready.clear();
        self.taken = 0;
        if self.buffer.get_audio(&mut self.frame, None).is_err() || self.frame.num_channels == 0 {
            self.ready.resize(RATE as usize / 100, [0.0; 2]);
            return;
        }
        let channels = self.frame.num_channels;
        let samples = &self.frame.data()[..self.frame.samples_per_channel * channels];
        let value = |sample: i16| f32::from(sample) / 32768.0;
        self.ready.extend(samples.chunks_exact(channels).map(|all| [value(all[0]), value(all[channels.min(2) - 1])]));
        if self.ready.is_empty() {
            // `fill()` goes on until it has enough.
            self.ready.resize(RATE as usize / 100, [0.0; 2]);
        }
        let time = self.buffer.playout_timestamp();
        self.runs |= time.is_some();
        self.end = self.end.map(|near| match time {
            Some(ticks) => near + i64::from(ticks.wrapping_sub(near as u32) as i32),
            // The noise of a sender that sends nothing while nobody speaks.
            None if self.runs => near + self.ready.len() as i64,
            None => near,
        });
    }
}

/// The sound of one track for one player.
pub struct AudioSink {
    player: Mutex<Player>,
    shared: Mutex<Shared>,
}

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Default for AudioSink {
    fn default() -> AudioSink {
        let shared = Shared {
            closed: false,
            playing: false,
            packets: vec![],
            is_new: false,
            clock: StreamClock::new(RATE),
            heard: None,
            latency: 0,
            app_delay: 0,
            picture_delay: 0,
            stats: AudioStats::default(),
        };
        AudioSink { player: Mutex::new(Player::new()), shared: Mutex::new(shared) }
    }
}

impl AudioSink {
    /// Packets count only while someone plays them.
    pub fn play(&self, playing: bool) {
        let mut shared = locked(&self.shared);
        if shared.playing != playing && !(playing && shared.closed) {
            shared.playing = playing;
            shared.packets.clear();
            shared.heard = None;
            drop(shared);
            *locked(&self.player) = Player::new();
        }
    }

    pub fn close(&self) {
        self.play(false);
        locked(&self.shared).closed = true;
    }

    pub fn is_closed(&self) -> bool {
        locked(&self.shared).closed
    }

    pub fn set_latency(&self, seconds: f64) {
        locked(&self.shared).latency = (seconds.clamp(0.0, 2.0) * 1e6) as i64;
    }

    /// `jitterBufferTarget`, in milliseconds.
    pub fn set_delay(&self, delay: i32) {
        locked(&self.shared).app_delay = delay.clamp(0, MAX_DELAY);
    }

    /// The picture is not ready earlier than this after the first packet for its time.
    pub fn wait_for_picture(&self, delay: i32) {
        locked(&self.shared).picture_delay = delay;
    }

    pub fn stats(&self) -> AudioStats {
        locked(&self.shared).stats
    }

    /// `is_new` says that the sender counts anew from this packet on.
    pub fn receive(&self, sequence: u16, ticks: i64, data: Arc<[u8]>, clock: StreamClock, is_new: bool) {
        let mut shared = locked(&self.shared);
        shared.clock = clock;
        if is_new {
            shared.is_new = true;
            shared.packets.clear();
            shared.heard = None;
        }
        if shared.playing {
            if shared.packets.len() >= MAX_PACKETS {
                shared.packets.clear();
            }
            shared.packets.push(Packet { sequence, ticks, data });
        }
    }

    /// Fills `out` with samples at 48 kHz, left and right. Only for the audio thread: it never waits for long.
    pub fn pull(&self, out: &mut [[f32; 2]], now: Instant) {
        // The other side chooses what the jitter buffer and the Opus decoder get. A panic there must not end the app, so
        // the sound begins anew.
        if catch_unwind(AssertUnwindSafe(|| self.fill(out, now))).is_err() {
            out.fill([0.0; 2]);
            *locked(&self.player) = Player::new();
        }
    }

    fn fill(&self, out: &mut [[f32; 2]], now: Instant) {
        out.fill([0.0; 2]);
        let mut guard = match self.player.try_lock() {
            Ok(guard) => guard,
            Err(TryLockError::Poisoned(error)) => error.into_inner(),
            Err(TryLockError::WouldBlock) => return,
        };
        let player = &mut *guard;
        let time = micros(now);
        let is_late = player.pulled.is_some_and(|last| time - last > LOST);
        let delay = {
            let mut shared = locked(&self.shared);
            if !shared.playing {
                return;
            }
            // What is still in the buffer has the times from before, or its time is over.
            if std::mem::take(&mut shared.is_new) || is_late {
                *player = Player::new();
            }
            if is_late {
                shared.packets.clear();
            }
            std::mem::swap(&mut shared.packets, &mut player.packets);
            shared.app_delay.max(shared.picture_delay)
        };
        player.pulled = Some(time);
        if player.delay != delay {
            player.delay = delay;
            player.buffer.set_minimum_delay(delay);
        }
        for packet in player.packets.drain(..) {
            let header = RtpHeader { payload_type: OPUS, sequence_number: packet.sequence, timestamp: packet.ticks as u32, ssrc: 1, ..Default::default() };
            if player.buffer.insert_packet(&header, &packet.data, RtpPacketInfo::new(&header, None)).is_ok() {
                player.end.get_or_insert(packet.ticks);
            }
        }
        let first = player.taken == player.ready.len();
        if first {
            player.decode();
        }
        let begin = player.end.map(|end| end - (player.ready.len() - player.taken) as i64);
        let mut filled = 0;
        while filled < out.len() {
            if player.taken == player.ready.len() {
                player.decode();
            }
            let count = (out.len() - filled).min(player.ready.len() - player.taken);
            out[filled..filled + count].copy_from_slice(&player.ready[player.taken..player.taken + count]);
            player.taken += count;
            filled += count;
        }

        let life = player.buffer.lifetime_statistics();
        let power: f32 = out.iter().map(|sample| sample[0] * sample[0]).sum();
        let mut shared = locked(&self.shared);
        shared.stats = AudioStats {
            samples: life.total_samples_received,
            concealed: life.concealed_samples,
            concealments: life.concealment_events,
            delay: life.jitter_buffer_delay_ms as f64 / 1000.0,
            emitted: life.jitter_buffer_emitted_count,
            level: f64::from(power / out.len().max(1) as f32).sqrt(),
        };
        if let Some(place) = begin.and_then(|begin| shared.clock.place(begin)) {
            let offset = place - time;
            shared.heard = Some(match shared.heard {
                // Later parts of a burst are for later.
                Some(heard) if time - heard.at < BURST => Heard { at: time, ..heard },
                Some(heard) if (heard.offset - offset).abs() < 50_000 => {
                    let passed = time - heard.at;
                    Heard { offset: heard.offset + (offset - heard.offset) * passed / (passed + EVEN), at: time }
                }
                _ => Heard { offset, at: time },
            });
        }
    }

    /// The place of the sound that is at the ear now, and the clock with its line. None while nothing plays.
    pub fn heard(&self, now: i64) -> Option<(i64, StreamClock)> {
        let shared = locked(&self.shared);
        let heard = shared.heard.filter(|heard| now - heard.at < LOST)?;
        Some((now + heard.offset - shared.latency, shared.clock))
    }

    pub fn clock(&self) -> StreamClock {
        locked(&self.shared).clock
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    /// The sender starts again in the middle of a call, with other numbers.
    #[test]
    fn another_start() {
        const START: i64 = 1 << 32;
        let mut encoder = ropus::Encoder::builder(RATE, ropus::Channels::Mono, ropus::Application::Voip).build().unwrap();
        let mut tone = |n: i64| -> Arc<[u8]> {
            let samples: Vec<i16> = (0..960).map(|k| (((n * 960 + k) as f32 / 24.0 * std::f32::consts::TAU).sin() * 12_000.0) as i16).collect();
            let mut data = vec![0; 1500];
            let length = encoder.encode(&samples, &mut data).unwrap();
            data[..length].into()
        };
        let packets: Vec<_> = (0..500).map(&mut tone).collect();
        let seconds = |seconds: i64| (200 * 960) + seconds * i64::from(RATE);
        for (sequence, begin, tells) in
            [(5_000, seconds(-1), true), (5_000, seconds(-3), false), (200, seconds(-3), false), (40_000, seconds(-60), false), (40_000, seconds(60), false), (40_000, seconds(0) + (1 << 31), true)]
        {
            let sink = AudioSink::default();
            sink.play(true);
            let mut now = Instant::now();
            let mut clock = StreamClock::new(RATE);
            let mut quiet = 0;
            for (n, packet) in (0..).zip(&packets) {
                let again = n - 200;
                let (number, ticks) = if again < 0 { (n as u16, n * 960) } else { (sequence + again as u16, begin + again * 960) };
                if again == 0 && tells {
                    // As for packets with another source.
                    clock = StreamClock::new(RATE);
                }
                let is_new = clock.arrived(START + ticks, micros(now));
                sink.receive(number, START + ticks, packet.clone(), clock, is_new);
                for _ in 0..2 {
                    let mut out = [[0.0; 2]; 480];
                    sink.pull(&mut out, now);
                    now += Duration::from_millis(10);
                    let power = out.iter().map(|sample| sample[0] * sample[0]).sum::<f32>() / 480.0;
                    quiet += if again >= 0 && power.sqrt() < 0.15 { 10 } else { 0 };
                }
            }
            assert!(quiet <= 60, "{sequence} {begin}: {quiet} ms of silence");
            let late = micros(now) - sink.heard(micros(now)).unwrap().0;
            assert!((0..150_000).contains(&late), "{sequence} {begin}: {late} us");
        }
    }

    #[test]
    fn sound_after_a_panic() {
        let mut encoder = ropus::Encoder::builder(RATE, ropus::Channels::Mono, ropus::Application::Voip).build().unwrap();
        let sink = AudioSink::default();
        sink.play(true);
        let (mut now, clock) = (Instant::now(), StreamClock::new(RATE));
        let mut hear = |count: u16| {
            let mut level = 0.0f32;
            for index in 0..count {
                let tone: Vec<i16> = (0..960).map(|n| ((n as f32 / 24.0 * std::f32::consts::TAU).sin() * 12_000.0) as i16).collect();
                let mut data = vec![0; 1500];
                let length = encoder.encode(&tone, &mut data).unwrap();
                sink.receive(index, i64::from(index) * 960, data[..length].into(), clock, false);
                let mut out = [[0.0; 2]; 960];
                now += Duration::from_millis(20);
                sink.pull(&mut out, now);
                level = out.iter().fold(0.0, |level, sample| level.max(sample[0].abs()));
            }
            level
        };
        assert!(hear(50) > 0.2);
        // As from a mistake in a library: the lock is poisoned too.
        let broken = catch_unwind(AssertUnwindSafe(|| {
            let mut player = sink.player.lock().unwrap();
            player.taken = usize::MAX;
            panic!("wanted");
        }));
        assert!(broken.is_err() && sink.player.is_poisoned());
        assert_eq!(hear(1), 0.0, "silence in place of the panic");
        assert!(hear(50) > 0.2);
    }
}
