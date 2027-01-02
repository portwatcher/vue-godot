//! Scrolling, pointers, keys, focus, the top layer and text controls.

mod common;

use common::Page;
use vuegodot_css_core::engine::Env;
use vuegodot_css_core::input::{Align, Modifiers, PointerInput, PointerKind, TopKind, EVENTS};
use vuegodot_css_core::keys::Key;

const SHIFT: Modifiers = Modifiers { alt: false, ctrl: false, meta: false, shift: true };
const NAMED: [(&str, u32); 10] = [
    ("Escape", 1), ("Tab", 2), ("Backspace", 4), ("Enter", 5), ("Delete", 8), ("ArrowLeft", 15), ("ArrowUp", 16), ("ArrowRight", 17),
    ("ArrowDown", 18), ("End", 14),
];

/// Copy, paste and undo use another key on Apple systems.
fn primary() -> Modifiers {
    if cfg!(target_vendor = "apple") { Modifiers { meta: true, ..Default::default() } } else { Modifiers { ctrl: true, ..Default::default() } }
}

impl Page {
    /// Sends the waiting events and returns `type:target`. Types in `prevented` are prevented.
    fn drain(&mut self, prevented: &[&str]) -> Vec<String> {
        let mut out = Vec::new();
        while let Some(json) = self.engine.next_event() {
            let part = |from: &str| json.split_once(from).unwrap().1.split([',', '"', '}']).next().unwrap().to_string();
            let kind = part("\"type\":\"");
            out.push(format!("{kind}:{}", part("\"target\":")));
            self.engine.answer(prevented.contains(&&*kind));
        }
        out
    }
    fn listen_to_all(&mut self) {
        for kind in EVENTS.iter().filter(|k| !k.is_empty()) {
            self.engine.listen(1, kind, true);
        }
    }
    fn point(&mut self, phase: u32, kind: PointerKind, x: f32, y: f32) {
        let held = u32::from(phase == 0 || (phase == 1 && kind == PointerKind::Touch));
        let input = PointerInput { id: 1, kind, at: [x, y], button: if phase == 1 { -1 } else { 0 }, buttons: held, modifiers: Modifiers::default() };
        match phase {
            0 => self.engine.pointer_down(input),
            1 => self.engine.pointer_move(input),
            _ => self.engine.pointer_up(input),
        }
    }
    /// A button of the mouse goes down or up, by its number in `MouseEvent.button`.
    fn button(&mut self, button: i32, pressed: bool, x: f32, y: f32) -> Vec<String> {
        let bit = [1, 4, 2, 8, 16][button as usize];
        let input = PointerInput { id: 1, kind: PointerKind::Mouse, at: [x, y], button, buttons: if pressed { bit } else { 0 }, modifiers: Modifiers::default() };
        if pressed { self.engine.pointer_down(input) } else { self.engine.pointer_up(input) }
        self.drain(&[])
    }
    fn range(&mut self, id: u32) -> (u32, u32) {
        let (_, start, end) = self.text(id);
        (start, end)
    }
    fn select(&mut self, id: u32, start: u32, end: u32) {
        self.engine.set_text_state(self.engine.node_of(id), None, Some((start, end)));
    }
    /// An edit of a menu of the page. Gives the events, or nothing for an unknown type.
    fn edit(&mut self, kind: &str, text: &str, prevented: &[&str]) -> Option<Vec<String>> {
        let known = self.engine.edit_text(self.engine.node_of(2), kind, text);
        let events = self.drain(prevented);
        known.then_some(events)
    }
    fn tap(&mut self, kind: PointerKind, x: f32, y: f32) -> Vec<String> {
        self.point(0, kind, x, y);
        let mut out = self.drain(&[]);
        self.point(2, kind, x, y);
        out.extend(self.drain(&[]));
        out
    }
    fn press(&mut self, name: &str, modifiers: Modifiers) -> Vec<String> {
        let code = NAMED.iter().find(|(n, _)| *n == name).map(|(_, c)| c + (1 << 22));
        let typed = name.chars().next().unwrap() as u32;
        let key = match code {
            Some(code) => Key::new(code, code, 0, false, modifiers),
            None => Key::new(typed.to_ascii_uppercase_code(), 0, typed, false, modifiers),
        };
        self.engine.key(key, true);
        self.drain(&[])
    }
    fn type_text(&mut self, text: &str) {
        for c in text.chars() {
            self.press(&c.to_string(), Modifiers::default());
        }
    }
    fn text(&mut self, id: u32) -> (String, u32, u32) {
        let node = self.engine.node_of(id);
        self.engine.text_state(node).unwrap()
    }
    fn scroll(&self, id: u32) -> [f32; 2] {
        self.engine.scroll_of(self.engine.node_of(id))
    }
    fn frame(&mut self, now: f64) -> Vec<String> {
        self.engine.frame(now);
        let out = self.drain(&[]);
        self.flush();
        out
    }
    fn focused(&self) -> u32 {
        self.engine.public(self.engine.input.focused)
    }
}

trait Upper {
    fn to_ascii_uppercase_code(self) -> u32;
}
impl Upper for u32 {
    fn to_ascii_uppercase_code(self) -> u32 {
        char::from_u32(self).map_or(self, |c| c.to_ascii_uppercase() as u32)
    }
}

const SCROLLER: &str = "height: 100px; width: 100px; overflow: auto";

fn scroll_page() -> Page {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", SCROLLER),
        (3, 2, "div", "", "height: 400px; position: relative"),
        (4, 3, "div", "", "height: 20px; position: sticky; top: 5px"),
        (5, 1, "div", "", "height: 2000px"),
    ]);
    page.listen_to_all();
    page.flush();
    page
}

#[test]
fn a_wheel_scrolls_the_inner_box_first_and_then_the_page() {
    let mut page = scroll_page();
    page.engine.wheel([50.0, 50.0], [0.0, 120.0], false, Modifiers::default());
    assert_eq!(page.drain(&[]), ["wheel:4"].map(|_| "wheel:3".to_string()));
    assert_eq!(page.scroll(2), [0.0, 120.0]);
    page.engine.wheel([50.0, 50.0], [0.0, 900.0], false, Modifiers::default());
    page.drain(&[]);
    assert_eq!((page.scroll(2), page.scroll(1)), ([0.0, 300.0], [0.0, 0.0]));
    page.engine.wheel([50.0, 50.0], [0.0, 50.0], false, Modifiers::default());
    page.drain(&[]);
    assert_eq!(page.scroll(1), [0.0, 50.0]);
    page.engine.wheel([50.0, 10.0], [0.0, 50.0], false, Modifiers::default());
    page.drain(&["wheel"]);
    assert_eq!(page.scroll(1), [0.0, 50.0]);
}

/// A box of 300 px with content of 3000 px in a long page, and the time of the last frame.
fn wheel_page() -> (Page, f64) {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", "height: 300px; width: 400px; overflow: auto"),
        (3, 2, "div", "", "height: 3000px; width: 3000px"),
        (4, 1, "div", "", "height: 9000px"),
    ]);
    page.listen_to_all();
    page.flush();
    page.frame(1000.0);
    page.frame(1000.0 + CHROME_FRAME);
    page.drain(&[]);
    (page, 1000.0 + CHROME_FRAME)
}

/// Milliseconds between the pictures of Chrome when it gave the numbers in these tests.
const CHROME_FRAME: f64 = 17.5;

impl Page {
    fn notch(&mut self, delta: [f32; 2], modifiers: Modifiers) -> Vec<String> {
        self.engine.wheel([100.0, 100.0], delta, true, modifiers);
        self.drain(&[])
    }
    /// The places of a box in the next frames.
    fn way(&mut self, id: u32, axis: usize, now: &mut f64, frames: usize) -> Vec<f32> {
        (0..frames)
            .map(|_| {
                *now += CHROME_FRAME;
                self.engine.input.now = *now;
                self.frame(*now);
                self.scroll(id)[axis]
            })
            .collect()
    }
}

fn near(way: &[f32], chrome: &[f32], off: f32) {
    assert_eq!(way.len(), chrome.len());
    assert!(way.iter().zip(chrome).all(|(a, b)| (a - b).abs() <= off), "{way:?}\nChrome {chrome:?}");
}

#[test]
fn a_notch_of_the_wheel_moves_the_content_as_in_chrome() {
    let none = Modifiers::default();
    let (mut page, mut now) = wheel_page();
    page.notch([0.0, 100.0], none);
    assert_eq!(page.scroll(2), [0.0, 0.0]);
    near(&page.way(2, 1, &mut now, 12), &[1.0, 6.0, 14.0, 25.0, 39.0, 54.0, 68.0, 81.0, 91.0, 97.0, 100.0, 100.0], 1.0);
    assert_eq!((page.scroll(2)[1], page.way(2, 1, &mut now, 1)[0]), (100.0, 100.0), "exactly");
    // A longer way takes less time.
    let (mut page, mut now) = wheel_page();
    page.notch([0.0, 300.0], none);
    near(&page.way(2, 1, &mut now, 9), &[8.0, 33.0, 75.0, 132.0, 192.0, 243.0, 279.0, 297.0, 300.0], 4.0);
    // A second notch goes on with the speed.
    let (mut page, mut now) = wheel_page();
    page.notch([0.0, 100.0], none);
    page.way(2, 1, &mut now, 6);
    page.notch([0.0, 100.0], none);
    near(&page.way(2, 1, &mut now, 11), &[70.0, 87.0, 106.0, 125.0, 144.0, 161.0, 175.0, 186.0, 194.0, 198.0, 200.0], 3.0);
    // And back: it gets slower first. The largest difference is 5 ms of time at 3.6 px each.
    let (mut page, mut now) = wheel_page();
    page.notch([0.0, 300.0], none);
    page.way(2, 1, &mut now, 6);
    page.notch([0.0, -300.0], none);
    near(&page.way(2, 1, &mut now, 10), &[278.0, 288.0, 274.0, 237.0, 185.0, 126.0, 74.0, 34.0, 11.0, 3.0], 18.0);
    page.way(2, 1, &mut now, 3);
    assert_eq!(page.scroll(2), [0.0, 0.0]);
    // Two notches before the first frame.
    page.notch([0.0, 100.0], none);
    page.notch([0.0, 100.0], none);
    page.way(2, 1, &mut now, 13);
    assert_eq!(page.scroll(2), [0.0, 200.0]);
}

#[test]
fn a_notch_stays_with_its_box_and_never_skips_content() {
    let none = Modifiers::default();
    let (mut page, mut now) = wheel_page();
    // No more than what shows.
    page.notch([0.0, 900.0], none);
    page.way(2, 1, &mut now, 13);
    assert_eq!(page.scroll(2), [0.0, 300.0]);
    // While the box moves it keeps the wheel, also when it gets to its end. The next one is for the page.
    page.engine.scroll_to(page.engine.node_of(2), [0.0, 2550.0]);
    page.notch([0.0, 200.0], none);
    page.way(2, 1, &mut now, 3);
    page.notch([0.0, 200.0], none);
    page.way(2, 1, &mut now, 13);
    assert_eq!((page.scroll(2), page.scroll(1)), ([0.0, 2700.0], [0.0, 0.0]));
    page.notch([0.0, 200.0], none);
    page.way(2, 1, &mut now, 13);
    assert_eq!((page.scroll(2), page.scroll(1)), ([0.0, 2700.0], [0.0, 200.0]));
}

#[test]
fn a_script_moves_the_content_below_a_turning_wheel() {
    let none = Modifiers::default();
    let (mut page, mut now) = wheel_page();
    page.notch([0.0, 300.0], none);
    page.way(2, 1, &mut now, 5);
    let (node, before) = (page.engine.node_of(2), page.scroll(2)[1]);
    page.engine.scroll_toward(node, [0.0, before + 500.0], false, now);
    let next = page.way(2, 1, &mut now, 1)[0];
    assert!(next > before + 520.0 && next < before + 600.0, "it goes on from there: {before} {next}");
    page.way(2, 1, &mut now, 13);
    assert_eq!(page.scroll(2), [0.0, 800.0], "as in Chrome");
    // A smooth scroll of the page takes over.
    page.notch([0.0, 300.0], none);
    page.way(2, 1, &mut now, 3);
    page.engine.scroll_toward(node, [0.0, 0.0], true, now);
    page.way(2, 1, &mut now, 20);
    assert_eq!(page.scroll(2), [0.0, 0.0]);
}

#[test]
fn a_notch_ends_in_a_box_that_the_user_cannot_scroll_any_more() {
    let none = Modifiers::default();
    let (mut page, mut now) = wheel_page();
    page.notch([0.0, 100.0], none);
    page.way(2, 1, &mut now, 4);
    page.engine.set_attribute(2, "style", Some("height: 300px; width: 400px; overflow: hidden"));
    page.flush();
    let half = page.scroll(2)[1];
    assert!(half > 10.0 && half < 60.0, "{half}");
    // The next one is for the page.
    page.notch([0.0, 100.0], none);
    page.way(2, 1, &mut now, 14);
    assert_eq!([page.scroll(2), page.scroll(1)], [[0.0, 100.0]; 2], "as in Chrome");
}

