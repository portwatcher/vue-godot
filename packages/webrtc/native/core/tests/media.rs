//! Sound and pictures in a network with its own clock.

mod world;

use ropus::{Application, Bitrate, Channels, Encoder};
use serde_json::{Value, json};
use std::sync::Arc;
use std::time::{Duration, Instant};
use vuegodot_webrtc_core::{AudioSink, VideoSink};
use world::{Fate, World};
use world::pictures::{BROKEN, IMAGES, SIZE, unit};

const BLOCK: Duration = Duration::from_millis(10);
const SCREEN: Duration = Duration::from_micros(16_667);

/// Side 0 has a camera and a microphone, side 1 a screen and a loudspeaker. Both show a second as a flash and a beep.
struct Call {
    world: World,
    mids: Vec<String>,
    start: Instant,
    frames: u32,
    blocks: u32,
    count: u8,
    wants_key: bool,
    /// How long the encoder needs for a picture.
    encoding: Duration,
    size: usize,
    /// Pictures in a second.
    rate: u32,
    /// The microphone is on. A test can also send sound of its own.
    speaks: bool,
    /// Something takes the sound, as an audio thread does.
    listens: bool,
    /// Something takes the pictures, as Godot does for each frame.
    looks: bool,
    screen: Arc<VideoSink>,
    loudspeaker: Arc<AudioSink>,
    pulled: Instant,
    refreshed: Instant,
    /// What was on the screen: the time and the time in the picture, in seconds from the start.
    shown: Vec<(f64, f64)>,
    sizes: Vec<(u32, u32)>,
    /// The start of each beep.
    beeps: Vec<f64>,
    quiet: u32,
}

impl Call {
    fn new(loss: u64) -> Call {
        Call::with(World::new(), loss)
    }

    fn with(mut world: World, loss: u64) -> Call {
        world.loss = loss;
        let line = |kind: &str| json!({ "mid": null, "kind": kind, "direction": "sendonly", "stream": "s", "track": kind });
        let done = world.negotiate(0, json!([line("video"), line("audio")]), false);
        world.connect().expect("a connection");
        let mids: Vec<String> = done["mids"].as_array().unwrap().iter().map(|mid| mid.as_str().unwrap().into()).collect();
        let (screen, loudspeaker) = (Arc::new(VideoSink::default()), Arc::new(AudioSink::default()));
        loudspeaker.play(true);
        screen.follow(Some(loudspeaker.clone()));
        world.sides[1].peer.show(&mids[0], screen.clone());
        world.sides[1].peer.play(&mids[1], loudspeaker.clone());
        let start = world.now;
        Call {
            world,
            mids,
            start,
            frames: 0,
            blocks: 0,
            count: 0,
            wants_key: true,
            encoding: Duration::ZERO,
            size: 8000,
            rate: 30,
            speaks: true,
            listens: true,
            looks: true,
            screen,
            loudspeaker,
            pulled: start,
            refreshed: start,
            shown: vec![],
            sizes: vec![],
            beeps: vec![],
            quiet: 100,
        }
    }

    /// When the camera takes the next picture.
    fn captured(&self) -> Instant {
        self.start + Duration::from_secs(1) * self.frames / self.rate
    }

    fn send(&mut self) {
        let now = self.world.now;
        while self.captured() + self.encoding <= now {
            let captured = self.captured();
            self.wants_key |= !self.world.take_type(0, "keyFrameWanted").is_empty();
            self.count = if self.wants_key { 4 } else { self.count + 1 };
            let is_key = std::mem::take(&mut self.wants_key) || self.count > 250;
            if is_key {
                self.count = 4;
            }
            let data = unit(self.count, is_key, if is_key { self.size * 5 } else { self.size });
            self.world.sides[0].peer.write(&self.mids[0], u64::from(self.frames) * 90_000 / u64::from(self.rate), None, data, captured);
            self.frames += 1;
        }
        while self.start + BLOCK * self.blocks <= now {
            let beeps = self.blocks % 100 < 10;
            let samples: Vec<i16> = (0..480).map(|n| if beeps { ((n as f64 / 48.0 * std::f64::consts::TAU).sin() * 12000.0) as i16 } else { 0 }).collect();
            if self.speaks {
                self.world.sides[0].peer.speak(&self.mids[1], &samples, 48_000, now);
            }
            self.blocks += 1;
        }
    }

