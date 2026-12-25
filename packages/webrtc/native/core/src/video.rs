//! Received pictures: when to decode, when to ask for a key frame, and when to show which one.

use crate::audio::AudioSink;
use crate::clock::{StreamClock, micros};
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::{Duration, Instant};

pub const RATE: u32 = 90_000;
/// Pictures wait for their sound, and most need some megabytes: this many of 1280 x 720, and in time more than a second.
const MAX_WAITING: usize = 40;
const MAX_PIXELS: usize = MAX_WAITING * 1280 * 720;
/// The largest picture: 4096 x 2304, as H.264 has it at level 5.1. The other side chooses the size, and the memory for it.
const MAX_SIZE: usize = 4096 * 2304;
/// A picture appears at the next refresh of the screen.
const AHEAD: i64 = 8_000;
/// The clocks do not fit, for example because the sender starts again.
const TOO_EARLY: i64 = 2_000_000;
const MAX_HOLD: i64 = 500_000;
const HISTORY: i64 = 5_000_000;
/// Pictures that waited behind a lost one come at once, with less than this between them.
const BURST: i64 = 20_000;
const LATE: i64 = 100_000;
/// The first key frame comes without a question, unless a packet of it is lost.
const KEY_PATIENCE: Duration = Duration::from_millis(200);
/// Packets come, but no whole picture.
const STALL: Duration = Duration::from_millis(400);

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

static IMAGES: AtomicUsize = AtomicUsize::new(0);

/// A picture in the memory of the decoder.
pub struct Image {
    handle: *mut c_void,
    release: unsafe extern "C" fn(*mut c_void),
}

impl Image {
    pub fn new(handle: *mut c_void, release: unsafe extern "C" fn(*mut c_void)) -> Image {
        IMAGES.fetch_add(1, Ordering::Relaxed);
        Image { handle, release }
    }

    pub fn handle(&self) -> *mut c_void {
        self.handle
    }

    /// How many there are now, of all connections.
    pub fn count() -> usize {
        IMAGES.load(Ordering::Relaxed)
    }
}

// SAFETY: the shell gives handles that any thread may use and release.
unsafe impl Send for Image {}
unsafe impl Sync for Image {}

impl Drop for Image {
    fn drop(&mut self) {
        unsafe { (self.release)(self.handle) }
        IMAGES.fetch_sub(1, Ordering::Relaxed);
    }
}

#[derive(Clone)]
pub struct Picture {
    /// The RTP time.
    pub ticks: i64,
    pub width: u32,
    pub height: u32,
    pub image: Arc<Image>,
}

pub trait Decoder: Send {
    /// Takes one H.264 access unit with start codes. The picture goes to the `Output`, now or later and from any thread.
    /// False when the unit cannot be decoded, if that is known now.
    fn decode(&mut self, unit: &[u8], ticks: i64) -> bool;
}

/// Gives a new decoder, or None when the system has none.
pub type OpenDecoder = dyn Fn(Arc<Output>) -> Option<Box<dyn Decoder>> + Send + Sync;

/// Where a decoder puts its pictures.
pub struct Output {
    sinks: Mutex<Vec<Weak<VideoSink>>>,
    clock: Mutex<StreamClock>,
    failed: AtomicBool,
    /// The next picture is the first one of a decoder.
    fresh: AtomicBool,
    decoded: AtomicU64,
    size: Mutex<(u32, u32)>,
}

impl Output {
    /// None for a unit that gave no picture.
    pub fn picture(&self, picture: Option<Picture>, now: Instant) {
        let Some(picture) = picture.filter(|picture| picture.width as usize * picture.height as usize <= MAX_SIZE) else {
            self.failed.store(true, Ordering::Relaxed);
            return;
        };
        self.decoded.fetch_add(1, Ordering::Relaxed);
        *locked(&self.size) = (picture.width, picture.height);
        let clock = *locked(&self.clock);
        let fresh = self.fresh.swap(false, Ordering::Relaxed);
        for sink in locked(&self.sinks).iter().filter_map(Weak::upgrade) {
            sink.offer(picture.clone(), clock, fresh, micros(now));
        }
    }
}

/// How long to wait for a picture, so that nearly all of them are there in time.
#[derive(Default)]
struct Hold {
    /// When a picture was ready, and how long after its place that was.
    recent: VecDeque<(i64, i64)>,
    delay: i64,
}