#[test]
fn shift_turns_the_wheel_sideways_and_a_touch_pad_moves_at_once() {
    let (mut page, mut now) = wheel_page();
    page.engine.wheel([100.0, 100.0], [0.0, 100.0], true, SHIFT);
    let event = page.engine.next_event().unwrap();
    assert!(event.contains("\"deltaX\":100,\"deltaY\":0") && event.contains("\"shift\":true"), "{event}");
    page.engine.answer(false);
    page.way(2, 0, &mut now, 13);
    assert_eq!(page.scroll(2), [100.0, 0.0]);
    // macOS turns it itself.
    page.notch([-100.0, 0.0], SHIFT);
    let mut events = Vec::new();
    for _ in 0..14 {
        now += CHROME_FRAME;
        events.extend(page.frame(now));
    }
    assert_eq!(page.scroll(2), [0.0, 0.0]);
    assert_eq!(events.iter().filter(|e| *e == "scrollend:2").count(), 1, "{events:?}");
    page.engine.wheel([100.0, 100.0], [0.0, 30.0], false, SHIFT);
    page.drain(&[]);
    assert_eq!(page.scroll(2), [0.0, 30.0]);
    // Nothing moves when a listener keeps the wheel, and all at once for a user who wants no motion.
    page.engine.wheel([100.0, 100.0], [0.0, 100.0], true, Modifiers::default());
    page.drain(&["wheel"]);
    page.way(2, 1, &mut now, 3);
    assert_eq!(page.scroll(2), [0.0, 30.0]);
    page.engine.set_env(Env { width: 400.0, height: 800.0, dark: false, reduced_motion: true, hover: true });
    page.notch([0.0, 100.0], Modifiers::default());
    assert_eq!(page.scroll(2), [0.0, 130.0]);
}

#[test]
fn a_scroll_tells_how_far_the_content_went() {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", "height: 100px; width: 100px; overflow: auto; transform: scale(2)"),
        (3, 2, "div", "", "height: 400px"),
        (4, 1, "div", "", "height: 20px; transition: opacity 200ms linear"),
    ]);
    page.listen_to_all();
    page.flush();
    page.frame(0.0);
    let distance = |page: &mut Page, y: f32, now: f64| {
        let node = page.engine.node_of(2);
        page.engine.scroll_to(node, [0.0, y]);
        page.engine.frame(now);
        let mut out = None;
        while let Some(json) = page.engine.next_event() {
            if json.contains("\"scroll\"") {
                out = json.split_once("\"distance\":").map(|(_, rest)| rest.trim_end_matches('}').parse::<f32>().unwrap());
            }
            page.engine.answer(false);
        }
        out
    };
    assert_eq!(distance(&mut page, 30.0, 16.0), Some(60.0));
    assert_eq!(distance(&mut page, 10.0, 32.0), Some(40.0));
    // A transition can have moved something, also when it is over by now.
    page.engine.set_attribute(4, "style", Some("height: 20px; transition: opacity 200ms linear; opacity: 0"));
    for frame in 3..30 {
        page.frame(f64::from(frame) * 16.0);
    }
    assert_eq!(distance(&mut page, 20.0, 500.0), None);
    assert_eq!(distance(&mut page, 25.0, 516.0), Some(10.0));
}

#[test]
fn scroll_events_come_once_a_frame_and_boxes_move_without_layout() {
    let mut page = scroll_page();
    let node = page.engine.node_of(2);
    page.engine.stats = Default::default();
    page.engine.scroll_to(node, [0.0, 30.0]);
    page.engine.scroll_to(node, [0.0, 60.0]);
    assert_eq!(page.frame(16.0), ["scroll:2", "scrollend:2"]);
    assert_eq!(page.frame(32.0), [""; 0]);
    assert_eq!((page.engine.stats.painted, page.engine.stats.measured), (0, 0));
    assert_eq!(page.rect(3)[1], -60.0);
    assert_eq!(page.rect(4)[1], 5.0, "sticky");
    page.engine.scroll_to(node, [0.0, 1e9]);
    assert_eq!(page.scroll(2), [0.0, 300.0]);
    page.engine.set_attribute(3, "style", Some("height: 150px"));
    page.flush();
    assert_eq!(page.scroll(2), [0.0, 50.0], "shorter content");
}

#[test]
fn a_finger_scrolls_and_throws_the_content_and_does_not_click() {
    let mut page = scroll_page();
    page.engine.input.now = 0.0;
    page.point(0, PointerKind::Touch, 50.0, 90.0);
    assert_eq!(page.drain(&[]), ["pointerover:3", "pointerdown:3"]);
    for step in 1..=5 {
        page.engine.input.now = f64::from(step) * 16.0;
        page.point(1, PointerKind::Touch, 50.0, 90.0 - 10.0 * step as f32);
    }
    assert_eq!(page.drain(&[]), ["pointercancel:3", "pointerout:3"]);
    assert_eq!(page.scroll(2), [0.0, 42.0]);
    page.engine.input.now = 82.0;
    page.point(2, PointerKind::Touch, 50.0, 40.0);
    assert_eq!(page.drain(&[]), [""; 0]);
    assert_eq!(page.frame(100.0), ["scroll:2"]);
    let mut last = page.scroll(2)[1];
    let mut ended = false;
    for step in 1..200 {
        let events = page.frame(100.0 + 16.0 * f64::from(step));
        let next = page.scroll(2)[1];
        assert!(next >= last);
        last = next;
        ended |= events.contains(&"scrollend:2".to_string());
    }
    assert!(last > 100.0 && ended, "{last}");
}

#[test]
fn a_short_swipe_moves_the_page_when_the_frames_are_slow() {
    // Godot joins the drags of one frame and gives them out with that frame, so the times here are the times of the frames.
    let swipe = |frame: f64, drags: &[f32], leaves_with_last: bool| {
        let mut page = Page::new(&[(1, 0, "div", "", "height: 400px; overflow-y: auto"), (2, 1, "div", "", "height: 9000px")]);
        page.engine.frame(1000.0);
        let mut now = 1000.0;
        page.point(0, PointerKind::Touch, 50.0, 350.0);
        for (index, y) in drags.iter().enumerate() {
            now += frame;
            page.engine.input.now = now;
            page.point(1, PointerKind::Touch, 50.0, *y);
            if leaves_with_last && index + 1 == drags.len() {
                page.engine.input.now = now + 0.1;
                page.point(2, PointerKind::Touch, 50.0, *y);
            }
            page.engine.frame(now + 1.0);
        }
        if !leaves_with_last {
            now += frame;
            page.engine.input.now = now;
            page.point(2, PointerKind::Touch, 50.0, *drags.last().unwrap());
            page.engine.frame(now + 1.0);
        }
        for step in 1..=200 {
            page.engine.frame(now + f64::from(step) * 16.0);
        }
        page.engine.scroll_of(page.engine.node_of(1))[1]
    };
    let mut short = Vec::new();
    for frame in [16.0, 33.0, 60.0, 90.0] {
        for drags in [&[50.0][..], &[200.0, 50.0]] {
            for with_last in [true, false] {
                let moved = swipe(frame, drags, with_last);
                // The content follows the finger at least, without the part that tells a drag from a tap.
                if moved < 290.0 {
                    short.push(format!("frames of {frame} ms, drags to {drags:?}, up with the last drag {with_last}: moved {moved}"));
                }
            }
        }
    }
    assert!(short.is_empty(), "{short:#?}");
}

#[test]
fn a_swipe_throws_in_slow_frames_and_a_rest_does_not() {
    // Drags to y = 50 in `drags`, then frames without a move, then the release.
    let swipe = |frame: f64, drags: &[f32], rests: u32| {
        let mut page = Page::new(&[(1, 0, "div", "", "height: 400px; overflow-y: auto"), (2, 1, "div", "", "height: 9000px")]);
        let mut now = 1000.0;
        page.engine.frame(now);
        page.point(0, PointerKind::Touch, 50.0, 350.0);
        page.engine.frame(now);
        for y in drags {
            now += frame;
            page.engine.input.now = now;
            page.point(1, PointerKind::Touch, 50.0, *y);
            page.engine.frame(now);
        }
        let held = page.scroll(1)[1];
        for _ in 0..rests {
            now += frame;
            page.engine.frame(now);
        }
        now += frame;
        page.engine.input.now = now;
        page.point(2, PointerKind::Touch, 50.0, 50.0);
        for step in 0..200 {
            page.engine.frame(now + f64::from(step) * 16.0);
        }
        (held, page.scroll(1)[1])
    };
    for frame in [16.0, 33.0, 60.0, 90.0, 150.0] {
        for drags in [&[50.0][..], &[200.0, 50.0], &[300.0, 200.0, 100.0, 50.0]] {
            let (held, thrown) = swipe(frame, drags, 0);
            assert!((290.0..=300.0).contains(&held), "frames of {frame} ms, {drags:?}: {held} below the finger");
            assert!(thrown > held + 5.0, "frames of {frame} ms, {drags:?}: {held}, then {thrown}");
            let (held, rested) = swipe(frame, drags, 4);
            assert_eq!(rested, held, "frames of {frame} ms, {drags:?}, a rest");
        }
    }
}

/// A list of 90,000 pixels, a finger that moves by `path(ms)` until `leaves`, and frames whose work starts up to `shake` ms late.
/// Returns the scroll position after each frame, from the first move on.
fn throw(period: f64, shake: f64, leaves: f64, frames: usize, path: impl Fn(f64) -> f64) -> Vec<f32> {
    let mut page = Page::new(&[(1, 0, "div", "", "height: 800px; overflow-y: auto"), (2, 1, "div", "", "height: 90000px")]);
    let mut random = 7u32;
    let (mut down, mut out) = (false, Vec::new());
    for frame in 0..frames {
        random = random.wrapping_mul(1_103_515_245).wrapping_add(12345);
        let now = 1000.0 + frame as f64 * period + shake * f64::from(random >> 16 & 0x7fff) / 32768.0;
        let since = frame as f64 * period - 20.0 * period;
        page.engine.input.now = now;
        if since >= 0.0 && !down && since < leaves {
            page.point(0, PointerKind::Touch, 50.0, 700.0);
            down = true;
        } else if down && since < leaves + period {
            page.point(1, PointerKind::Touch, 50.0, 700.0 - path(since.min(leaves)) as f32);
        }
        if down && since >= leaves {
            page.point(2, PointerKind::Touch, 50.0, 700.0 - path(leaves) as f32);
            down = false;
        }
        page.engine.frame(now);
        if since > 0.0 {
            out.push(page.scroll(1)[1]);
        }
    }
    out
}

#[test]
fn a_throw_goes_evenly_when_the_frames_start_unevenly() {
    for period in [1000.0 / 60.0, 1000.0 / 90.0, 1000.0 / 120.0] {
        let at = throw(period, 0.45 * period, 100.0, 90, |t| 3.0 * t);
        let steps: Vec<f32> = at.windows(2).map(|w| w[1] - w[0]).skip((100.0 / period) as usize + 2).collect();
        // Without a shake each step is a little shorter than the one before.
        let worst = steps.windows(2).map(|w| (w[1] - w[0]).abs() / w[0]).fold(0.0, f32::max);
        assert!(steps[0] > 10.0 && worst < 0.15, "frames of {period:.1} ms: two steps differ by {:.0} %: {:?}", 100.0 * worst, &steps[..12]);
    }
}

#[test]
fn rows_far_from_the_screen_are_not_drawn() {
    let ids: Vec<u32> = (10..210).collect();
    let mut nodes = vec![(1, 0, "div", "", ""), (2, 1, "div", "", "height: 700px; overflow-y: auto"), (3, 2, "div", "", ""), (4, 3, "div", "", "height: 50px")];
    nodes.extend(ids.iter().map(|id| (*id, 3, "div", "", "height: 100px; position: relative")));
    // One row holds a box that reaches far out of it, and one a box that sticks.
    nodes.extend([(300, 100, "div", "", "position: absolute; margin-top: -9000px; height: 10px; width: 10px"), (301, 150, "div", "", "position: sticky; top: 0")]);
    let mut page = Page::new(&nodes);
    page.flush();
    let shown = |page: &Page| -> Vec<u32> {
        let log = page.log.borrow();
        let hidden = |id: &u32| log.hidden.contains(&page.engine.item_of(page.engine.node_of(*id)));
        ids.iter().copied().filter(|id| !hidden(id)).collect()
    };
    let near = |from: u32, to: u32| -> Vec<u32> {
        let mut all: Vec<u32> = (from..to).chain([100, 150]).collect();
        all.sort();
        all.dedup();
        all
    };
    // 200 px more than the box shows.
    assert_eq!(shown(&page), near(10, 19));
    let scroller = page.engine.node_of(2);
    page.engine.scroll_to(scroller, [0.0, 5050.0]);
    assert_eq!(shown(&page), near(57, 70));
    // A row that moves without a paint shows from then on.
    page.engine.set_attribute(200, "style", Some("height: 100px; transition: transform 100ms linear"));
    page.flush();
    assert!(!shown(&page).contains(&200));
    page.engine.frame(0.0);
    page.engine.set_attribute(200, "style", Some("height: 100px; transition: transform 100ms linear; transform: translateY(-14000px)"));
    page.flush();
    for frame in 1..=10 {
        page.engine.frame(f64::from(frame) * 16.0);
        page.flush();
    }
    assert!(shown(&page).contains(&200));
    // A list that no longer scrolls shows everything.
    page.engine.set_attribute(2, "style", Some(""));
    page.engine.set_env(Env { width: 400.0, height: 90000.0, dark: false, reduced_motion: false, hover: true });
    page.flush();
    assert_eq!(shown(&page).len(), 200);
}