    fn receive(&mut self) {
        let now = self.world.now;
        let time = |at: Instant| (at - self.start).as_secs_f64();
        while self.pulled <= now {
            let mut out = [[0.0; 2]; 480];
            if self.listens {
                self.loudspeaker.pull(&mut out, now);
            }
            for (n, sample) in out.iter().enumerate() {
                if sample[0].abs() < 0.05 {
                    self.quiet += 1;
                } else {
                    if self.quiet > 9600 {
                        self.beeps.push(time(self.pulled) + n as f64 / 48_000.0);
                    }
                    self.quiet = 0;
                }
            }
            self.pulled += BLOCK;
        }
        while self.refreshed <= now {
            if let Some(picture) = self.looks.then(|| self.screen.take(now)).flatten() {
                self.shown.push((time(self.refreshed), picture.ticks as f64 / 90_000.0));
                let size = (picture.width, picture.height);
                if self.sizes.last() != Some(&size) {
                    self.sizes.push(size);
                }
            }
            self.refreshed += SCREEN;
        }
    }

    fn run(&mut self, seconds: f64) {
        let end = self.world.now + Duration::from_secs_f64(seconds);
        while self.world.now < end {
            self.send();
            self.receive();
            let next = [self.captured() + self.encoding, self.start + BLOCK * self.blocks, self.pulled, self.refreshed];
            let wait = next.into_iter().min().unwrap().saturating_duration_since(self.world.now).max(Duration::from_micros(100));
            self.world.run(wait.as_secs_f64(), |_| false);
        }
    }

    /// Runs, and gives how many pictures were on the screen in each second of it.
    fn count(&mut self, seconds: f64) -> f64 {
        let before = self.shown.len();
        self.run(seconds);
        (self.shown.len() - before) as f64 / seconds
    }

    fn first(&self) -> f64 {
        self.shown.first().expect("a picture").0
    }

    /// How much later the picture of a beep is on the screen than its sound comes, after this time. `wait` is about how old
    /// the sound is then.
    fn apart(&self, after: f64, wait: f64) -> Vec<f64> {
        let beeps = self.beeps.iter().filter(|beep| **beep > after);
        beeps
            .filter_map(|beep| {
                let second = (beep - wait).round();
                let flash = self.shown.iter().find(|shown| (shown.1 - second).abs() < 0.001)?;
                Some(flash.0 - beep)
            })
            .collect()
    }

    fn stats(&mut self) -> Value {
        let report = self.world.ask(1, json!({ "op": "stats" })).unwrap();
        let find = |mid: &str| report["inbound"].as_array().unwrap().iter().find(|line| line["mid"] == mid).unwrap().clone();
        json!({ "video": find(&self.mids[0]), "audio": find(&self.mids[1]) })
    }
}

fn lose_first(count: usize) -> Option<Fate> {
    let mut left = count;
    Some(Box::new(move |data| {
        // Sound has small packets.
        let lost = left > 0 && data.len() > 600;
        left -= usize::from(lost);
        (!lost).then_some(Duration::ZERO)
    }))
}

#[test]
fn first_picture() {
    // How many packets of the pictures get lost at the start, how soon the first picture has to be there, and how many
    // key frames that may take. The first key frame has about 36 packets.
    for (lost, limit, asked) in [(0, 0.05, 0), (1, 0.15, 0), (20, 0.15, 0), (36, 0.2, 0), (120, 1.0, 2)] {
        let mut call = Call::new(0);
        call.world.fate = lose_first(lost);
        call.run(4.0);
        assert!(call.first() < limit, "{lost} lost: {}", call.first());
        assert!(call.stats()["video"]["video"]["asked"].as_u64().unwrap() <= asked, "{lost} lost: {}", call.stats());
        assert!(call.shown.len() > 80, "{lost} lost: {} pictures", call.shown.len());
    }
}