impl Hold {
    fn add(&mut self, at: i64, late: i64) {
        self.recent.push_back((at, late));
        while self.recent.front().is_some_and(|first| at - first.0 > HISTORY) {
            self.recent.pop_front();
        }
        let mut all: Vec<i64> = self.recent.iter().map(|entry| entry.1).collect();
        let at = (all.len() - 1) * 95 / 100;
        let wanted = (*all.select_nth_unstable(at).1).clamp(0, MAX_HOLD);
        // Up at once, down slowly: each change is heard or seen.
        if wanted > self.delay {
            self.delay = wanted;
        } else {
            self.delay -= (self.delay - wanted) / 64;
        }
    }
}

#[derive(Default)]
struct Show {
    closed: bool,
    waiting: VecDeque<(i64, Picture)>,
    sound: Option<Arc<AudioSink>>,
    hold: Hold,
    /// When a picture came that was too late because the stream had to start again.
    catching_up: Option<i64>,
    /// `jitterBufferTarget`, in microseconds.
    delay: i64,
    shown: u64,
    dropped: u64,
}

/// The pictures of one track for one place on the screen.
#[derive(Default)]
pub struct VideoSink {
    show: Mutex<Show>,
}

impl VideoSink {
    /// The sound that belongs to the picture. The picture then follows it.
    pub fn follow(&self, sound: Option<Arc<AudioSink>>) {
        let old = std::mem::replace(&mut locked(&self.show).sound, sound);
        if let Some(old) = old {
            old.wait_for_picture(0);
        }
    }

    pub fn set_delay(&self, milliseconds: i32) {
        locked(&self.show).delay = i64::from(milliseconds.clamp(0, 2_000)) * 1000;
    }

    /// Lets go of the pictures. The decoder ends when no sink is left.
    pub fn close(&self) {
        self.follow(None);
        let mut show = locked(&self.show);
        show.closed = true;
        show.waiting.clear();
    }

    pub fn is_closed(&self) -> bool {
        locked(&self.show).closed
    }

    /// Pictures shown and left out.
    pub fn counts(&self) -> (u64, u64) {
        let show = locked(&self.show);
        (show.shown, show.dropped)
    }

    fn offer(&self, picture: Picture, clock: StreamClock, fresh: bool, now: i64) {
        let mut show = locked(&self.show);
        if show.closed {
            return;
        }
        let place = match &show.sound {
            Some(sound) => clock.place_beside(&sound.clock(), picture.ticks),
            None => clock.place(picture.ticks),
        };
        let Some(place) = place else { return };
        let late = now - place;
        let waited = fresh || show.catching_up.is_some_and(|last| now - last < BURST);
        // This delay is over. To wait for more like it would only hold back the ones that follow.
        show.catching_up = (waited && late > LATE).then_some(now);
        if show.catching_up.is_none() {
            show.hold.add(now, late);
        }
        if let Some(sound) = &show.sound {
            sound.wait_for_picture((show.hold.delay / 1000) as i32);
        }
        // H.264 without B frames, so they come in order.
        let limit = (MAX_PIXELS / (picture.width as usize * picture.height as usize).max(1)).clamp(8, MAX_WAITING);
        show.waiting.push_back((place, picture));
        if show.waiting.len() > limit {
            show.waiting.pop_front();
            show.dropped += 1;
        }
    }

    /// The picture to show from now on. None when the old one stays.
    pub fn take(&self, now: Instant) -> Option<Picture> {
        let now = micros(now);
        let mut show = locked(&self.show);
        let sound = show.sound.as_ref().and_then(|sound| sound.heard(now));
        let place = sound.map_or(now - show.hold.delay.max(show.delay), |(place, _)| place) + AHEAD;
        let mut newest = None;
        while let Some((due, _)) = show.waiting.front() {
            // The first picture is better than none, also when its sound is still to come.
            let first = show.shown == 0 && newest.is_none();
            if *due > place && !first && *due - place < TOO_EARLY {
                break;
            }
            show.dropped += u64::from(newest.is_some());
            newest = show.waiting.pop_front();
        }
        show.shown += u64::from(newest.is_some());
        newest.map(|(_, picture)| picture)
    }
}

/// What the network thread knows about a received video track.
pub struct VideoTrack {
    output: Arc<Output>,
    sinks: Vec<Arc<VideoSink>>,
    open: Arc<OpenDecoder>,
    decoder: Option<Box<dyn Decoder>>,
    /// The decoder can only go on with a key frame.
    needs_key: bool,
    /// The system has no decoder. There is no use in asking for pictures.
    is_blind: bool,
    /// When packets began to come without a picture that can be shown.
    dry_since: Option<Instant>,
    asked: Option<Instant>,
    /// Questions without an answer.
    tries: u32,
    /// The newest RTP time of a whole picture.
    newest: Option<i64>,
    key_frames: u64,
    asked_count: u64,
    /// The pictures of the decoder when it was last seen to work.
    decoded: u64,
}