#[test]
fn a_row_that_moved_in_is_found_before_the_next_paint() {
    let mut nodes = vec![(1, 0, "div", "", ""), (2, 1, "div", "", "height: 700px; overflow-y: auto"), (3, 2, "div", "", "height: 5000px")];
    nodes.extend((10..110).map(|id| (id, 2, "div", "", "height: 100px")));
    let mut page = Page::new(&nodes);
    page.listen_to_all();
    page.flush();
    let below = |page: &Page| page.engine.public(page.engine.hit_test([50.0, 150.0]));
    assert_eq!(below(&page), 3);
    page.engine.set_attribute(3, "style", Some("height: 0px"));
    // `elementFromPoint` and a press ask after the layout, and nothing is painted yet.
    page.engine.update();
    assert_eq!(below(&page), 11);
    page.point(0, PointerKind::Mouse, 50.0, 150.0);
    assert_eq!(page.drain(&[]), ["pointerover:11", "pointerdown:11", "selectstart:11"]);
    page.flush();
    assert_eq!(below(&page), 11);
}

#[test]
fn nothing_stands_still_between_the_finger_and_the_throw() {
    let period = 1000.0 / 60.0;
    // The finger leaves with its last move, and one frame later.
    for later in [0, 1] {
        let mut page = Page::new(&[(1, 0, "div", "", "height: 800px; overflow-y: auto"), (2, 1, "div", "", "height: 90000px")]);
        let mut at = Vec::new();
        for frame in 0..14 {
            let now = 1000.0 + f64::from(frame) * period;
            page.engine.input.now = now;
            let y = |frame: i32| 700.0 - 50.0 * frame as f32;
            match frame {
                0 => page.point(0, PointerKind::Touch, 50.0, y(0)),
                1..=6 => page.point(1, PointerKind::Touch, 50.0, y(frame)),
                _ => {}
            }
            if frame == 6 + later {
                page.point(2, PointerKind::Touch, 50.0, y(6));
            }
            page.engine.frame(now);
            at.push(page.scroll(1)[1]);
        }
        let steps: Vec<f32> = at.windows(2).map(|w| w[1] - w[0]).collect();
        assert!(steps[2..9].iter().all(|s| (40.0..56.0).contains(s)), "released {later} frames after the last move: {steps:?}");
    }
}

#[test]
fn a_throw_goes_on_from_where_a_script_puts_the_content() {
    // As in Chrome. A list that corrects its scroll position while it moves needs this.
    let run = |set: Option<f32>| {
        let mut page = Page::new(&[(1, 0, "div", "", "height: 800px; overflow-y: auto"), (2, 1, "div", "", "height: 90000px")]);
        page.flush();
        let node = page.engine.node_of(1);
        page.engine.scroll_to(node, [0.0, 5000.0]);
        page.engine.fling(node, [0.0, 2000.0], 0.0, false);
        let mut before = 0.0;
        for frame in 0..200 {
            if let (20, Some(to)) = (frame, set) {
                before = page.scroll(1)[1];
                page.engine.scroll_toward(node, [0.0, to], false, f64::from(frame) * 16.0);
            }
            page.engine.frame(f64::from(frame) * 16.0);
        }
        (before, page.scroll(1)[1])
    };
    let (_, end) = run(None);
    for to in [0.0, 7000.0] {
        let (before, moved) = run(Some(to));
        assert!((moved - to - (end - before)).abs() < 1.0, "{} px were left, and it went {} px", end - before, moved - to);
    }
}

#[test]
fn a_finger_ends_every_throw_and_still_clicks_outside_of_it() {
    // As in Chrome: a finger ends a throw wherever it comes down, a mouse and a script do not.
    let run = |kind: PointerKind, y: f32| {
        let mut page = Page::new(&[
            (1, 0, "main", "", ""),
            (2, 1, "div", "", "height: 300px; overflow-y: auto"),
            (3, 2, "div", "", "height: 90000px"),
            (4, 1, "button", "", "display: block; width: 100%; height: 100px"),
            (5, 1, "div", "", "height: 300px; overflow-y: auto"),
            (6, 5, "div", "", "height: 90000px"),
        ]);
        page.flush();
        page.listen_to_all();
        let node = page.engine.node_of(2);
        page.engine.fling(node, [0.0, 3000.0], 0.0, false);
        for frame in 0..10 {
            page.frame(f64::from(frame) * 16.0);
        }
        let before = page.scroll(2)[1];
        assert!(before > 0.0);
        let mut events = page.tap(kind, 100.0, y);
        for frame in 10..40 {
            events.extend(page.frame(f64::from(frame) * 16.0));
        }
        (page.scroll(2)[1] - before, events.join("\n"))
    };
    for (place, y) in [("the button", 350.0), ("another box that scrolls", 550.0)] {
        let (moved, events) = run(PointerKind::Touch, y);
        assert_eq!(moved, 0.0, "a finger on {place}");
        assert!(events.contains("click"), "a finger on {place} clicks: {events}");
        assert!(events.contains("scrollend"), "a finger on {place}: {events}");
    }
    let (moved, events) = run(PointerKind::Touch, 150.0);
    assert_eq!(moved, 0.0);
    assert!(!events.contains("click"), "the tap only stops the content below it: {events}");
    assert!(run(PointerKind::Mouse, 350.0).0 > 100.0);
}

#[test]
fn a_finger_elsewhere_leaves_the_smooth_scroll_of_a_script() {
    let mut page = Page::new(&[
        (1, 0, "main", "", ""),
        (2, 1, "div", "", "height: 300px; overflow-y: auto"),
        (3, 2, "div", "", "height: 90000px"),
        (4, 1, "button", "", "display: block; width: 100%; height: 100px"),
    ]);
    page.flush();
    let node = page.engine.node_of(2);
    page.engine.scroll_toward(node, [0.0, 5000.0], true, 0.0);
    page.engine.frame(0.0);
    page.tap(PointerKind::Touch, 100.0, 350.0);
    for frame in 1..40 {
        page.engine.frame(f64::from(frame) * 16.0);
    }
    assert_eq!(page.scroll(2)[1], 5000.0);
}

#[test]
fn a_throw_ends_where_the_user_cannot_scroll() {
    // As in Chrome, where a page can end a throw like this. The box can scroll again later, but the throw is over.
    const WIDE: &str = "height: 800px; width: 400px; overflow: auto";
    let run = |hidden: &str, frames: i32| {
        let mut page = Page::new(&[(1, 0, "main", "", ""), (2, 1, "div", "", WIDE), (3, 2, "div", "", "width: 90000px; height: 90000px")]);
        page.listen_to_all();
        page.flush();
        let node = page.engine.node_of(2);
        page.engine.fling(node, [2000.0, 2000.0], 0.0, false);
        for frame in 0..10 {
            page.frame(f64::from(frame) * 16.0);
        }
        let before = page.scroll(2);
        let mut ends = Vec::new();
        page.engine.set_attribute(2, "style", Some(&format!("{WIDE}; {hidden}")));
        for frame in 10..60 {
            if frame == 10 + frames {
                page.engine.set_attribute(2, "style", Some(WIDE));
            }
            ends.extend(page.frame(f64::from(frame) * 16.0).into_iter().filter(|e| e.starts_with("scrollend")).map(|_| frame));
        }
        let after = page.scroll(2);
        // One `scrollend`: at once when the whole throw ends, and not yet when an axis goes on.
        let over = hidden == "overflow: hidden" && frames > 0;
        assert_eq!(ends, if over { vec![10] } else { vec![] }, "{hidden} for {frames} frames");
        [after[0] - before[0] > 100.0, after[1] - before[1] > 100.0]
    };
    for frames in [1, 100] {
        assert_eq!(run("overflow: hidden", frames), [false, false], "hidden for {frames} frames");
        assert_eq!(run("overflow-y: hidden", frames), [true, false], "hidden for {frames} frames");
        assert_eq!(run("overflow-x: hidden", frames), [false, true], "hidden for {frames} frames");
    }
    assert_eq!(run("overflow: hidden", 0), [true, true], "no frame has seen it");
    assert_eq!(run("touch-action: none", 100), [true, true]);
}

#[test]
fn a_script_scrolls_smoothly_where_the_user_cannot() {
    let mut page = Page::new(&[(1, 0, "div", "", "height: 800px; overflow: hidden"), (2, 1, "div", "", "height: 90000px")]);
    page.flush();
    let node = page.engine.node_of(1);
    page.engine.scroll_toward(node, [0.0, 5000.0], true, 0.0);
    for frame in 0..40 {
        page.frame(f64::from(frame) * 16.0);
    }
    assert_eq!(page.scroll(1)[1], 5000.0);
}

#[test]
fn a_throw_is_even_soon_after_a_long_frame_or_another_display_rate() {
    let (slow, fast) = (1000.0 / 60.0, 1000.0 / 120.0);
    for (name, before) in [
        ("the first frame of an app", vec![400.0]),
        ("two of them", vec![400.0, 90.0]),
        ("60 Hz before", vec![slow; 90]),
        ("a very short frame", vec![1.0]),
        ("a break", [vec![fast; 60], vec![5000.0]].concat()),
    ] {
        let mut page = Page::new(&[(1, 0, "div", "", "height: 800px; overflow-y: auto"), (2, 1, "div", "", "height: 90000px")]);
        page.flush();
        let node = page.engine.node_of(1);
        let mut now = 0.0;
        page.engine.frame(now);
        for length in before.into_iter().chain([fast; 10]) {
            now += length;
            page.engine.frame(now);
        }
        page.engine.fling(node, [0.0, 4000.0], now, true);
        let mut at = Vec::new();
        for frame in 0..60 {
            // The work of a frame starts up to 2 ms late.
            page.engine.frame(now + f64::from(frame + 1) * fast + f64::from(frame * 7 % 5) * 0.5);
            at.push(page.scroll(1)[1]);
        }
        let steps: Vec<f32> = at.windows(2).map(|w| w[1] - w[0]).collect();
        let even = steps.windows(2).all(|w| (0.85..1.12).contains(&(w[1] / w[0])));
        assert!(even, "{name}: {steps:.1?}");
    }
}

#[test]
fn a_throw_never_waits_for_the_clock_when_frames_are_dropped() {
    let period = 1000.0 / 60.0;
    let mut page = Page::new(&[(1, 0, "div", "", "height: 800px; overflow-y: auto"), (2, 1, "div", "", "height: 900000px")]);
    page.flush();
    let node = page.engine.node_of(1);
    let mut random = 7u32;
    let mut next = || {
        random = random.wrapping_mul(1_103_515_245).wrapping_add(12345);
        f64::from(random >> 16 & 0x7fff) / 32768.0
    };
    let (mut tick, mut stops) = (0, 0);
    for frame in 0..3000 {
        // Forty frames of hard work, where most pictures miss their turn, then forty without.
        tick += 1;
        while frame / 40 % 2 == 0 && next() < 0.7 {
            tick += 1;
        }
        let now = f64::from(tick) * period + 5.0 * next();
        if frame % 20 == 0 {
            page.engine.scroll_to(node, [0.0, 0.0]);
            page.engine.fling(node, [0.0, 8000.0], now, true);
        }
        let before = page.scroll(1)[1];
        page.engine.frame(now);
        stops += u32::from(frame % 20 > 1 && page.scroll(1)[1] - before < 1.0);
    }
    assert_eq!(stops, 0, "frames without a move");
}

#[test]
fn a_finger_that_gets_faster_throws_with_its_last_speed() {
    // 3000 px in a second at the end of 80 ms, 1500 on the way. Android throws such a list 1,300 px far.
    let at = throw(1000.0 / 60.0, 0.0, 83.0, 400, |t| 3.0 * t * t / 83.0 / 2.0);
    let far = at[at.len() - 1] - 125.0;
    assert!((850.0..1400.0).contains(&far), "thrown {far} px");
}

/// Finger `id` at a place of the scroll page: 0 down, 1 moves, 2 up.
fn finger(page: &mut Page, id: i32, phase: u32, y: f32) {
    let input = PointerInput { id, kind: PointerKind::Touch, at: [20.0 * id as f32, y], button: if phase == 1 { -1 } else { 0 }, buttons: u32::from(phase != 2), modifiers: Modifiers::default() };
    match phase {
        0 => page.engine.pointer_down(input),
        1 => page.engine.pointer_move(input),
        _ => page.engine.pointer_up(input),
    }
}

#[test]
fn two_fingers_scroll_as_far_as_one() {
    let mut page = scroll_page();
    for id in [1, 2] {
        finger(&mut page, id, 0, 90.0);
    }
    for y in [70.0, 50.0, 30.0] {
        for id in [1, 2] {
            finger(&mut page, id, 1, y);
        }
    }
    assert_eq!(page.scroll(2), [0.0, 52.0], "60 px without the 8 of the start");
    let events = page.drain(&[]);
    assert_eq!(events.iter().filter(|e| *e == "pointercancel:3").count(), 2, "{events:?}");
    // The other one goes on when the first one is gone, from where it is.
    finger(&mut page, 1, 2, 30.0);
    finger(&mut page, 2, 1, 20.0);
    assert_eq!(page.scroll(2), [0.0, 62.0]);
    finger(&mut page, 2, 2, 20.0);
    let events = page.drain(&[]);
    assert!(!events.iter().any(|e| e.starts_with("click") || e.starts_with("pointerup")), "{events:?}");
}