#[test]
fn sound_and_picture_together() {
    // The time that the encoder needs for a picture in milliseconds, and the loss in per cent.
    for (encoding, loss) in [(0, 0), (120, 0), (40, 5)] {
        let mut call = Call::new(loss);
        call.encoding = Duration::from_millis(encoding);
        call.run(20.0);
        // The reports that join the two come only every 5 seconds.
        let apart = call.apart(7.0, 0.2);
        assert!(apart.len() >= 10 && apart.iter().all(|apart| apart.abs() < 0.045), "{encoding} ms, {loss} %: {apart:?}");
        assert!(call.shown.len() > 540, "{encoding} ms, {loss} %: {} pictures", call.shown.len());
        let audio = &call.stats()["audio"]["audio"];
        assert!(audio["concealed"].as_u64().unwrap() < 960_000 * (loss + 1) / 100, "{audio}");
    }
}

#[test]
fn late_and_closed_screens() {
    let mut call = Call::new(0);
    call.screen.close();
    call.run(3.0);
    assert_eq!((call.shown.len(), IMAGES.get()), (0, 0));
    // Someone looks now. The sender has to make a key frame for that.
    call.screen = Arc::new(VideoSink::default());
    let shown_from = (call.world.now - call.start).as_secs_f64();
    call.world.sides[1].peer.show(&call.mids[0], call.screen.clone());
    call.run(1.0);
    assert!(call.first() - shown_from < 0.2, "{} after {shown_from}", call.first());
    assert!(IMAGES.get() > 0);
    call.screen.close();
    call.run(0.5);
    assert_eq!(IMAGES.get(), 0);
    // The sound stops and starts again.
    call.loudspeaker.play(false);
    call.beeps.clear();
    call.run(2.0);
    assert_eq!(call.beeps.len(), 0);
    call.loudspeaker.play(true);
    call.run(3.0);
    assert!(call.beeps.len() >= 2);
}

/// The sender changes the size with the bandwidth, and a hostile one could take all the memory with it.
#[test]
fn sizes_of_the_pictures() {
    let mut call = Call::new(0);
    call.run(1.0);
    SIZE.set((640, 360));
    call.run(1.0);
    assert_eq!(call.sizes, [(1280, 720), (640, 360)]);
    let before = call.shown.len();
    SIZE.set((16_384, 16_384));
    call.run(1.0);
    assert!(call.shown.len() <= before + 5, "{} after {before}", call.shown.len());
    assert!(IMAGES.get() < 10);
    SIZE.set((4096, 2304));
    call.run(2.0);
    assert_eq!(call.sizes, [(1280, 720), (640, 360), (4096, 2304)]);
}

/// With `usedtx=1` in a description, as some servers have it, a sender gives nearly no packets while nobody speaks.
#[test]
fn a_silence_without_packets() {
    let mut call = Call::new(0);
    call.speaks = false;
    let mut encoder = Encoder::builder(48_000, Channels::Mono, Application::Voip).bitrate(Bitrate::Bits(32_000)).dtx(true).build().unwrap();
    let (mut packets, mut is_quiet, mut slowest) = (0, false, 60.0f64);
    for second in 0..14 {
        let before = call.shown.len();
        for part in 0..50u32 {
            // Speech, eight seconds of silence, and speech.
            let speaks = !(3..11).contains(&second);
            let start = f64::from(second * 50 + part) * 0.02;
            let sample = |n: i32| (start + f64::from(n) / 48_000.0) * std::f64::consts::TAU;
            let samples: Vec<i16> = (0..960).map(|n| if speaks { ((sample(n) * 220.0).sin() * (0.6 + 0.4 * (sample(n) * 4.0).sin()) * 9000.0) as i16 } else { 0 }).collect();
            let mut data = vec![0; 1275];
            let length = encoder.encode(&samples, &mut data).unwrap();
            data.truncate(length);
            // The first packet of a silence goes out, and then one each 400 ms.
            if length > 2 || !is_quiet {
                packets += 1;
                call.world.sides[0].peer.write(&call.mids[1], u64::from(second * 50 + part) * 960, Some(-20), data, call.world.now);
            }
            is_quiet = length <= 2;
            call.run(0.02);
        }
        if second > 0 {
            slowest = slowest.min((call.shown.len() - before) as f64);
        }
    }
    assert!(packets < 400, "{packets} packets");
    assert!(slowest >= 27.0, "{slowest} pictures in the slowest second");
    let old = call.shown.last().map(|shown| shown.0 - shown.1).unwrap();
    assert!(old < 0.3, "{old} s");
}