impl VideoTrack {
    pub fn new(open: Arc<OpenDecoder>) -> VideoTrack {
        let output = Output {
            sinks: Mutex::default(),
            clock: Mutex::new(StreamClock::new(RATE)),
            failed: AtomicBool::new(false),
            fresh: AtomicBool::new(false),
            decoded: AtomicU64::new(0),
            size: Mutex::default(),
        };
        VideoTrack {
            output: Arc::new(output),
            sinks: vec![],
            open,
            decoder: None,
            needs_key: true,
            is_blind: false,
            dry_since: None,
            asked: None,
            tries: 0,
            newest: None,
            key_frames: 0,
            asked_count: 0,
            decoded: 0,
        }
    }

    pub fn add(&mut self, sink: Arc<VideoSink>) {
        locked(&self.output.sinks).push(Arc::downgrade(&sink));
        self.sinks.push(sink);
    }

    /// Without a sink there is no decoder.
    fn is_shown(&mut self) -> bool {
        let count = self.sinks.len();
        self.sinks.retain(|sink| !sink.is_closed());
        if self.sinks.len() < count {
            locked(&self.output.sinks).retain(|sink| sink.upgrade().is_some_and(|sink| !sink.is_closed()));
        }
        if self.sinks.is_empty() {
            self.decoder = None;
            self.needs_key = true;
            self.asked = None;
        }
        !self.sinks.is_empty()
    }

    pub fn receive(&mut self, unit: &[u8], ticks: i64, is_key: bool, is_next: bool, clock: StreamClock) {
        *locked(&self.output.clock) = clock;
        self.newest = Some(ticks);
        self.dry_since = None;
        if !self.is_shown() {
            return;
        }
        if self.output.failed.swap(false, Ordering::Relaxed) {
            self.decoder = None;
            self.needs_key = true;
        }
        // Only a picture tells that the last question had an answer.
        let decoded = self.output.decoded.load(Ordering::Relaxed);
        if decoded > self.decoded {
            self.decoded = decoded;
            self.asked = None;
            self.tries = 0;
        }
        self.needs_key |= !is_next;
        if self.needs_key && !is_key {
            return;
        }
        if self.decoder.is_none() {
            self.decoder = (self.open)(self.output.clone());
            self.is_blind = self.decoder.is_none();
            self.output.fresh.store(true, Ordering::Relaxed);
        }
        let done = self.decoder.as_mut().is_some_and(|decoder| decoder.decode(unit, ticks));
        self.needs_key = !done;
        if done {
            self.key_frames += u64::from(is_key);
        } else {
            // The next one starts from nothing.
            self.decoder = None;
        }
    }

    /// Whether to ask the sender for a key frame now, and when to look again. `arrived` is the RTP time of the newest
    /// packet and `trip` the time to the sender and back.
    pub fn poll(&mut self, now: Instant, arrived: Option<i64>, trip: Duration) -> (bool, Option<Instant>) {
        let more = arrived.is_some_and(|arrived| self.newest.is_none_or(|newest| arrived > newest));
        if !self.is_shown() || arrived.is_none() || self.is_blind {
            return (false, None);
        }
        let dry = if more { Some(*self.dry_since.get_or_insert(now)) } else { None };
        let pause = KEY_PATIENCE * self.tries.min(5) + trip;
        let due = match self.asked {
            Some(asked) => (self.needs_key || dry.is_some()).then(|| asked + pause),
            // Pictures come, but they do not help.
            None if self.needs_key && self.newest.is_some() => Some(now),
            None if self.needs_key => dry.map(|since| since + KEY_PATIENCE),
            None => dry.map(|since| since + STALL + trip),
        };
        match due {
            Some(due) if due <= now => {
                self.asked = Some(now);
                self.asked_count += 1;
                self.tries += 1;
                (true, Some(now + KEY_PATIENCE * self.tries.min(5) + trip))
            }
            due => (false, due),
        }
    }

    pub fn stats(&self) -> Value {
        let (width, height) = *locked(&self.output.size);
        let counts = self.sinks.iter().map(|sink| sink.counts()).fold((0, 0), |all, one| (all.0 + one.0, all.1 + one.1));
        json!({
            "decoded": self.output.decoded.load(Ordering::Relaxed),
            "keyFrames": self.key_frames,
            "asked": self.asked_count,
            "width": width,
            "height": height,
            "shown": counts.0,
            "dropped": counts.1,
        })
    }
}