#[test]
fn a_finger_that_rests_on_a_box_does_not_tap_when_another_one_scrolls_it() {
    let mut page = scroll_page();
    finger(&mut page, 1, 0, 60.0);
    finger(&mut page, 2, 0, 90.0);
    finger(&mut page, 2, 1, 40.0);
    // Comes while the box scrolls.
    finger(&mut page, 3, 0, 60.0);
    for id in [1, 3, 2] {
        finger(&mut page, id, 2, 60.0);
    }
    let events = page.drain(&[]);
    assert!(!events.iter().any(|e| e.starts_with("click")), "{events:?}");
    assert_eq!(page.scroll(2)[0], 0.0);
}

#[test]
fn a_finger_beside_the_box_still_presses_when_another_one_scrolls_it() {
    let mut page = scroll_page();
    finger(&mut page, 1, 0, 300.0);
    finger(&mut page, 2, 0, 90.0);
    finger(&mut page, 2, 1, 40.0);
    page.drain(&[]);
    finger(&mut page, 1, 2, 300.0);
    assert!(page.drain(&[]).iter().any(|e| e == "click:5"));
}

#[test]
fn touch_action_none_gives_the_drag_to_the_listener() {
    let mut page = scroll_page();
    page.engine.set_attribute(3, "style", Some("height: 400px; touch-action: none"));
    page.flush();
    page.point(0, PointerKind::Touch, 50.0, 90.0);
    page.point(1, PointerKind::Touch, 50.0, 40.0);
    page.point(2, PointerKind::Touch, 50.0, 40.0);
    assert_eq!(page.drain(&[]), ["pointerover:3", "pointerdown:3", "pointermove:3", "pointerup:3", "pointerout:3"]);
    assert_eq!(page.scroll(2), [0.0, 0.0]);
}

#[test]
fn touch_action_can_allow_one_direction_of_an_axis() {
    let moved = |allowed: &str, to: f32| {
        let mut page = scroll_page();
        page.engine.set_attribute(3, "style", Some(&format!("height: 400px; touch-action: {allowed}")));
        page.flush();
        page.engine.scroll_to(page.engine.node_of(2), [0.0, 50.0]);
        page.point(0, PointerKind::Touch, 50.0, 60.0);
        page.point(1, PointerKind::Touch, 50.0, to);
        page.scroll(2)[1] - 50.0
    };
    assert!(moved("pan-down", 20.0) > 0.0);
    assert_eq!(moved("pan-down", 90.0), 0.0);
    assert!(moved("pan-up", 90.0) < 0.0);
    assert_eq!(moved("pan-up", 20.0), 0.0);
}

/// Three pages side by side, each with a list. Swipes by the drags, one for each frame, and returns where the pager rests.
fn pages_after(style: &str, from: [f32; 2], drags: &[[f32; 2]], start: f32) -> [f32; 2] {
    let pages = format!("flex: none; width: 200px; height: 300px; overflow-y: auto; {style}");
    let mut page = Page::new(&[
        (9, 0, "div", "", ""),
        (1, 9, "div", "", "display: flex; width: 200px; overflow-x: auto; scroll-snap-type: x mandatory"),
        (2, 1, "div", "", &pages),
        (3, 1, "div", "", &pages),
        (4, 1, "div", "", &pages),
        (5, 2, "div", "", "height: 2000px"),
        (6, 3, "div", "", "height: 2000px"),
    ]);
    page.engine.frame(0.0);
    page.engine.scroll_to(page.engine.node_of(1), [start, 0.0]);
    page.point(0, PointerKind::Touch, from[0], from[1]);
    let (mut now, mut last) = (0.0, from);
    for at in drags {
        now += 16.0;
        page.engine.input.now = now;
        page.point(1, PointerKind::Touch, at[0], at[1]);
        page.engine.frame(now);
        last = *at;
    }
    page.engine.input.now = now + 1.0;
    page.point(2, PointerKind::Touch, last[0], last[1]);
    for _ in 0..60 {
        now += 16.0;
        page.engine.frame(now);
    }
    [page.scroll(1)[0], page.scroll(2)[1]]
}

#[test]
fn a_swipe_goes_to_the_next_page_and_a_slow_drag_to_the_nearest_one() {
    let stop = "scroll-snap-align: start; scroll-snap-stop: always";
    let fast: Vec<[f32; 2]> = (1..=4).map(|i| [180.0 - 20.0 * i as f32, 100.0]).collect();
    assert_eq!(pages_after(stop, [180.0, 100.0], &fast, 0.0), [200.0, 0.0]);
    let back: Vec<[f32; 2]> = (1..=4).map(|i| [20.0 + 20.0 * i as f32, 100.0]).collect();
    assert_eq!(pages_after(stop, [20.0, 100.0], &back, 200.0), [0.0, 0.0]);
    let slow = |way: f32| (1..=100).map(|i| [190.0 - way * i as f32 / 100.0, 100.0]).collect::<Vec<[f32; 2]>>();
    assert_eq!(pages_after(stop, [190.0, 100.0], &slow(80.0), 0.0), [0.0, 0.0]);
    assert_eq!(pages_after(stop, [190.0, 100.0], &slow(150.0), 0.0), [200.0, 0.0]);
}

#[test]
fn a_swipe_goes_past_pages_that_do_not_stop_it() {
    let fast: Vec<[f32; 2]> = (1..=3).map(|i| [190.0 - 55.0 * i as f32, 100.0]).collect();
    assert_eq!(pages_after("scroll-snap-align: start", [190.0, 100.0], &fast, 0.0)[0], 400.0);
    assert_eq!(pages_after("scroll-snap-align: start; scroll-snap-stop: always", [190.0, 100.0], &fast, 0.0)[0], 200.0);
}

#[test]
fn a_list_in_a_page_takes_the_swipes_along_it() {
    let down: Vec<[f32; 2]> = (1..=5).map(|i| [100.0 + i as f32, 200.0 - 20.0 * i as f32]).collect();
    let [across, along] = pages_after("scroll-snap-align: start", [100.0, 200.0], &down, 0.0);
    assert_eq!(across, 0.0);
    assert!(along > 90.0, "{along}");
}

#[test]
fn a_finger_that_stops_a_snap_leaves_no_page_halfway() {
    let page_style = "flex: none; width: 200px; height: 300px; scroll-snap-align: start";
    let mut page = Page::new(&[
        (9, 0, "div", "", ""),
        (1, 9, "div", "", "display: flex; width: 200px; overflow-x: auto; scroll-snap-type: x mandatory"),
        (2, 1, "div", "", page_style),
        (3, 1, "div", "", page_style),
    ]);
    page.engine.frame(0.0);
    let node = page.engine.node_of(1);
    page.engine.scroll_toward(node, [200.0, 0.0], true, 0.0);
    for step in 1..=9 {
        page.engine.frame(16.0 * f64::from(step));
    }
    page.engine.input.now = 145.0;
    page.point(0, PointerKind::Touch, 100.0, 100.0);
    let held = page.scroll(1)[0];
    assert!(held > 10.0 && held < 190.0, "{held}");
    page.point(2, PointerKind::Touch, 100.0, 100.0);
    for step in 10..60 {
        page.engine.frame(16.0 * f64::from(step));
    }
    assert!([0.0, 200.0].contains(&page.scroll(1)[0]), "{held}, then {}", page.scroll(1)[0]);
}

#[test]
fn scroll_into_view_moves_every_scroller() {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", "height: 1000px"),
        (3, 1, "div", "", "height: 100px; overflow: auto"),
        (4, 3, "div", "", "height: 500px"),
        (5, 3, "div", "", "height: 20px"),
        (6, 1, "div", "", "height: 3000px"),
    ]);
    page.flush();
    let node = page.engine.node_of(5);
    page.engine.scroll_into_view(node, [Align::Nearest, Align::Nearest], false);
    assert_eq!((page.scroll(3), page.scroll(1)), ([0.0, 420.0], [0.0, 300.0]));
    page.engine.scroll_into_view(node, [Align::Nearest, Align::Start], false);
    assert_eq!(page.rect(5)[1], 0.0);
}

fn button_page() -> Page {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "button", "", "display: block; height: 50px; width: 100px"),
        (3, 2, "span", "", "display: block; height: 20px"),
        (4, 1, "button", "", "display: block; height: 50px; width: 100px"),
        (5, 1, "div", "", "height: 50px; width: 100px; border-radius: 25px"),
        (6, 5, "div", "", "height: 50px; width: 50px; pointer-events: none"),
    ]);
    page.listen_to_all();
    page.flush();
    page
}

#[test]
fn hit_tests_follow_radius_transform_and_pointer_events() {
    let mut page = button_page();
    let at = |page: &Page, x: f32, y: f32| page.engine.public(page.engine.hit_test([x, y]));
    assert_eq!([at(&page, 10.0, 10.0), at(&page, 10.0, 40.0), at(&page, 10.0, 60.0)], [3, 2, 4]);
    assert_eq!([at(&page, 1.0, 101.0), at(&page, 25.0, 125.0)], [1, 5]);
    page.engine.set_attribute(4, "style", Some("display: block; height: 50px; width: 100px; transform: translate(200px, 0) scale(2)"));
    page.flush();
    assert_eq!([at(&page, 10.0, 60.0), at(&page, 160.0, 30.0)], [1, 4]);
}

#[test]
fn a_click_goes_to_the_common_ancestor_and_moves_the_focus() {
    let mut page = button_page();
    let events = page.tap(PointerKind::Mouse, 10.0, 10.0);
    assert_eq!(events, ["pointerover:3", "pointerdown:3", "focusin:2", "pointerup:3", "click:3"]);
    page.point(0, PointerKind::Mouse, 10.0, 10.0);
    page.point(2, PointerKind::Mouse, 10.0, 45.0);
    assert_eq!(page.drain(&[]), ["pointerdown:3", "pointerout:3", "pointerover:2", "pointerup:2", "click:2"]);
    page.engine.set_attribute(4, "disabled", Some(""));
    assert_eq!(page.tap(PointerKind::Mouse, 10.0, 60.0), ["pointerout:2", "pointerover:4", "pointerdown:4", "focusout:2", "pointerup:4"]);
}

#[test]
fn a_tap_in_a_frame_that_takes_long_is_no_long_press() {
    let mut page = button_page();
    page.frame(0.0);
    page.point(0, PointerKind::Touch, 10.0, 60.0);
    page.drain(&[]);
    // The release waits in the queue of the caller, who worked for 700 ms and could not hand it over yet.
    assert_eq!(page.frame(700.0), [""; 0]);
    page.point(2, PointerKind::Touch, 10.0, 60.0);
    assert!(page.drain(&[]).contains(&"click:4".to_string()));
    // A finger that stays is a long press, one frame after its time.
    page.point(0, PointerKind::Touch, 10.0, 60.0);
    page.drain(&[]);
    assert_eq!(page.frame(1190.0), [""; 0]);
    assert_eq!(page.frame(1206.0), [""; 0]);
    assert_eq!(page.frame(1222.0), ["contextmenu:4"]);
    page.point(2, PointerKind::Touch, 10.0, 60.0);
    assert!(!page.drain(&[]).contains(&"click:4".to_string()));
    // A release without its press clicks nothing.
    page.point(2, PointerKind::Touch, 10.0, 60.0);
    assert!(!page.drain(&[]).contains(&"click:4".to_string()));
}

#[test]
fn a_tap_clicks_what_is_under_the_finger_when_it_leaves() {
    for kind in [PointerKind::Touch, PointerKind::Mouse] {
        let mut page = button_page();
        page.point(0, kind, 10.0, 60.0);
        page.drain(&[]);
        // The page is drawn again while the finger is down: another button takes the place.
        page.engine.remove(4);
        page.engine.create_element(7, "button");
        page.engine.insert(7, 1, 5);
        page.engine.set_attribute(7, "style", Some("display: block; height: 50px; width: 100px"));
        page.point(2, kind, 10.0, 60.0);
        let events = page.drain(&[]);
        // As in Chrome, a mouse clicks only what holds the press and the release.
        let target = if kind == PointerKind::Touch { "click:7" } else { "click:1" };
        assert!(events.contains(&target.to_string()), "{events:?}");
    }
}

#[test]
fn a_tap_has_the_order_of_a_browser_and_prevented_pointerdown_keeps_the_focus() {
    let mut page = button_page();
    let events = page.tap(PointerKind::Touch, 10.0, 60.0);
    assert_eq!(events, ["pointerover:4", "pointerdown:4", "pointerup:4", "pointerout:4", "focusin:4", "click:4"]);
    page.point(0, PointerKind::Touch, 10.0, 10.0);
    page.drain(&["pointerdown"]);
    page.point(2, PointerKind::Touch, 10.0, 10.0);
    page.drain(&[]);
    assert_eq!(page.focused(), 4);
    // The caller can also decide while the finger leaves, where browsers send `mousedown`.
    for kind in ["pointerup", "pointerout"] {
        page.engine.blur();
        page.drain(&[]);
        page.point(0, PointerKind::Touch, 10.0, 60.0);
        page.point(2, PointerKind::Touch, 10.0, 60.0);
        let events = page.drain(&[kind]);
        assert!(events.contains(&"click:4".to_string()) && !events.contains(&"focusin:4".to_string()), "{events:?}");
    }
    assert!(page.tap(PointerKind::Touch, 10.0, 60.0).contains(&"focusin:4".to_string()));
}

