//! One line of time for the sound and the picture of a sender.
//!
//! An RTP time counts from a random start, for each stream another one. Two things give it a meaning: the reports of the
//! sender, which say what its wall clock was at an RTP time, and the arrival of the packets. The line here is the time of
//! this computer at which something would have arrived if every packet were as fast as the fastest one.

use std::sync::OnceLock;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

/// How long the fastest packet counts, twice. After that the clocks of the two computers may have moved apart.
const WINDOW: i64 = 10_000_000;
/// The sender has started to count anew.
const JUMP: i64 = 2_000_000;

/// Microseconds. The start is the same for all threads.
pub fn micros(at: Instant) -> i64 {
    static START: OnceLock<Instant> = OnceLock::new();
    let start = *START.get_or_init(Instant::now);
    match at.checked_duration_since(start) {
        Some(after) => after.as_micros() as i64,
        None => -(start.duration_since(at).as_micros() as i64),
    }
}

/// Reads the RTP times of one stream. They count without wrapping around.
#[derive(Clone, Copy, Debug)]
pub struct StreamClock {
    /// RTP units in a second.
    rate: i64,
    /// The wall clock of the sender, less the RTP time.
    report: Option<i64>,
    /// The arrival of the fastest packet, less its RTP time: in this window and in the one before.
    fastest: [Option<i64>; 2],
    window: i64,
}

impl StreamClock {
    pub fn new(rate: u32) -> StreamClock {
        StreamClock { rate: rate.into(), report: None, fastest: [None; 2], window: 0 }
    }

    fn length(&self, ticks: i64) -> i64 {
        (ticks as i128 * 1_000_000 / self.rate as i128) as i64
    }

    fn arrival(&self) -> Option<i64> {
        self.fastest.into_iter().flatten().min()
    }

    /// Whether the line begins anew with this packet.
    pub fn arrived(&mut self, ticks: i64, at: i64) -> bool {
        let offset = at - self.length(ticks);
        let is_new = self.arrival().is_none_or(|old| (old - offset).abs() > JUMP);
        if is_new {
            *self = StreamClock::new(self.rate as u32);
        }
        if at - self.window > WINDOW {
            self.fastest = [None, self.fastest[0]];
            self.window = at;
        }
        self.fastest[0] = Some(self.fastest[0].map_or(offset, |old| old.min(offset)));
        is_new
    }

    /// The report has only the low 32 bits of the RTP time. `near` is a full one from about the same time.
    pub fn reported(&mut self, ticks: u64, near: i64, wall: SystemTime) {
        let ticks = near + i64::from((ticks as u32).wrapping_sub(near as u32) as i32);
        if let Ok(wall) = wall.duration_since(UNIX_EPOCH) {
            self.report = Some(wall.as_micros() as i64 - self.length(ticks));
        }
    }

    /// The place of an RTP time on the line.
    pub fn place(&self, ticks: i64) -> Option<i64> {
        Some(self.arrival()? + self.length(ticks))
    }

    /// The place on the line of `other`, so that what was captured together has the same place. Without reports of both
    /// streams this takes it that both need the same time to get here.
    pub fn place_beside(&self, other: &StreamClock, ticks: i64) -> Option<i64> {
        match (self.report, other.report, other.arrival()) {
            (Some(own), Some(report), Some(arrival)) => Some(self.length(ticks) + own - report + arrival),
            _ => self.place(ticks),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn the_fastest_packet_counts() {
        let mut clock = StreamClock::new(90_000);
        for (ticks, at) in [(9_000, 150_000), (18_000, 220_000), (27_000, 390_000)] {
            clock.arrived(ticks, at);
        }
        assert_eq!(clock.place(36_000), Some(420_000));
        // The other clock is slower, and after two windows only the new packets count.
        for second in 1..30 {
            clock.arrived(second * 90_000, second * 1_000_000 + 60_000);
        }
        assert_eq!(clock.place(90_000), Some(1_060_000));
        // Another start.
        clock.arrived(5_000_000_000, 40_000_000);
        assert_eq!(clock.place(5_000_090_000), Some(41_000_000));
    }

    #[test]
    fn reports_join_two_streams() {
        let wall = UNIX_EPOCH + Duration::from_secs(1_800_000_000);
        let (mut sound, mut picture) = (StreamClock::new(48_000), StreamClock::new(90_000));
        // The picture needs 70 ms more to get here, because it takes time to encode.
        let start = (1i64 << 32) - 1000;
        sound.arrived(start, 1_000_000);
        picture.arrived(700, 1_070_000);
        assert_eq!(picture.place_beside(&sound, 700), Some(1_070_000));
        sound.reported(start as u64, start, wall);
        picture.reported(700, 700, wall);
        assert_eq!(picture.place_beside(&sound, 700), Some(1_000_000));
        // The RTP time in a report wraps around.
        sound.reported(47_000, start + 48_000, wall + Duration::from_secs(1));
        assert_eq!(picture.place_beside(&sound, 90_700), Some(2_000_000));
    }
}
