//! Received pictures: when to decode, when to ask for a key frame, and when to show which one.

use crate::audio::AudioSink;
use crate::clock::{StreamClock, micros};
use crate::decoding::MAX_UNITS;
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::{Duration, Instant};

pub const RATE: u32 = 90_000;
/// Pictures wait for their sound in the memory of the decoder, and most need some megabytes: this many of 1280 x 720. On
/// Android they are in the memory of the app, which the system ends when it has too much. More than LEAD is of use only when
/// the sound gets later.
const MAX_WAITING: usize = if cfg!(target_os = "android") { 10 } else { 28 };
/// Of larger ones there are fewer, but at least as many as this.
const MIN_WAITING: usize = if cfg!(target_os = "android") { 5 } else { 8 };
const MAX_PIXELS: usize = MAX_WAITING * 1280 * 720;
/// The largest picture: 4096 x 2304, as H.264 has it at level 5.1. The other side chooses the size, and the memory for it.
/// `VGW_MAX_PIXELS` in src/core.h is the same.
const MAX_SIZE: usize = 4096 * 2304;
/// A picture appears at the next refresh of the screen.
const AHEAD: i64 = 8_000;
/// A wait can be much longer than these pictures are enough for. So a unit gets to the decoder only when its picture is
/// due that soon.
const LEAD: i64 = 150_000;
/// Bytes that wait for that. With more, the oldest ones go on, and some pictures are left out.
const MAX_BYTES: usize = 32 * 1024 * 1024;
/// Waits that the pictures of the decoder still ask for. It has fewer units than that, so only units without a picture
/// lose theirs.
const MAX_HELD: usize = 2 * MAX_UNITS;
/// The clocks do not fit. An app can ask for two seconds, and the loudspeaker can need some time too.
const TOO_EARLY: i64 = 5_000_000;
const MAX_HOLD: i64 = 500_000;
const HISTORY: i64 = 5_000_000;
/// Pictures that waited behind a lost one come at once, with less than this between them.
const BURST: i64 = 20_000;
const LATE: i64 = 100_000;
/// The first key frame comes without a question, unless a packet of it is lost.
const KEY_PATIENCE: Duration = Duration::from_millis(200);
/// Nobody has taken a picture for that long, as when the app is not on the screen. Then nothing decodes.
const UNSEEN: i64 = 1_000_000;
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
    /// The RTP times of units that had to wait before the decoder got them, and for how long.
    held: Mutex<VecDeque<(i64, i64)>>,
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
        let ready = micros(now) - self.waited(picture.ticks);
        for sink in locked(&self.sinks).iter().filter_map(Weak::upgrade) {
            sink.offer(picture.clone(), clock, fresh, ready);
        }
    }

    fn waited(&self, ticks: i64) -> i64 {
        let mut held = locked(&self.held);
        while held.front().is_some_and(|first| first.0 < ticks) {
            held.pop_front();
        }
        held.front().filter(|first| first.0 == ticks).map_or(0, |first| first.1)
    }

    fn hold(&self, ticks: i64, waited: i64) {
        let mut held = locked(&self.held);
        // A unit without a slice is fine for the decoder and gives no picture.
        if held.len() == MAX_HELD {
            held.pop_front();
        }
        held.push_back((ticks, waited));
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
    /// When somebody last asked for a picture.
    looked: Option<i64>,
}

impl Show {
    /// On the line of the sound, or on the one of the picture.
    fn place(&self, ticks: i64, clock: &StreamClock) -> Option<i64> {
        match &self.sound {
            Some(sound) => clock.place_beside(&sound.clock(), ticks),
            None => clock.place(ticks),
        }
    }

    /// How long pictures wait at least.
    fn wait(&self) -> i64 {
        self.hold.delay.max(self.delay)
    }

    /// The place that is on the screen now.
    fn current(&self, now: i64) -> i64 {
        let sound = self.sound.as_ref().and_then(|sound| sound.heard(now));
        sound.map_or(now - self.wait(), |(place, _)| place)
    }

    fn tell_sound(&self) {
        if let Some(sound) = &self.sound {
            sound.wait_for_picture((self.wait() / 1000) as i32);
        }
    }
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
        let mut show = locked(&self.show);
        show.delay = i64::from(milliseconds.clamp(0, 2_000)) * 1000;
        show.tell_sound();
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

    /// Whether somebody looks at the pictures. Else none of them stay in memory.
    fn is_seen(&self, now: i64) -> bool {
        let mut show = locked(&self.show);
        // A new one gets the same time.
        let is_seen = now - *show.looked.get_or_insert(now) < UNSEEN;
        if !is_seen {
            show.waiting.clear();
        }
        is_seen
    }