#[test]
fn hover_and_active_are_set_before_the_event() {
    let mut page = button_page();
    page.point(0, PointerKind::Mouse, 10.0, 10.0);
    let state = |page: &Page, id: u32| page.engine.nodes[page.engine.node_of(id) as usize].element.as_ref().unwrap().state & 3;
    assert_eq!([state(&page, 1), state(&page, 2), state(&page, 3), state(&page, 4)], [3, 3, 3, 0]);
    page.point(2, PointerKind::Mouse, 10.0, 60.0);
    page.point(1, PointerKind::Mouse, 10.0, 60.0);
    assert_eq!([state(&page, 1), state(&page, 2), state(&page, 4)], [1, 0, 1]);
}

/// Two boxes in a scroller of 100 px, each with its own cursor.
fn cursor_page() -> Page {
    let mut page = Page::new(&[
        (1, 0, "div", "", "cursor: wait"),
        (2, 1, "div", "", SCROLLER),
        (3, 2, "div", "", "height: 100px; cursor: pointer"),
        (4, 2, "div", "", "height: 400px; cursor: url(a.png) 2 3, col-resize"),
        (5, 1, "div", "", "height: 50px; cursor: wrong"),
    ]);
    page.listen_to_all();
    page.flush();
    page.frame(0.0);
    page
}

#[test]
fn the_cursor_is_that_of_the_element_below_the_mouse() {
    let mut page = cursor_page();
    assert_eq!(page.engine.cursor(), 0, "no mouse");
    page.point(1, PointerKind::Touch, 50.0, 50.0);
    assert_eq!(page.engine.cursor(), 0, "a finger");
    page.point(2, PointerKind::Touch, 50.0, 50.0);
    for (x, y, shape) in [(50.0, 50.0, 2), (150.0, 50.0, 4), (50.0, 120.0, 4)] {
        page.point(1, PointerKind::Mouse, x, y);
        assert_eq!(page.engine.cursor(), shape, "{x} {y}");
    }
    let computed = |page: &mut Page, id: u32| page.engine.computed(id, "cursor", 0);
    assert_eq!([3, 4, 5].map(|id| computed(&mut page, id)), ["pointer", "col-resize", "wait"]);
    for (value, wanted) in [("url(a.png)", "wait"), ("pointer, url(a.png)", "wait"), ("grab, help", "wait"), ("initial", "auto"), ("unset", "wait"), ("url(a.png), url(b.png) 1 1, move", "move")] {
        page.engine.set_attribute(5, "style", Some(&format!("height: 50px; cursor: {value}")));
        page.flush();
        assert_eq!(computed(&mut page, 5), wanted, "{value}");
    }
}

#[test]
fn a_mouse_at_rest_follows_what_moves_below_it() {
    let mut page = cursor_page();
    page.point(1, PointerKind::Mouse, 50.0, 50.0);
    assert_eq!(page.drain(&[]), ["pointerover:3", "pointermove:3"]);
    page.frame(16.0);
    let mut now = 16.0;
    let mut after = |page: &mut Page| {
        now += 16.0;
        let mut events = page.frame(now);
        now += 16.0;
        events.extend(page.frame(now));
        events.retain(|e| !e.starts_with("scroll"));
        (events, page.engine.cursor())
    };
    let moved = |list: &[&str], shape: u8| (list.iter().map(|e| e.to_string()).collect::<Vec<_>>(), shape);
    assert_eq!(after(&mut page), moved(&[], 2));
    // The content scrolls.
    let scroller = page.engine.node_of(2);
    page.engine.scroll_to(scroller, [0.0, 80.0]);
    assert_eq!(after(&mut page), moved(&["pointerout:3", "pointerover:4"], 15));
    assert_eq!([2, 3, 4].map(|id| page.engine.nodes[page.engine.node_of(id) as usize].element.as_ref().unwrap().state & 1), [1, 0, 1]);
    page.engine.scroll_to(scroller, [0.0, 0.0]);
    assert_eq!(after(&mut page), moved(&["pointerout:4", "pointerover:3"], 2));
    // The style changes.
    page.engine.set_attribute(3, "style", Some("height: 100px; cursor: help"));
    assert_eq!(after(&mut page), moved(&[], 16));
    // The element goes away, and comes back.
    page.engine.set_attribute(2, "style", Some("display: none"));
    assert_eq!(after(&mut page), moved(&["pointerout:3", "pointerover:1"], 4));
    page.engine.set_attribute(2, "style", Some(SCROLLER));
    assert_eq!(after(&mut page), moved(&["pointerout:1", "pointerover:3"], 16));
    // A transition moves it, without a paint.
    page.engine.set_attribute(2, "style", Some(&format!("{SCROLLER}; transition: transform 100ms linear; transform: translateX(0)")));
    after(&mut page);
    page.engine.set_attribute(2, "style", Some(&format!("{SCROLLER}; transition: transform 100ms linear; transform: translateX(200px)")));
    let mut events = Vec::new();
    for _ in 0..8 {
        events.extend(after(&mut page).0.into_iter().filter(|e| e.starts_with("pointer")));
    }
    assert_eq!((events, page.engine.cursor()), moved(&["pointerout:3", "pointerover:1"], 4));
    // Not while a button is down, and then with the release.
    page.engine.set_attribute(2, "style", Some(SCROLLER));
    after(&mut page);
    page.point(0, PointerKind::Mouse, 50.0, 50.0);
    page.drain(&[]);
    page.engine.scroll_to(scroller, [0.0, 80.0]);
    assert_eq!(after(&mut page), moved(&["selectionchange:1"], 16));
    page.point(2, PointerKind::Mouse, 50.0, 50.0);
    assert_eq!(page.drain(&[])[..2], ["pointerout:3", "pointerover:4"]);
}

#[test]
fn an_animation_that_is_over_does_not_look_below_the_mouse_again() {
    let mut page = cursor_page();
    page.point(1, PointerKind::Mouse, 50.0, 50.0);
    page.drain(&[]);
    page.engine.set_attribute(2, "style", Some(&format!("{SCROLLER}; animation: aside 100ms linear")));
    let mut events = Vec::new();
    let mut step = |page: &mut Page, from: u32, to: u32| {
        events.clear();
        for i in from..to {
            events.extend(page.frame(f64::from(i) * 16.0).into_iter().filter(|e| e.starts_with("pointer")));
        }
        (events.join(" "), page.engine.cursor(), page.engine.input.ran)
    };
    assert_eq!(step(&mut page, 1, 5), ("pointerout:3 pointerover:1".to_string(), 4, true));
    // The last frame puts it back without a paint, and the frame after it finds that.
    assert_eq!(step(&mut page, 5, 12), ("pointerout:1 pointerover:3".to_string(), 2, false));
    assert_eq!(page.engine.moving.len(), 1, "it starts again when the element is hidden and shown");
    // At rest it still follows the content that scrolls.
    let scroller = page.engine.node_of(2);
    page.engine.scroll_to(scroller, [0.0, 80.0]);
    assert_eq!(step(&mut page, 12, 14), ("pointerout:3 pointerover:4".to_string(), 15, false));
    page.engine.scroll_to(scroller, [0.0, 0.0]);
    assert_eq!(step(&mut page, 14, 16), ("pointerout:4 pointerover:3".to_string(), 2, false));
    page.engine.set_attribute(2, "style", Some(&format!("{SCROLLER}; animation: aside 100ms linear; display: none")));
    assert_eq!(step(&mut page, 16, 19), ("pointerout:3 pointerover:1".to_string(), 4, false));
    page.engine.set_attribute(2, "style", Some(&format!("{SCROLLER}; animation: aside 100ms linear")));
    assert!(step(&mut page, 19, 22).2);
    assert_eq!(step(&mut page, 22, 34), ("pointerout:1 pointerover:3".to_string(), 2, false));
}

#[test]
fn a_drag_that_selects_keeps_the_cursor_of_text() {
    let mut page = text_page("input", "width: 100px; height: 20px");
    page.engine.set_text_state(page.engine.node_of(2), Some("some words"), None);
    page.flush();
    page.point(1, PointerKind::Mouse, 5.0, 10.0);
    let over = page.engine.cursor();
    page.point(0, PointerKind::Mouse, 5.0, 10.0);
    page.drain(&[]);
    let input = PointerInput { id: 1, kind: PointerKind::Mouse, at: [300.0, 300.0], button: -1, buttons: 1, modifiers: Modifiers::default() };
    page.engine.pointer_move(input);
    assert_eq!((over, page.engine.cursor()), (0, 1), "the page has no default styles here");
    page.point(2, PointerKind::Mouse, 300.0, 300.0);
    page.drain(&[]);
    assert_eq!(page.engine.cursor(), 0);
}

#[test]
fn every_button_of_the_mouse_makes_active() {
    let mut page = button_page();
    let state = |page: &Page, id: u32| page.engine.nodes[page.engine.node_of(id) as usize].element.as_ref().unwrap().state & 2;
    for button in 0..5 {
        page.button(button, true, 10.0, 60.0);
        assert_eq!([state(&page, 1), state(&page, 2), state(&page, 4)], [2, 0, 2], "button {button}");
        // Pulled away, it stays with the element that was pressed.
        page.point(1, PointerKind::Mouse, 10.0, 10.0);
        assert_eq!([state(&page, 2), state(&page, 4)], [0, 2], "button {button}");
        let events = page.button(button, false, 10.0, 60.0);
        assert_eq!([state(&page, 1), state(&page, 4)], [0, 0], "button {button}");
        assert_eq!(events.contains(&"click:4".to_string()), button == 0);
    }
}

#[test]
fn pointer_capture_keeps_the_target() {
    let mut page = button_page();
    page.point(0, PointerKind::Mouse, 10.0, 10.0);
    page.engine.capture(2, 1, true);
    page.drain(&[]);
    let input = PointerInput { id: 1, kind: PointerKind::Mouse, at: [10.0, 60.0], button: -1, buttons: 1, modifiers: Modifiers::default() };
    page.engine.pointer_move(input);
    assert_eq!(page.drain(&[]), ["pointerout:3", "pointerover:2", "pointermove:2"]);
}

#[test]
fn tab_walks_through_the_document_and_keys_activate() {
    let mut page = button_page();
    page.engine.set_attribute(5, "tabindex", Some("0"));
    page.engine.set_attribute(6, "tabindex", Some("-1"));
    assert_eq!(page.press("Tab", Modifiers::default()), ["keydown:6", "focusin:2"].map(|e| e.replace(":6", ":5")));
    assert_eq!(page.press("Tab", Modifiers::default()), ["keydown:2", "focusout:2", "focusin:4"]);
    page.press("Tab", Modifiers::default());
    assert_eq!(page.focused(), 5);
    page.press("Tab", SHIFT);
    assert_eq!(page.press("Enter", Modifiers::default()), ["keydown:4", "click:4"]);
    assert_eq!(page.press(" ", Modifiers::default()), ["keydown:4"]);
    page.engine.key(Key::new(32, 32, 32, false, Modifiers::default()), false);
    assert_eq!(page.drain(&[]), ["keyup:4", "click:4"]);
    page.engine.remove(4);
    assert_eq!((page.focused(), page.drain(&[]).len()), (0, 0));
}

#[test]
fn a_modal_dialog_is_above_everything_and_holds_the_focus() {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "button", "", "display: block; height: 50px; width: 100px"),
        (3, 1, "div", "", "overflow: hidden; height: 10px; transform: translate(5px, 5px)"),
        (4, 3, "dialog", "", "display: block; top: 0; left: 0; width: 200px; height: 200px"),
        (5, 4, "button", "", "display: block; height: 50px; width: 100px"),
    ]);
    page.listen_to_all();
    page.engine.focus_by_script(page.engine.node_of(2), None, false);
    page.engine.show_top_layer(4, TopKind::Modal);
    page.flush();
    assert_eq!(page.rect(4), [0.0, 0.0, 200.0, 200.0]);
    assert_eq!(page.focused(), 5);
    let at = |page: &Page, x: f32, y: f32| page.engine.public(page.engine.hit_test([x, y]));
    assert_eq!([at(&page, 10.0, 10.0), at(&page, 10.0, 150.0), at(&page, 300.0, 300.0)], [5, 4, 4]);
    page.drain(&[]);
    page.press("Tab", Modifiers::default());
    assert_eq!(page.focused(), 5, "the rest is inert");
    assert_eq!(page.press("Escape", Modifiers::default()), ["keydown:5", "dismiss:4"]);
    page.engine.hide_top_layer(4);
    page.flush();
    assert_eq!(page.focused(), 2);
    assert_eq!(page.rect(4)[..2], [5.0, 55.0]);
    page.engine.remove(3);
    page.flush();
    assert_eq!(page.log.borrow().live_items, 2);
}

#[test]
fn a_popover_closes_when_the_user_presses_outside() {
    let mut page = Page::new(&[(1, 0, "div", "", "height: 700px"), (2, 1, "div", "", "width: 50px; height: 50px")]);
    page.listen_to_all();
    page.engine.show_top_layer(2, TopKind::Auto);
    page.flush();
    assert!(!page.tap(PointerKind::Mouse, 10.0, 10.0).contains(&"dismiss:2".to_string()));
    assert!(page.tap(PointerKind::Mouse, 200.0, 200.0).contains(&"dismiss:2".to_string()));
}

