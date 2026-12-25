//! Sound and pictures in a network with its own clock.

mod world;

use serde_json::{Value, json};
use std::sync::Arc;
use std::time::{Duration, Instant};
use vuegodot_webrtc_core::{AudioSink, VideoSink};
use world::{Fate, World};
use world::pictures::{IMAGES, SIZE, unit};

const FRAME: Duration = Duration::from_micros(33_333);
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

    fn send(&mut self) {
        let now = self.world.now;
        while self.start + FRAME * self.frames + self.encoding <= now {
            let captured = self.start + FRAME * self.frames;
            self.wants_key |= !self.world.take_type(0, "keyFrameWanted").is_empty();
            self.count = if self.wants_key { 4 } else { self.count + 1 };
            let is_key = std::mem::take(&mut self.wants_key) || self.count > 250;
            if is_key {
                self.count = 4;
            }
            let data = unit(self.count, is_key, if is_key { self.size * 5 } else { self.size });
            self.world.sides[0].peer.write(&self.mids[0], u64::from(self.frames) * 3000, None, data, captured);
            self.frames += 1;
        }
        while self.start + BLOCK * self.blocks <= now {
            let beeps = self.blocks % 100 < 10;
            let samples: Vec<i16> = (0..480).map(|n| if beeps { ((n as f64 / 48.0 * std::f64::consts::TAU).sin() * 12000.0) as i16 } else { 0 }).collect();
            self.world.sides[0].peer.speak(&self.mids[1], &samples, 48_000, now);
            self.blocks += 1;
        }
    }

    fn receive(&mut self) {
        let now = self.world.now;
        let time = |at: Instant| (at - self.start).as_secs_f64();
        while self.pulled <= now {
            let mut out = [[0.0; 2]; 480];
            self.loudspeaker.pull(&mut out, now);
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
            if let Some(picture) = self.screen.take(now) {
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
            let next = [self.start + FRAME * self.frames + self.encoding, self.start + BLOCK * self.blocks, self.pulled, self.refreshed];
            let wait = next.into_iter().min().unwrap().saturating_duration_since(self.world.now).max(Duration::from_micros(100));
            self.world.run(wait.as_secs_f64(), |_| false);
        }
    }

    fn first(&self) -> f64 {
        self.shown.first().expect("a picture").0
    }

    /// How much later the picture of a beep is on the screen than its sound in the ear, after this time.
    fn apart(&self, after: f64) -> Vec<f64> {
        let beeps = self.beeps.iter().filter(|beep| **beep > after);
        beeps
            .filter_map(|beep| {
                let second = (beep - 0.02).floor();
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
        let apart = call.apart(7.0);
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