    /// Pictures shown and left out.
    pub fn counts(&self) -> (u64, u64) {
        let show = locked(&self.show);
        (show.shown, show.dropped)
    }

    /// How long it is until this picture has to be on the screen.
    fn due(&self, ticks: i64, clock: &StreamClock, now: i64) -> i64 {
        let show = locked(&self.show);
        let wait = show.place(ticks, clock).map_or(0, |place| place - show.current(now));
        if show.shown == 0 || wait > TOO_EARLY { 0 } else { wait }
    }

    /// `ready` is when the picture was there, or would have been without a wait before the decoder.
    fn offer(&self, picture: Picture, clock: StreamClock, fresh: bool, ready: i64) {
        let mut show = locked(&self.show);
        if show.closed {
            return;
        }
        let Some(place) = show.place(picture.ticks, &clock) else { return };
        let late = ready - place;
        let waited = fresh || show.catching_up.is_some_and(|last| ready - last < BURST);
        // This delay is over. To wait for more like it would only hold back the ones that follow.
        show.catching_up = (waited && late > LATE).then_some(ready);
        if show.catching_up.is_none() {
            show.hold.add(ready, late);
        }
        show.tell_sound();
        // H.264 without B frames, so they come in order.
        let limit = (MAX_PIXELS / (picture.width as usize * picture.height as usize).max(1)).clamp(MIN_WAITING, MAX_WAITING);
        show.waiting.push_back((place, picture));
        if show.waiting.len() > limit {
            // Not the oldest: it is due next. The one with the least time between its neighbours is missed least.
            let gap = |at: &usize| show.waiting[at + 1].0 - show.waiting[at - 1].0;
            let at = (1..show.waiting.len() - 1).min_by_key(gap).unwrap_or(0);
            show.waiting.remove(at);
            show.dropped += 1;
        }
    }