/// Characters are 10 px wide.
fn text_page(tag: &str, style: &str) -> Page {
    let base = "font-size: 20px; line-height: 30px; padding: 0; border: 0;";
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, tag, "", &format!("{base}{style}"))]);
    page.listen_to_all();
    page.flush();
    let node = page.engine.node_of(2);
    page.engine.focus_by_script(node, None, false);
    page.drain(&[]);
    page
}

#[test]
fn typing_edits_the_value_and_sends_events() {
    let mut page = text_page("input", "width: 100px");
    assert_eq!(page.press("a", Modifiers::default()), ["keydown:2", "beforeinput:2", "input:2", "selectionchange:2"]);
    page.type_text("b\u{1f600}d");
    assert_eq!(page.text(2), ("ab\u{1f600}d".into(), 5, 5), "UTF-16 units");
    page.press("ArrowLeft", Modifiers::default());
    page.press("Backspace", Modifiers::default());
    assert_eq!(page.text(2), ("abd".into(), 2, 2));
    page.press("Delete", Modifiers::default());
    assert_eq!(page.text(2), ("ab".into(), 2, 2));
    assert_eq!(page.press("Enter", Modifiers::default()), ["keydown:2", "change:2"]);
    page.type_text("c");
    page.engine.blur();
    assert_eq!(page.drain(&[]), ["change:2", "focusout:2"]);
    assert_eq!(page.log.borrow().input.as_ref().unwrap().0, false);
}

#[test]
fn a_prevented_beforeinput_or_keydown_changes_nothing() {
    let mut page = text_page("input", "width: 100px");
    for kind in ["keydown", "beforeinput"] {
        page.engine.key(Key::new(65, 65, 97, false, Modifiers::default()), true);
        page.drain(&[kind]);
        assert_eq!(page.text(2).0, "");
    }
    page.engine.set_attribute(2, "readonly", Some(""));
    page.type_text("x");
    assert_eq!(page.text(2).0, "");
}

#[test]
fn selection_clipboard_undo_and_words() {
    let mut page = text_page("input", "width: 300px");
    page.type_text("one two three");
    page.press("ArrowLeft", SHIFT);
    page.press("ArrowLeft", SHIFT);
    assert_eq!(page.text(2), ("one two three".into(), 11, 13));
    page.press("x", primary());
    assert_eq!(page.text(2).0, "one two thr");
    page.press("a", primary());
    page.press("v", primary());
    assert_eq!(page.text(2), ("ee".into(), 2, 2));
    page.press("z", primary());
    page.press("z", primary());
    assert_eq!(page.text(2).0, "one two three");
    let word = if cfg!(target_vendor = "apple") { Modifiers { alt: true, ..Default::default() } } else { primary() };
    page.engine.set_text_state(page.engine.node_of(2), None, Some((13, 13)));
    page.press("Backspace", word);
    assert_eq!(page.text(2).0, "one two ");
    page.press("ArrowLeft", word);
    assert_eq!(page.text(2).1, 4);
}

#[test]
fn a_long_value_scrolls_with_its_caret() {
    let mut page = text_page("input", "width: 100px");
    page.type_text("0123456789012345");
    assert_eq!(page.scroll(2), [61.0, 0.0]);
    page.press("ArrowUp", Modifiers::default());
    assert_eq!(page.scroll(2), [0.0, 0.0]);
    page.tap(PointerKind::Mouse, 42.0, 10.0);
    assert_eq!(page.text(2).1, 4);
}

#[test]
fn double_click_selects_a_word_and_drag_selects_a_range() {
    let mut page = text_page("input", "width: 300px");
    page.type_text("one two three");
    page.tap(PointerKind::Mouse, 52.0, 10.0);
    page.tap(PointerKind::Mouse, 52.0, 10.0);
    assert_eq!((page.text(2).1, page.text(2).2), (4, 7));
    page.engine.input.now = 5000.0;
    page.point(0, PointerKind::Mouse, 10.0, 10.0);
    page.drain(&[]);
    let input = PointerInput { id: 1, kind: PointerKind::Mouse, at: [60.0, 10.0], button: -1, buttons: 1, modifiers: Modifiers::default() };
    page.engine.pointer_move(input);
    page.drain(&[]);
    assert_eq!((page.text(2).1, page.text(2).2), (1, 6));
}

#[test]
fn a_word_has_the_marks_in_it() {
    let mut page = text_page("input", "width: 300px");
    page.type_text("don't 3.14 a.b");
    let mut double = |letter: u32| {
        page.engine.input.now += 5000.0;
        (0..2).for_each(|_| _ = page.tap(PointerKind::Mouse, letter as f32 * 10.0 + 2.0, 10.0));
        page.range(2)
    };
    assert_eq!([1, 4, 6, 8, 11, 13].map(&mut double), [(0, 5), (0, 5), (6, 10), (6, 10), (11, 12), (13, 14)]);
    let word = if cfg!(target_vendor = "apple") { Modifiers { alt: true, ..Default::default() } } else { primary() };
    page.engine.set_text_state(page.engine.node_of(2), None, Some((10, 10)));
    page.press("Backspace", word);
    page.press("Backspace", word);
    assert_eq!(page.text(2).0, " a.b");
}

#[test]
fn the_right_button_keeps_the_selection_below_it() {
    let mut page = text_page("input", "width: 300px");
    page.type_text("one two three");
    let mut press = |start: u32, end: u32, x: f32| {
        page.select(2, start, end);
        let events = page.button(2, true, x, 10.0);
        assert!(events.contains(&"contextmenu:2".to_string()));
        page.button(2, false, x, 10.0);
        page.range(2)
    };
    // A letter is 10 wide. In the selection, at its edges, and beside a text that is all selected, as in Chrome.
    assert_eq!([press(4, 7, 52.0), press(4, 7, 41.0), press(4, 7, 73.0), press(0, 13, 250.0)], [(4, 7), (4, 7), (4, 7), (0, 13)]);
    // Outside of it, and without one, the caret goes to the mouse.
    assert_eq!([press(4, 7, 102.0), press(4, 7, 250.0), press(2, 2, 102.0)], [(10, 10), (13, 13), (10, 10)]);
    // The other buttons end the selection.
    page.select(2, 4, 7);
    page.button(0, true, 52.0, 10.0);
    page.button(0, false, 52.0, 10.0);
    assert_eq!(page.range(2), (5, 5));
    // A field that gets the focus with the press shows no old selection.
    page.select(2, 4, 7);
    page.engine.blur();
    page.drain(&[]);
    page.button(2, true, 52.0, 10.0);
    assert_eq!((page.focused(), page.range(2)), (2, (5, 5)));
}

#[test]
fn a_long_press_leaves_the_text_alone() {
    let mut page = text_page("input", "width: 300px");
    page.type_text("one two three");
    page.select(2, 4, 7);
    page.frame(0.0);
    for x in [52.0, 102.0] {
        page.point(0, PointerKind::Touch, x, 10.0);
        page.drain(&[]);
        let events: Vec<_> = [600.0, 616.0, 632.0].map(|now| page.frame(page.engine.input.now + now)).concat();
        assert!(events.contains(&"contextmenu:2".to_string()), "{events:?}");
        page.point(2, PointerKind::Touch, x, 10.0);
        page.drain(&[]);
        assert_eq!(page.range(2), (4, 7));
    }
}

#[test]
fn an_edit_of_a_menu_is_one_of_the_user() {
    let edited = ["beforeinput:2", "input:2", "selectionchange:2"].map(String::from).to_vec();
    let mut page = text_page("input", "width: 300px");
    page.type_text("one two three");
    page.select(2, 4, 8);
    assert_eq!(page.edit("deleteByCut", "not used", &[]), Some(edited.clone()));
    assert_eq!(page.text(2), ("one three".into(), 4, 4));
    // Nothing is selected, so there is nothing to cut, and an empty clipboard pastes nothing.
    assert_eq!([page.edit("deleteByCut", "", &[]), page.edit("insertFromPaste", "", &[])], [Some(vec![]), Some(vec![])]);
    page.select(2, 0, 3);
    assert_eq!(page.edit("insertFromPaste", "li\r\nne", &[]), Some(edited.clone()));
    assert_eq!(page.text(2), ("line three".into(), 4, 4), "a field with one line has no line breaks");

    // Each one is a step to undo and to do again, and the typing before it too.
    let mut values = vec![];
    for (key, more) in [("z", Modifiers::default()), ("z", Modifiers::default()), ("z", SHIFT), ("z", SHIFT)] {
        page.press(key, Modifiers { shift: more.shift, ..primary() });
        values.push(page.text(2).0);
    }
    assert_eq!(values, ["one three", "one two three", "one three", "line three"]);

    // A listener can stop it.
    page.select(2, 0, 4);
    assert_eq!(page.edit("deleteByCut", "", &["beforeinput"]), Some(vec!["beforeinput:2".into()]));
    assert_eq!(page.edit("insertFromPaste", "x", &["beforeinput"]), Some(vec!["beforeinput:2".into()]));
    assert_eq!(page.text(2), ("line three".into(), 0, 4));

    // The limits of the field.
    page.engine.set_attribute(2, "maxlength", Some("12"));
    page.edit("insertFromPaste", "123456789", &[]);
    assert_eq!(page.text(2), ("123456 three".into(), 6, 6));
    page.select(2, 0, 6);
    for name in ["readonly", "disabled"] {
        page.engine.set_attribute(2, name, Some(""));
        assert_eq!([page.edit("deleteByCut", "", &[]), page.edit("insertFromPaste", "x", &[])], [Some(vec![]), Some(vec![])], "{name}");
        page.engine.set_attribute(2, name, None);
    }
    // An unknown type changes nothing. `insertText` is what a keyboard sends.
    for kind in ["", "insertText", "historyUndo", "deleteByCut "] {
        assert_eq!(page.edit(kind, "x", &[]), None, "{kind}");
    }
    assert_eq!((page.text(2), page.log.borrow().clipboard.clone()), (("123456 three".into(), 0, 6), String::new()));
    let button = page.engine.node_of(1);
    assert!(page.engine.edit_text(button, "insertFromPaste", "x") && page.drain(&[]).is_empty(), "no text control");

    let mut page = text_page("textarea", "width: 300px; height: 60px");
    page.edit("insertFromPaste", "a\r\nb", &[]);
    assert_eq!(page.text(2), ("a\nb".into(), 3, 3));
    let mut page = text_page("input", "width: 300px");
    page.engine.set_attribute(2, "type", Some("number"));
    page.edit("insertFromPaste", "EUR 12.5", &[]);
    assert_eq!(page.text(2).0, "E12.5");
    // `change` comes when the focus leaves. Without the focus nobody would tell of it.
    page.engine.blur();
    assert_eq!(page.drain(&[]), ["change:2", "focusout:2"]);
    // Nobody but the page writes to the clipboard.
    let mut page = text_page("input", "width: 300px");
    page.engine.set_attribute(2, "type", Some("password"));
    page.type_text("secret");
    page.select(2, 0, 6);
    page.edit("deleteByCut", "", &[]);
    assert_eq!((page.text(2).0, page.log.borrow().clipboard.clone()), (String::new(), String::new()));
}

#[test]
fn a_tap_in_a_text_places_the_caret() {
    let mut page = text_page("input", "width: 300px");
    page.type_text("one two three");
    page.tap(PointerKind::Touch, 52.0, 10.0);
    assert_eq!((page.text(2).1, page.text(2).2), (5, 5));
}

#[test]
fn the_place_of_the_caret_follows_the_page() {
    let field = "font-size: 20px; line-height: 30px; padding: 0; border: 0; width: 300px";
    let mut page = Page::new(&[
        (1, 0, "div", "", "height: 100px; width: 400px; overflow: auto"),
        (2, 1, "input", "", field),
        (3, 1, "div", "", "height: 1000px"),
    ]);
    page.flush();
    assert_eq!(page.engine.typing_caret(), None);
    let node = page.engine.node_of(2);
    page.engine.focus_by_script(node, None, false);
    page.drain(&[]);
    let [x, y, _, _] = page.engine.typing_caret().unwrap();
    page.type_text("ab");
    assert_eq!(page.engine.typing_caret().unwrap()[..2], [x + 20.0, y]);
    page.engine.scroll_to(page.engine.node_of(1), [0.0, 12.0]);
    assert_eq!(page.engine.typing_caret().unwrap()[..2], [x + 20.0, y - 12.0]);
    page.engine.blur();
    assert_eq!(page.engine.typing_caret(), None);
}

#[test]
fn a_textarea_wraps_and_moves_by_lines() {
    let mut page = text_page("textarea", "width: 100px; height: 60px; overflow: auto");
    page.type_text("aaaa bbbb cccc");
    page.press("Enter", Modifiers::default());
    page.type_text("dd");
    assert_eq!(page.text(2), ("aaaa bbbb cccc\ndd".into(), 17, 17));
    assert_eq!(page.scroll(2), [0.0, 25.0]);
    page.press("ArrowUp", Modifiers::default());
    assert_eq!(page.text(2).1, 12);
    page.press("ArrowUp", Modifiers::default());
    assert_eq!((page.text(2).1, page.scroll(2)), (2, [0.0, 0.0]));
    // The end of a wrapped line stays on that line.
    page.press("End", Modifiers::default());
    page.press("End", Modifiers::default());
    assert_eq!(page.text(2).1, 10);
    page.press("ArrowDown", Modifiers::default());
    assert_eq!(page.text(2).1, 14);
}

