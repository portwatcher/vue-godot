//! A thread for each decoder.
//!
//! The system needs 100 ms and more to open its first decoder. If the thread of the network did it, the packets would wait
//! meanwhile and then all have the same arrival time. The sender reads that as a slow network, and sends few pictures for
//! the first seconds.

use crate::net::finish_later;
use crate::video::{Decoder, OpenDecoder, Output};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{SyncSender, sync_channel};
use std::thread::JoinHandle;
use std::time::Instant;

/// Two seconds of pictures. A decoder that is further behind does not catch up.
pub const MAX_UNITS: usize = 60;

struct Threaded {
    units: SyncSender<(Vec<u8>, i64)>,
    closed: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

/// Opens and uses the decoders of `open` on threads of their own. A unit that cannot be decoded gives no picture.
pub fn on_threads(open: impl Fn(Arc<Output>) -> Option<Box<dyn Decoder>> + Send + Sync + 'static) -> Arc<OpenDecoder> {
    let open = Arc::new(open);
    Arc::new(move |output| {
        let (units, waiting) = sync_channel::<(Vec<u8>, i64)>(MAX_UNITS);
        let closed = Arc::new(AtomicBool::new(false));
        let (open, is_closed) = (open.clone(), closed.clone());
        let work = move || {
            let mut decoder = open(output.clone());
            while let Ok((unit, ticks)) = waiting.recv() {
                if is_closed.load(Ordering::Relaxed) {
                    return;
                }
                if !decoder.as_mut().is_some_and(|decoder| decoder.decode(&unit, ticks)) {
                    output.picture(None, Instant::now());
                }
            }
        };
        let thread = std::thread::Builder::new().name("webrtc-video".into()).spawn(work).ok()?;
        Some(Box::new(Threaded { units, closed, thread: Some(thread) }))
    })
}

impl Decoder for Threaded {
    fn decode(&mut self, unit: &[u8], ticks: i64) -> bool {
        self.units.try_send((unit.to_vec(), ticks)).is_ok()
    }
}

impl Drop for Threaded {
    fn drop(&mut self) {
        self.closed.store(true, Ordering::Relaxed);
        // It waits for units, so it ends when `units` is gone, right after this.
        self.thread.take().into_iter().for_each(finish_later);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock::StreamClock;
    use crate::video::{Image, Picture, Unit, VideoSink, VideoTrack};
    use std::thread::sleep;
    use std::time::Duration;

    unsafe extern "C" fn release(_: *mut std::ffi::c_void) {}

    /// Needs long to open, and cannot read a unit of one byte.
    struct Slow(Arc<Output>);

    impl Decoder for Slow {
        fn decode(&mut self, unit: &[u8], ticks: i64) -> bool {
            let image = Arc::new(Image::new(std::ptr::null_mut(), release));
            if unit.len() > 1 {
                self.0.picture(Some(Picture { ticks, width: 4, height: 2, image }), Instant::now());
            }
            unit.len() > 1
        }
    }

    fn unit(data: &[u8], ticks: i64, is_key: bool) -> Unit {
        Unit { data: data.into(), ticks, is_key, is_next: true }
    }

    #[test]
    fn a_slow_decoder_holds_nothing_up() {
        let open = on_threads(|output| {
            sleep(Duration::from_millis(150));
            Some(Box::new(Slow(output)))
        });
        let mut track = VideoTrack::new(open);
        let sink = Arc::new(VideoSink::default());
        track.add(sink.clone());
        let mut clock = StreamClock::new(90_000);
        clock.arrived(0, 0);
        let start = Instant::now();
        let ask = |track: &mut VideoTrack| track.poll(Instant::now(), Some(0), Duration::from_millis(10)).0;
        for count in 0..5 {
            track.receive(unit(&[0; 9], count * 3_000, count == 0), clock, Instant::now());
        }
        assert!(start.elapsed() < Duration::from_millis(100));
        assert!(!ask(&mut track));
        while track.stats()["decoded"] != 5 {
            assert!(start.elapsed() < Duration::from_secs(5));
            sleep(Duration::from_millis(5));
        }
        // A broken one is known only later. The next one asks for a new start.
        track.receive(unit(&[0], 15_000, false), clock, Instant::now());
        sleep(Duration::from_millis(100));
        track.receive(unit(&[0; 9], 18_000, false), clock, Instant::now());
        assert!(ask(&mut track));
        assert!(!ask(&mut track), "once is enough");
        track.receive(unit(&[0; 9], 21_000, true), clock, Instant::now());
        while track.stats()["decoded"] != 6 {
            assert!(start.elapsed() < Duration::from_secs(5));
            sleep(Duration::from_millis(5));
        }
        sink.close();
    }
}