/// A long wait, for the app or for a loudspeaker with a long way to the ear. Pictures are large, so few can wait.
#[test]
fn long_waits() {
    let of_app = |delay| (0.0, delay, 0);
    for (size, rate, (latency, sound, picture)) in [
        ((1280, 720), 30, of_app(2000)),
        ((1920, 1080), 30, of_app(1000)),
        ((1920, 1080), 60, (0.3, 0, 0)),
        ((3840, 2160), 30, (0.3, 400, 0)),
        ((1920, 1080), 30, (0.0, 0, 1500)),
    ] {
        for has_sound in [true, false] {
            let mut call = Call::new(0);
            SIZE.set(size);
            (call.rate, call.size) = (rate, 2000);
            call.loudspeaker.set_latency(latency);
            call.loudspeaker.set_delay(sound);
            call.screen.set_delay(if has_sound { picture } else { picture.max(sound) });
            if !has_sound {
                call.screen.follow(None);
            }
            // The sound gets slower until it is old enough.
            call.run(18.0);
            let what = format!("{size:?} at {rate}, {latency} s to the ear, {sound} and {picture} ms, sound: {has_sound}");
            let count = call.count(3.0);
            assert!(count > f64::from(rate) * 0.97, "{what}: {count} pictures in a second");
            let old = call.shown.last().map(|shown| shown.0 - shown.1).unwrap();
            let least = f64::from(sound.max(picture)) / 1000.0 + if has_sound { latency } else { 0.0 };
            assert!((least - 0.02..least + 0.2).contains(&old), "{what}: {old} s old");
            assert!(IMAGES.get() <= rate as usize / 5 + 1, "{what}: {} pictures wait", IMAGES.get());
            if has_sound {
                let apart = call.apart(18.0, old - latency);
                assert!(apart.len() >= 2 && apart.iter().all(|apart| (apart - latency).abs() < 0.045), "{what}: {apart:?}");
            }
        }
    }
}

/// Godot takes no sound while its scene tree is paused.
#[test]
fn nobody_listens_for_a_time() {
    for seconds in [1.0, 3.5, 6.0] {
        let mut call = Call::new(0);
        call.run(6.5);
        call.listens = false;
        let count = call.count(seconds);
        assert!(count > 27.0, "{count} pictures in a second without a listener");
        call.listens = true;
        let count = call.count(1.0);
        assert!(count > 24.0, "{count} pictures in the second after {seconds} s");
        call.run(3.0);
        let apart = call.apart(6.5 + seconds + 0.5, 0.2);
        assert!(apart.len() >= 3 && apart.iter().all(|apart| apart.abs() < 0.045), "after {seconds} s: {apart:?}");
        let old = call.shown.last().map(|shown| shown.0 - shown.1).unwrap();
        assert!(old < 0.3, "{old} s after {seconds} s");
    }
}