#[test]
fn a_composition_is_shown_and_becomes_text_when_it_ends() {
    let mut page = text_page("input", "width: 300px");
    page.type_text("ab");
    page.engine.compose("ni".into(), 2);
    assert_eq!(page.drain(&[]), ["compositionstart:2", "compositionupdate:2"]);
    assert_eq!(page.text(2).0, "ab");
    page.flush();
    assert_eq!(page.log.borrow().input.as_ref().unwrap().2[0], 40.0, "the caret is after the composed text");
    page.engine.compose(String::new(), 0);
    assert_eq!(page.drain(&[]), ["compositionend:2"]);
    page.type_text("\u{4f60}");
    assert_eq!(page.text(2).0, "ab\u{4f60}");
}

#[test]
fn values_from_the_document_and_from_script() {
    let mut page = text_page("input", "width: 100px");
    page.engine.set_attribute(2, "placeholder", Some("Name"));
    page.log.borrow_mut().texts = 0;
    page.flush();
    assert_eq!(page.log.borrow().texts, 1, "the placeholder is drawn");
    page.engine.set_attribute(2, "value", Some("first"));
    assert_eq!(page.text(2).0, "first");
    let node = page.engine.node_of(2);
    page.engine.set_text_state(node, Some("script"), Some((1, 3)));
    page.engine.set_attribute(2, "value", Some("ignored"));
    assert_eq!(page.text(2), ("script".into(), 1, 3));
    page.engine.set_attribute(2, "maxlength", Some("7"));
    page.engine.set_text_state(node, None, Some((6, 6)));
    page.type_text("123");
    assert_eq!(page.text(2).0, "script1");
    page.engine.remove(1);
    assert_eq!((page.log.borrow().live_items, page.log.borrow().live_paragraphs), (0, 0));
}

#[test]
fn resize_reports_the_first_size_and_every_change() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", "height: 10px")]);
    page.engine.listen(2, "resize", true);
    page.engine.observe();
    assert_eq!(page.drain(&[]), ["resize:2"]);
    page.engine.observe();
    assert_eq!(page.drain(&[]), [""; 0]);
    page.engine.set_attribute(2, "style", Some("height: 20px"));
    page.engine.observe();
    assert_eq!(page.drain(&[]), ["resize:2"]);
}

#[test]
fn tab_without_a_document_does_nothing() {
    let mut page = Page::new(&[(1, 0, "div", "", "")]);
    page.engine.set_root(0);
    page.press("Tab", Modifiers::default());
    page.engine.remove(1);
    page.press("Tab", Modifiers::default());
    page.flush();
}

#[test]
fn the_root_and_loose_elements_stay_out_of_the_top_layer() {
    let mut page = button_page();
    page.engine.create_element(90, "div");
    page.engine.show_top_layer(1, TopKind::Modal);
    page.engine.show_top_layer(90, TopKind::Auto);
    assert!(page.engine.input.top.is_empty());
    page.flush();
}

#[test]
fn the_look_of_a_press_leaves_with_the_pointer_when_the_pressed_child_went() {
    for (kind, leaves) in [(PointerKind::Mouse, true), (PointerKind::Touch, true), (PointerKind::Mouse, false)] {
        let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "button", "press", "display: block; min-width: 20px; height: 30px"), (3, 2, "div", "", "height: 20px"), (4, 1, "div", "", "height: 100px")]);
        page.listen_to_all();
        let idle = page.rect(2);
        let at = [idle[0] + 5.0, idle[1] + idle[3] / 2.0];
        page.point(0, kind, at[0], at[1]);
        assert_eq!(page.rect(2)[2], 31.0);
        if leaves { page.engine.remove(3) } else { page.engine.take_out(3) }
        page.drain(&[]);
        assert_eq!(page.rect(2)[2], 31.0, "the button is still pressed");
        page.point(2, kind, at[0], at[1]);
        assert!(page.drain(&[]).contains(&"click:2".to_string()));
        page.point(1, PointerKind::Mouse, 5.0, 700.0);
        assert_ne!(page.rect(2)[2], 31.0);
    }
}

#[test]
fn a_hidden_surface_forgets_its_pointers() {
    let mut page = button_page();
    page.listen_to_all();
    page.point(0, PointerKind::Touch, 20.0, 20.0);
    page.drain(&[]);
    page.engine.cancel_pointers();
    assert!(page.drain(&[]).iter().any(|e| e.starts_with("pointercancel")));
    assert!(page.tap(PointerKind::Touch, 20.0, 20.0).iter().any(|e| e.starts_with("pointerdown")));
    // Without the cancel, a second press of the same finger starts again too.
    page.point(0, PointerKind::Touch, 20.0, 20.0);
    page.drain(&[]);
    assert!(page.tap(PointerKind::Touch, 20.0, 20.0).iter().any(|e| e.starts_with("pointerdown")));
}

#[test]
fn a_drag_ends_when_its_nodes_changed_places() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", ""), (3, 2, "span", "", ""), (4, 3, "div", "", "display: inline-block; height: 50px"), (5, 1, "div", "", "display: none")]);
    page.flush();
    page.point(0, PointerKind::Touch, 2.0, 2.0);
    page.drain(&[]);
    page.engine.insert(3, 5, 0);
    page.engine.insert(2, 3, 0);
    page.engine.insert(4, 2, 0);
    page.point(1, PointerKind::Touch, 2.0, 90.0);
    page.engine.wheel([2.0, 2.0], [0.0, 50.0], false, Modifiers::default());
    page.drain(&[]);
}

/// A slider of 116 px with a thumb of 16 px: 1 px for each step from 0 to 100.
fn slider_page() -> Page {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "input", "", ""), (3, 1, "div", "", "height: 2000px")]);
    page.engine.load(include_bytes!("ua.vgcss"), true).unwrap();
    page.engine.set_attribute(2, "type", Some("range"));
    page.engine.set_attribute(2, "style", Some("display: block; width: 116px; height: 16px; margin: 0"));
    page.listen_to_all();
    page.flush();
    page
}

#[test]
fn a_slider_follows_the_pointer_and_the_keys() {
    let mut page = slider_page();
    assert_eq!(page.text(2).0, "50");
    page.point(0, PointerKind::Mouse, 28.0, 8.0);
    assert!(page.drain(&[]).contains(&"input:2".to_string()));
    assert_eq!(page.text(2).0, "20");
    page.point(1, PointerKind::Mouse, 500.0, 300.0);
    assert_eq!(page.drain(&[]), ["input:2", "pointermove:2"]);
    assert_eq!(page.text(2).0, "100");
    page.point(2, PointerKind::Mouse, 500.0, 300.0);
    assert!(page.drain(&[]).contains(&"change:2".to_string()));
    assert_eq!((page.focused(), page.press("ArrowLeft", Modifiers::default())), (2, vec!["keydown:2".into(), "input:2".into(), "change:2".into()]));
    page.engine.set_attribute(2, "min", Some("-1"));
    page.engine.set_attribute(2, "max", Some("1"));
    page.engine.set_attribute(2, "step", Some("0.05"));
    assert_eq!(page.text(2).0, "1");
    page.press("ArrowLeft", Modifiers::default());
    assert_eq!(page.text(2).0, "0.95");
    let node = page.engine.node_of(2);
    page.engine.set_text_state(node, Some("0.123"), None);
    assert_eq!(page.text(2).0, "0.1");
    // A page that prevents the press keeps the value.
    page.point(0, PointerKind::Mouse, 28.0, 8.0);
    page.drain(&["pointerdown"]);
    assert_eq!(page.text(2).0, "0.1");
}

#[test]
fn a_finger_slides_sideways_and_scrolls_up_and_down() {
    let mut page = slider_page();
    page.point(0, PointerKind::Touch, 58.0, 8.0);
    page.point(1, PointerKind::Touch, 78.0, 10.0);
    page.point(1, PointerKind::Touch, 98.0, 200.0);
    page.point(2, PointerKind::Touch, 98.0, 200.0);
    let events = page.drain(&[]);
    assert_eq!((page.text(2).0.as_str(), page.scroll(1)[1]), ("90", 0.0));
    assert!(events.contains(&"change:2".to_string()) && !events.iter().any(|e| e.starts_with("pointercancel")), "{events:?}");
    page.point(0, PointerKind::Touch, 20.0, 8.0);
    page.point(1, PointerKind::Touch, 22.0, -10.0);
    page.point(1, PointerKind::Touch, 22.0, -40.0);
    page.point(2, PointerKind::Touch, 22.0, -40.0);
    page.drain(&[]);
    assert_eq!(page.text(2).0, "90");
    assert!(page.scroll(1)[1] > 0.0);
    let root = page.engine.node_of(1);
    page.engine.scroll_to(root, [0.0; 2]);
    assert!(page.tap(PointerKind::Touch, 28.0, 8.0).contains(&"change:2".to_string()));
    assert_eq!(page.text(2).0, "20");
    page.engine.set_attribute(2, "disabled", Some(""));
    page.tap(PointerKind::Touch, 98.0, 8.0);
    assert_eq!(page.text(2).0, "20");
}

#[test]
fn a_colour_field_asks_the_host() {
    let mut page = slider_page();
    page.engine.set_attribute(2, "type", Some("color"));
    assert_eq!(page.text(2).0, "#000000");
    page.engine.set_attribute(2, "value", Some("#FF8800"));
    page.flush();
    page.tap(PointerKind::Mouse, 28.0, 8.0);
    assert_eq!(page.log.borrow_mut().picking.take(), Some((2, "#ff8800".into())));
    page.engine.picked(2, "#00FF00", false);
    page.engine.picked(2, "", true);
    assert_eq!(page.drain(&[]), ["input:2", "change:2"]);
    assert_eq!(page.text(2).0, "#00ff00");
    page.point(0, PointerKind::Mouse, 28.0, 8.0);
    page.point(2, PointerKind::Mouse, 28.0, 8.0);
    page.drain(&["click"]);
    assert_eq!(page.log.borrow().picking, None);
}

#[test]
fn the_parts_of_controls_are_drawn_and_leave_nothing() {
    let mut page = slider_page();
    let items = page.log.borrow().live_items;
    for (kind, value) in [("range", "30"), ("color", "#123456"), ("file", "a/b/picture.png"), ("checkbox", ""), ("text", "a")] {
        page.engine.set_attribute(2, "type", Some(kind));
        page.engine.set_attribute(2, "value", Some(value));
        page.flush();
        page.engine.paint();
        let parts = i32::from(!matches!(kind, "checkbox" | "text"));
        assert_eq!(page.log.borrow().live_items, items - 1 + parts, "{kind}");
    }
    page.engine.create_element(4, "progress");
    page.engine.insert(4, 1, 2);
    page.flush();
    page.engine.paint();
    let node = page.engine.node_of(4);
    assert!(page.engine.has_state(node, vuegodot_css_core::dom::state::INDETERMINATE));
    page.engine.set_attribute(4, "value", Some("0.5"));
    assert!(!page.engine.has_state(node, vuegodot_css_core::dom::state::INDETERMINATE));
    page.log.borrow_mut().boxes = 0;
    page.flush();
    page.engine.paint();
    // The bar with its two looks, and the value.
    assert!(page.log.borrow().boxes >= 2);
    page.engine.remove(4);
    page.flush();
    assert_eq!(page.log.borrow().live_items, items - 1);
}

#[test]
fn the_empty_space_of_a_dialog_takes_the_focus() {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "dialog", "", "display: block; top: 0; left: 0; width: 200px; height: 200px"),
        (3, 2, "button", "", "display: block; height: 50px; width: 100px"),
    ]);
    page.listen_to_all();
    page.engine.set_attribute(2, "open", Some(""));
    page.engine.show_top_layer(2, TopKind::Modal);
    page.flush();
    assert_eq!(page.focused(), 3);
    page.drain(&[]);
    page.tap(PointerKind::Mouse, 150.0, 150.0);
    assert_eq!(page.focused(), 2);
    page.press("Tab", Modifiers::default());
    assert_eq!(page.focused(), 3);
    page.press("Tab", Modifiers::default());
    assert_eq!(page.focused(), 3, "the dialog is no stop");
    page.engine.hide_top_layer(2);
    page.engine.remove(3);
    page.engine.show_top_layer(2, TopKind::Modal);
    assert_eq!(page.focused(), 2, "nothing else is there");
}

#[test]
fn the_size_attributes_of_a_control_change_its_box() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "textarea", "", "display: inline-block"), (3, 1, "input", "", "display: inline-block")]);
    let (area, field) = (page.rect(2), page.rect(3));
    page.engine.set_attribute(2, "rows", Some("4"));
    page.engine.set_attribute(3, "size", Some("10"));
    assert_eq!((page.rect(2)[3], page.rect(3)[2]), (area[3] * 2.0, field[2] / 2.0));
    page.engine.set_attribute(2, "rows", None);
    assert_eq!(page.rect(2), area);
}