    /// The picture to show from now on. None when the old one stays.
    pub fn take(&self, now: Instant) -> Option<Picture> {
        let now = micros(now);
        let mut show = locked(&self.show);
        show.looked = Some(now);
        let place = show.current(now) + AHEAD;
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

/// A picture as it came from the network.
pub struct Unit {
    pub data: Arc<[u8]>,
    /// The RTP time.
    pub ticks: i64,
    pub is_key: bool,
    /// Nothing is missing between this one and the one before.
    pub is_next: bool,
}

/// What the network thread knows about a received video track.
pub struct VideoTrack {
    output: Arc<Output>,
    sinks: Vec<Arc<VideoSink>>,
    open: Arc<OpenDecoder>,
    decoder: Option<Box<dyn Decoder>>,
    /// What the decoder gets later, and when it came. It can decode all of these one after the other.
    units: VecDeque<(Unit, Instant)>,
    bytes: usize,
    /// Only a key frame can follow.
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
            held: Mutex::default(),
        };
        VideoTrack {
            output: Arc::new(output),
            sinks: vec![],
            open,
            decoder: None,
            units: VecDeque::new(),
            bytes: 0,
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

    /// Without a sink that somebody looks at there is no decoder.
    fn is_shown(&mut self, now: Instant) -> bool {
        let count = self.sinks.len();
        self.sinks.retain(|sink| !sink.is_closed());
        if self.sinks.len() < count {
            locked(&self.output.sinks).retain(|sink| sink.upgrade().is_some_and(|sink| !sink.is_closed()));
        }
        let mut is_seen = false;
        for sink in &self.sinks {
            is_seen |= sink.is_seen(micros(now));
        }
        if !is_seen {
            self.decoder = None;
            self.units.clear();
            self.bytes = 0;
            self.needs_key = true;
            self.asked = None;
            self.tries = 0;
            // These pictures are no answer to the next question.
            self.decoded = self.output.decoded.load(Ordering::Relaxed);
        }
        is_seen
    }

    /// The decoder is of no use now. The next one starts with the next key frame.
    fn start_again(&mut self) {
        self.decoder = None;
        while self.units.front().is_some_and(|(unit, _)| !unit.is_key) {
            self.next_unit();
        }
        self.needs_key |= self.units.is_empty();
    }

    fn next_unit(&mut self) -> Option<(Unit, Instant)> {
        let next = self.units.pop_front();
        self.bytes -= next.as_ref().map_or(0, |(unit, _)| unit.data.len());
        next
    }

    /// Gives the decoder what is due soon, and says when to come again.
    fn feed(&mut self, now: Instant) -> Option<Instant> {
        if self.output.failed.swap(false, Ordering::Relaxed) {
            self.start_again();
        }
        let clock = *locked(&self.output.clock);
        loop {
            let (first, _) = self.units.front()?;
            let due = self.sinks.iter().map(|sink| sink.due(first.ticks, &clock, micros(now))).min()?;
            if due > LEAD && self.bytes <= MAX_BYTES {
                return Some(now + Duration::from_micros((due - LEAD) as u64));
            }
            let (unit, came) = self.next_unit()?;
            if self.decoder.is_none() {
                self.decoder = (self.open)(self.output.clone());
                self.is_blind = self.decoder.is_none();
                self.output.fresh.store(true, Ordering::Relaxed);
                locked(&self.output.held).clear();
            }
            if now > came {
                self.output.hold(unit.ticks, (now - came).as_micros() as i64);
            }
            if self.decoder.as_mut().is_some_and(|decoder| decoder.decode(&unit.data, unit.ticks)) {
                self.key_frames += u64::from(unit.is_key);
            } else {
                self.start_again();
            }
        }
    }

    pub fn receive(&mut self, unit: Unit, clock: StreamClock, now: Instant) {
        *locked(&self.output.clock) = clock;
        self.newest = Some(unit.ticks);
        self.dry_since = None;
        if !self.is_shown(now) {
            return;
        }
        if self.output.failed.swap(false, Ordering::Relaxed) {
            self.start_again();
        }
        // Only a picture tells that the last question had an answer.
        let decoded = self.output.decoded.load(Ordering::Relaxed);
        if decoded > self.decoded {
            self.decoded = decoded;
            self.asked = None;
            self.tries = 0;
        }
        self.needs_key |= !unit.is_next;
        if self.needs_key && !unit.is_key {
            return;
        }
        self.needs_key = false;
        self.bytes += unit.data.len();
        self.units.push_back((unit, now));
        self.feed(now);
    }

    /// Whether to ask the sender for a key frame now, and when to look again. `arrived` is the RTP time of the newest
    /// packet and `trip` the time to the sender and back.
    pub fn poll(&mut self, now: Instant, arrived: Option<i64>, trip: Duration) -> (bool, Option<Instant>) {
        let more = arrived.is_some_and(|arrived| self.newest.is_none_or(|newest| arrived > newest));
        if !self.is_shown(now) {
            return (false, None);
        }
        let feed = self.feed(now);
        if arrived.is_none() || self.is_blind {
            return (false, feed);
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
            due => (false, due.into_iter().chain(feed).min()),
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

#[cfg(test)]
mod tests {
    use super::*;

    unsafe extern "C" fn release(_: *mut c_void) {}

    struct Quiet;

    impl Decoder for Quiet {
        fn decode(&mut self, _: &[u8], _: i64) -> bool {
            true
        }
    }

    /// The other side can send units that the decoder takes, but that have no slice for a picture.
    #[test]
    fn units_without_a_picture() {
        let mut track = VideoTrack::new(Arc::new(|_| Some(Box::new(Quiet) as Box<dyn Decoder>)));
        let sink = Arc::new(VideoSink::default());
        track.add(sink.clone());
        let mut clock = StreamClock::new(RATE);
        let mut now = Instant::now();
        let show = |track: &VideoTrack, ticks: i64, now: Instant| {
            let image = Arc::new(Image::new(std::ptr::null_mut(), release));
            track.output.picture(Some(Picture { ticks, width: 4, height: 2, image }), now);
        };
        for ticks in (0..1000).map(|count| count * 3_000) {
            now += Duration::from_micros(33_333);
            clock.arrived(ticks, micros(now));
            track.receive(Unit { data: [0].into(), ticks, is_key: ticks == 0, is_next: true }, clock, now);
            if ticks == 0 {
                // Nothing waits before the first picture is there.
                show(&track, ticks, now);
                assert!(sink.take(now).is_some());
                sink.set_delay(1000);
            }
            assert!(sink.take(now).is_none(), "somebody looks, but there is nothing");
        }
        let held = locked(&track.output.held).clone();
        assert_eq!(held.len(), MAX_HELD);
        // The newest wait is still known, so its picture is not taken for a late one.
        let (ticks, waited) = held[MAX_HELD - 1];
        assert!((800_000..900_000).contains(&waited), "{waited}");
        show(&track, ticks, now);
        assert!(locked(&sink.show).hold.delay < 1_000);
        assert!(locked(&track.output.held).len() <= 1);
        sink.close();
    }
}