/// The app is not on the screen: nothing decodes then, and the sound goes on.
#[test]
fn nobody_looks_for_a_time() {
    for seconds in [0.5, 1.5, 20.0] {
        let mut call = Call::new(0);
        call.run(6.5);
        let before = call.stats();
        call.looks = false;
        call.run(seconds);
        let after = call.stats();
        let decoded = after["video"]["video"]["decoded"].as_u64().unwrap() - before["video"]["video"]["decoded"].as_u64().unwrap();
        assert!(decoded < 40, "{decoded} pictures in {seconds} s that nobody sees");
        assert_eq!(IMAGES.get() == 0, seconds > 1.0, "{} pictures in memory after {seconds} s", IMAGES.get());
        assert_eq!(after["audio"]["audio"]["concealed"], before["audio"]["audio"]["concealed"]);
        call.looks = true;
        let shown = call.shown.len();
        call.run(1.0);
        // The sender makes a key frame for it.
        let back = call.shown[shown].0 - (6.5 + seconds);
        assert!(back < 0.2, "a picture {back} s after {seconds} s");
        assert!(call.shown.len() - shown > 24, "{} pictures in the second after {seconds} s", call.shown.len() - shown);
        let asked = call.stats()["video"]["video"]["asked"].as_u64().unwrap();
        assert_eq!(asked, u64::from(seconds > 1.0), "after {seconds} s");
        call.run(3.0);
        let apart = call.apart(6.5 + seconds + 0.5, 0.2);
        assert!(apart.len() >= 3 && apart.iter().all(|apart| apart.abs() < 0.045), "after {seconds} s: {apart:?}");
        // Each second had its beep.
        assert!(call.beeps.len() as f64 >= 6.5 + seconds + 2.0, "{} beeps", call.beeps.len());
    }
}

/// JavaScript shows a track as muted until its first packet, and again after a pause.
#[test]
fn a_line_that_pauses() {
    let mut call = Call::new(0);
    call.run(1.0);
    let mids = call.mids.clone();
    let media = |call: &mut Call| {
        let mut events: Vec<String> = call.world.take_type(1, "media").iter().map(|event| event["mid"].as_str().unwrap().into()).collect();
        events.sort();
        events
    };
    let mut both = mids.clone();
    both.sort();
    assert_eq!(media(&mut call), both);
    let lines = |direction: &str| json!([
        { "mid": mids[0], "kind": "video", "direction": direction, "stream": "s", "track": "v" },
        { "mid": mids[1], "kind": "audio", "direction": direction, "stream": "s", "track": "a" },
    ]);
    call.world.negotiate(0, lines("sendonly"), false);
    call.run(0.5);
    assert!(media(&mut call).is_empty(), "nothing changed");
    call.world.negotiate(0, lines("inactive"), false);
    assert!(call.count(1.0) < 10.0);
    assert!(media(&mut call).is_empty());
    call.world.negotiate(0, lines("sendonly"), false);
    assert!(call.count(1.0) > 20.0);
    assert_eq!(media(&mut call), both);
}

/// While pictures wait, a lost one and the answer to the question for a key frame take the same time as without a wait.
#[test]
fn a_loss_during_a_long_wait() {
    for is_broken in [false, true] {
        let mut call = Call::new(0);
        call.screen.follow(None);
        call.screen.set_delay(1500);
        call.run(4.0);
        let asked = |call: &mut Call| call.stats()["video"]["video"]["asked"].as_u64().unwrap();
        let before = asked(&mut call);
        if is_broken {
            // The decoder is far behind the network. What waits for it is lost with this one.
            BROKEN.set(true);
        } else {
            // No packet of the pictures arrives for a second. That is too long to send them all again.
            let end = call.world.now + Duration::from_secs(1);
            call.world.fate = Some(Box::new(move |data| (data.len() < 600).then_some(Duration::ZERO)));
            while call.world.now < end {
                call.run(0.02);
            }
            call.world.fate = None;
            let count = call.count(0.4);
            assert!(count > 27.0, "{count}: nobody sees it yet");
        }
        call.run(1.8);
        let count = call.count(3.0);
        assert!(count > 28.0, "{is_broken}: {count} pictures in a second");
        let questions = asked(&mut call) - before;
        assert!((1..=4).contains(&questions), "{is_broken}: {questions} questions");
        let old = call.shown.last().map(|shown| shown.0 - shown.1).unwrap();
        assert!((1.45..1.7).contains(&old), "{is_broken}: {old} s");
    }
}