#[test]
fn a_z_index_leaves_a_box_that_clips() {
    let clips = "width: 100px; height: 60px; overflow: hidden";
    let cover = "position: absolute; left: 0; top: 0; width: 300px; height: 40px; z-index: 1";
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", clips),
        (3, 2, "div", "", "position: relative; z-index: 2; width: 200px; height: 200px; background: red"),
        (4, 1, "div", "", cover),
    ]);
    page.flush();
    let at = |page: &Page, x: f32, y: f32| page.engine.public(page.engine.hit_test([x, y]));
    let item = |page: &Page, id: u32| page.engine.item_of(page.engine.node_of(id));
    let state = |page: &Page, id: u32| page.log.borrow().states[&item(page, id)];
    let sleeve = |page: &Page| page.log.borrow().states[&state(page, 3).parent];
    // Over the cover, and cut by the box that clips.
    assert_eq!([at(&page, 50.0, 10.0), at(&page, 150.0, 10.0), at(&page, 50.0, 50.0), at(&page, 50.0, 70.0)], [3, 4, 3, 1]);
    assert_eq!((sleeve(&page).parent, sleeve(&page).clip, sleeve(&page).clip_rect), (item(&page, 1), 1, [0.0, 0.0, 100.0, 60.0]));
    assert!(sleeve(&page).index > state(&page, 4).index);
    // A scroll moves the content of the sleeve without a paint.
    page.engine.scroll_to(page.engine.node_of(2), [0.0, 150.0]);
    assert_eq!((sleeve(&page).scroll, sleeve(&page).clip_rect), ([0.0, 140.0], [0.0, 0.0, 100.0, 60.0]));
    assert_eq!([at(&page, 50.0, 10.0), at(&page, 50.0, 59.0), at(&page, 50.0, 70.0)], [3, 3, 1]);
    // Round corners need a mask.
    page.engine.set_attribute(2, "style", Some(&format!("{clips}; border-radius: 10px")));
    page.flush();
    assert_eq!(sleeve(&page).clip, 2);
    // Without a box that clips, the sleeve goes.
    let items = page.log.borrow().live_items;
    page.engine.set_attribute(2, "style", Some("width: 100px; height: 60px"));
    page.flush();
    assert_eq!((state(&page, 3).parent, at(&page, 150.0, 10.0)), (item(&page, 1), 3));
    assert_eq!(page.log.borrow().live_items, items - 1);
    // A stacking context keeps the box.
    page.engine.set_attribute(2, "style", Some(&format!("{clips}; isolation: isolate")));
    page.flush();
    assert_eq!((state(&page, 3).parent, at(&page, 50.0, 10.0)), (item(&page, 2), 4));
}

#[test]
fn a_z_index_sorts_in_its_stacking_context() {
    // Two steps in a row; the line of the second one goes back over the dot of the first one, which has a `z-index`.
    let step = "position: relative; width: 100px; height: 50px";
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", "display: flex; padding-left: 10px"),
        (3, 2, "div", "", step),
        (4, 3, "div", "", "position: relative; z-index: 1; width: 40px; height: 40px; margin-left: 60px"),
        (5, 2, "div", "", step),
        (6, 5, "div", "", "position: absolute; left: -60px; top: 0; width: 60px; height: 20px"),
        (7, 1, "div", "", "position: relative; height: 50px"),
        (8, 7, "div", "", "position: absolute; inset: 0; z-index: -1"),
    ]);
    page.flush();
    let at = |page: &Page, x: f32, y: f32| page.engine.public(page.engine.hit_test([x, y]));
    let item = |page: &Page, id: u32| page.engine.item_of(page.engine.node_of(id));
    let state = |page: &Page, id: u32| page.log.borrow().states[&item(page, id)];
    assert_eq!([at(&page, 80.0, 10.0), at(&page, 55.0, 10.0), at(&page, 20.0, 70.0)], [4, 6, 7]);
    assert_eq!((state(&page, 4).parent, state(&page, 8).parent), (item(&page, 1), item(&page, 1)));
    assert_eq!(state(&page, 4).matrix[4..], [70.0, 0.0]);
    // An opacity starts a stacking context, so the dot goes below the line.
    page.engine.set_attribute(3, "style", Some(&format!("{step}; opacity: 0.5")));
    page.flush();
    assert_eq!((at(&page, 80.0, 10.0), state(&page, 4).parent), (6, item(&page, 3)));
    assert_eq!(state(&page, 4).matrix[4..], [60.0, 0.0]);
    page.engine.set_attribute(3, "style", Some(step));
    page.flush();
    assert_eq!(at(&page, 80.0, 10.0), 4);
    page.engine.remove(3);
    page.flush();
    assert_eq!(at(&page, 20.0, 10.0), 5);
}

#[test]
fn the_focus_scrolls_as_in_a_browser() {
    // Top and height of the field, the scroll position before, and the one that Chrome gives. The port is 916 high.
    let cases = [
        (2000, 40, 0.0, 1562.0),
        (2000, 40, 2500.0, 1562.0),
        (900, 40, 0.0, 24.0),
        (2000, 40, 2020.0, 2000.0),
        (876, 40, 0.0, 0.0),
        (2000, 1200, 0.0, 2142.0),
        (2000, 1200, 1500.0, 2000.0),
        (2000, 1200, 2100.0, 2100.0),
        (2000, 1200, 2800.0, 2284.0),
    ];
    for (top, height, from, to) in cases {
        let field = format!("position: absolute; top: {top}px; height: {height}px; width: 50px");
        let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", "position: relative; height: 5000px"), (3, 2, "button", "", &field)]);
        page.engine.set_env(vuegodot_css_core::engine::Env { width: 400.0, height: 916.0, dark: false, reduced_motion: false, hover: true });
        page.flush();
        let root = page.engine.node_of(1);
        page.engine.scroll_to(root, [0.0, from]);
        let node = page.engine.node_of(3);
        page.engine.focus_by_script(node, None, false);
        assert_eq!(page.engine.scroll_of(root)[1], to, "{top} {height} {from}");
    }
}

#[test]
fn the_focus_scrolls_each_container_for_itself() {
    // Top of the inner container, top of the field in it, and the positions of both that Chrome gives.
    for (outer, inner, to) in [(1500, 800, [670.0, 1192.0]), (100, 800, [670.0, 0.0]), (1500, 100, [0.0, 1162.0])] {
        let port = format!("position: absolute; top: {outer}px; height: 300px; width: 200px; overflow: auto");
        let field = format!("position: absolute; top: {inner}px; height: 40px; width: 50px");
        let mut page = Page::new(&[
            (1, 0, "div", "", ""),
            (2, 1, "div", "", "position: relative; height: 5000px"),
            (3, 2, "div", "", &port),
            (4, 3, "div", "", "position: relative; height: 2000px"),
            (5, 4, "button", "", &field),
        ]);
        page.engine.set_env(vuegodot_css_core::engine::Env { width: 400.0, height: 916.0, dark: false, reduced_motion: false, hover: true });
        page.flush();
        let [root, port, node] = [1, 3, 5].map(|id| page.engine.node_of(id));
        page.engine.focus_by_script(node, None, false);
        assert_eq!([page.engine.scroll_of(port)[1], page.engine.scroll_of(root)[1]], to, "{outer} {inner}");
    }
}

#[test]
fn a_keyboard_that_counts_units_deletes_one_letter() {
    let mut page = text_page("input", "width: 100px");
    page.engine.input.android_keyboard = true;
    page.type_text("hi,\u{1f600}\u{1f600}");
    // The keyboard sends two keys for one emoji.
    page.press("Backspace", Modifiers::default());
    assert!(page.press("Backspace", Modifiers::default()).is_empty());
    assert_eq!(page.text(2), ("hi,\u{1f600}".into(), 5, 5));
    // The second key does not come, and the user presses again later.
    page.press("Backspace", Modifiers::default());
    page.engine.input.now += 200.0;
    page.press("Backspace", Modifiers::default());
    assert_eq!(page.text(2), ("hi".into(), 2, 2));
    // A letter of one unit takes one key.
    page.press("Backspace", Modifiers::default());
    page.press("Backspace", Modifiers::default());
    assert_eq!(page.text(2), (String::new(), 0, 0));
    // Another key ends the wait.
    page.type_text("a\u{1f600}");
    page.press("Backspace", Modifiers::default());
    page.type_text("b");
    page.press("Backspace", Modifiers::default());
    assert_eq!(page.text(2), ("a".into(), 1, 1));
}

#[test]
fn a_progress_bar_with_a_border_of_the_page_is_plain() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "progress", "", ""), (3, 1, "progress", "", "border: 0 solid"), (4, 1, "progress", "", "color: red")]);
    page.flush();
    let plain = [2, 3, 4].map(|id| page.engine.nodes[page.engine.node_of(id) as usize].style.plain);
    assert_eq!(plain, [false, true, false]);
}

#[test]
fn enter_joins_the_keyboard_of_android_and_the_field_again() {
    for android in [false, true] {
        let mut page = text_page("input", "width: 100px");
        page.engine.input.android_keyboard = android;
        page.type_text("hi");
        page.log.borrow_mut().input = None;
        page.press("Enter", Modifiers::default());
        page.flush();
        let joined = page.log.borrow().input.as_ref().map(|(active, text, _)| (*active, text.clone()));
        assert_eq!(joined, android.then(|| (true, "hi".to_string())));
    }
}

#[test]
fn a_textarea_scrolls_to_the_letters_of_the_caret_line() {
    // Lines of 30 px with 20 px of letters, 80 px for them and 8 px of padding. As in Chrome, the padding shows lines too.
    let mut page = text_page("textarea", "width: 100px; height: 96px; padding: 8px; box-sizing: border-box; overflow: auto; border: 0");
    let mut typed = Vec::new();
    for line in 1..=5 {
        page.type_text("a");
        page.flush();
        typed.push(page.scroll(2)[1]);
        if line < 5 {
            page.press("Enter", Modifiers::default());
        }
    }
    // The end of the letters is 5 px above the end of the line.
    assert_eq!(typed, [0.0, 0.0, 0.0, 27.0, 57.0]);
    let item = page.log.borrow().states.values().find(|s| s.clip != 0 && s.clip_rect[3] == 96.0).copied();
    assert!(item.is_some(), "the lines show in the padding");
    // A key scrolls to the next edge while a part of the line shows, and else brings it to the middle.
    let mut at = |key: &str| {
        page.press(key, Modifiers::default());
        page.flush();
        page.scroll(2)[1]
    };
    assert_eq!([at("ArrowUp"), at("ArrowUp"), at("ArrowUp"), at("ArrowUp")], [57.0, 57.0, 43.0, 0.0]);
}

/// A page with a box that a finger scrolls, and one that a script scrolls after `leave` changed the page. Gives the
/// `scrollend` of both: while the finger may still be down, and after its release if there is one.
fn scrollends_after(leave: impl Fn(&mut Page), release: bool) -> [Vec<String>; 2] {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", ""),
        (3, 2, "div", "", "height: 300px; overflow-y: auto"),
        (4, 3, "div", "", "height: 9000px"),
        (5, 1, "div", "", "height: 300px; overflow-y: auto"),
        (6, 5, "div", "", "height: 9000px"),
    ]);
    page.flush();
    page.listen_to_all();
    let mut now = 0.0;
    let mut frames = |page: &mut Page| {
        let mut out = Vec::new();
        for _ in 0..200 {
            now += 16.0;
            out.extend(page.frame(now).into_iter().filter(|e| e.starts_with("scrollend")));
        }
        out
    };
    page.point(0, PointerKind::Touch, 50.0, 250.0);
    for y in [230.0, 200.0, 170.0] {
        page.point(1, PointerKind::Touch, 50.0, y);
    }
    page.drain(&[]);
    assert_eq!((page.scroll(3)[1] > 0.0, frames(&mut page)), (true, vec![]));
    leave(&mut page);
    page.flush();
    let node = page.engine.node_of(5);
    page.engine.scroll_to(node, [0.0, 500.0]);
    let held = frames(&mut page);
    if release {
        page.point(2, PointerKind::Touch, 50.0, 170.0);
        page.drain(&[]);
    }
    [held, frames(&mut page)]
}

#[test]
fn a_finger_holds_back_only_the_scrollend_of_its_own_box() {
    let hide = |page: &mut Page| page.engine.set_attribute(2, "style", Some("display: none"));
    for release in [true, false] {
        let own: &[&str] = if release { &["scrollend:3"] } else { &[] };
        assert_eq!(scrollends_after(|_| {}, release), [vec!["scrollend:5".to_string()], own.iter().map(|e| e.to_string()).collect()], "release {release}");
        // A box that left the page never ends, and nobody waits for a release that does not come.
        for (how, leave) in [("taken out", &(|page: &mut Page| page.engine.take_out(2)) as &dyn Fn(&mut Page)), ("freed", &|page: &mut Page| page.engine.remove(2)), ("hidden", &hide)] {
            assert_eq!(scrollends_after(leave, release), [vec!["scrollend:5".to_string()], vec![]], "{how}, release {release}");
        }
    }
}

#[test]
fn a_new_document_under_a_finger_gets_its_scrollend() {
    let leave = |page: &mut Page| {
        page.engine.take_out(5);
        page.engine.take_out(1);
        page.engine.create_element(10, "div");
        page.engine.insert(5, 10, 0);
        page.engine.set_root(10);
        page.engine.listen(10, "scrollend", true);
    };
    for release in [true, false] {
        assert_eq!(scrollends_after(leave, release), [vec!["scrollend:5".to_string()], vec![]], "release {release}");
    }
}
