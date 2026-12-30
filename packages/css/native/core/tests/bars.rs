//! Scroll bars for a mouse. The numbers are those of Chrome on a Mac.

mod common;

use common::Page;
use vuegodot_css_core::engine::Env;
use vuegodot_css_core::host::BoxPaint;
use vuegodot_css_core::input::{Modifiers, PointerInput, PointerKind, TopKind, EVENTS};
use vuegodot_css_core::value::Rgba;

const APPLE: bool = cfg!(target_vendor = "apple");
/// The way of a press on the track of a box with 300 pixels.
const PAGE_300: f32 = 262.5;

const BLACK: Rgba = Rgba { r: 0.0, g: 0.0, b: 0.0, a: 0.5 };
const WHITE: Rgba = Rgba { r: 1.0, g: 1.0, b: 1.0, a: 0.5 };

/// What shows of a bar: the place of the thumb in the window, its colour, how much of it shows, and whether it has a track.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Seen {
    thumb: [f32; 4],
    fill: Rgba,
    opacity: f32,
    wide: bool,
}

type Node<'a> = (u32, u32, &'a str, &'a str, &'a str);

/// A box with 200 x 300 pixels at the left top, with 1200 pixels in it.
fn list<'a>(style: &'a str, rest: &[Node<'a>]) -> Page {
    let mut nodes = vec![(1, 0, "div", "", ""), (2, 1, "div", "", style), (3, 2, "div", "", "height: 1200px")];
    nodes.extend_from_slice(rest);
    let mut page = Page::new(&nodes);
    page.engine.load(include_bytes!("scrollbars.vgcss"), false).unwrap();
    for kind in EVENTS.iter().filter(|k| !k.is_empty()) {
        page.engine.listen(1, kind, true);
    }
    page.at(1000.0);
    page
}

const LIST: &str = "width: 200px; height: 300px; overflow: auto";

impl Page {
    fn events(&mut self) -> Vec<String> {
        let mut out = Vec::new();
        while let Some(json) = self.engine.next_event() {
            let part = |from: &str| json.split_once(from).unwrap().1.split([',', '"', '}']).next().unwrap().to_string();
            out.push(format!("{}:{}", part("\"type\":\""), part("\"target\":")));
            self.engine.answer(false);
        }
        out
    }
    /// One frame at this time.
    fn at(&mut self, now: f64) -> Vec<String> {
        self.engine.input.now = now;
        self.engine.frame(now);
        let out = self.events();
        self.flush();
        out
    }
    /// Frames for so many milliseconds.
    fn wait(&mut self, ms: f64) -> Vec<String> {
        let (from, mut out) = (self.engine.input.now, Vec::new());
        let mut now = from;
        while now < from + ms {
            now = (now + 10.0).min(from + ms);
            out.extend(self.at(now));
        }
        out
    }
    fn top(&self, id: u32) -> f32 {
        self.engine.scroll_of(self.engine.node_of(id))[1]
    }
    fn scroll(&mut self, id: u32, to: [f32; 2]) {
        self.engine.update();
        self.engine.scroll_to(self.engine.node_of(id), to);
        self.events();
        self.flush();
    }
    fn wake(&mut self, id: u32) {
        let at = self.engine.scroll_of(self.engine.node_of(id));
        self.scroll(id, [at[0], at[1] + 1.0]);
        self.scroll(id, at);
    }
    fn style(&mut self, id: u32, style: &str) {
        self.engine.set_attribute(id, "style", Some(style));
        self.flush();
    }
    fn mouse(&mut self, phase: u32, at: [f32; 2], button: i32, modifiers: Modifiers) -> Vec<String> {
        let held = [1, 4, 2][button as usize];
        let input = PointerInput { id: 1, kind: PointerKind::Mouse, at, button: if phase == 1 { -1 } else { button }, buttons: if phase == 2 { 0 } else { held }, modifiers };
        match phase {
            0 => self.engine.pointer_down(input),
            1 => self.engine.pointer_move(input),
            _ => self.engine.pointer_up(input),
        }
        let out = self.events();
        self.flush();
        out
    }
    fn down(&mut self, x: f32, y: f32) -> Vec<String> {
        self.mouse(0, [x, y], 0, Modifiers::default())
    }
    fn go(&mut self, x: f32, y: f32) -> Vec<String> {
        self.mouse(1, [x, y], 0, Modifiers::default())
    }
    fn up(&mut self, x: f32, y: f32) -> Vec<String> {
        self.mouse(2, [x, y], 0, Modifiers::default())
    }
    fn over(&mut self, x: f32, y: f32) -> u32 {
        let hit = self.engine.hit_test([x, y]);
        self.engine.public(hit)
    }
    fn bars(&self) -> Vec<Seen> {
        let log = self.log.borrow();
        let mut items: Vec<u32> = log.states.iter().filter(|(_, s)| s.above != 0).map(|(item, _)| *item).collect();
        items.sort_unstable();
        items.iter().map(|item| {
            let (boxes, matrix): (&[BoxPaint], _) = (&log.boxes_in[item], log.matrix_of(*item));
            let thumb = boxes.last().unwrap();
            Seen { thumb: [matrix[4] + thumb.x, matrix[5] + thumb.y, thumb.w, thumb.h], fill: thumb.fill, opacity: log.states[item].opacity, wide: boxes.len() > 1 }
        }).collect()
    }
    fn bar(&self) -> Seen {
        let bars = self.bars();
        assert_eq!(bars.len(), 1, "{bars:?}");
        bars[0]
    }
    fn value(&mut self, id: u32, property: &str) -> String {
        self.engine.computed(id, property, 0)
    }
}

#[test]
fn a_scroll_shows_the_bar_of_its_axis() {
    let mut page = list(LIST, &[(4, 2, "div", "", "height: 10px; width: 800px")]);
    assert_eq!(page.bars(), []);
    // The other axis scrolls too, so the corner is empty.
    page.scroll(2, [0.0, 10.0]);
    let bar = page.bar();
    assert_eq!((bar.thumb[0], bar.thumb[2], bar.wide, bar.fill), (191.0, 7.0, false, BLACK));
    page.scroll(2, [10.0, 10.0]);
    assert_eq!(page.bars().len(), 2);
    let across = page.bars()[1].thumb;
    assert_eq!((across[1], across[3]), (291.0, 7.0));
    // Without the other axis: 300 of 1200 pixels, with 2 pixels at both ends.
    let mut page = list(LIST, &[]);
    page.wake(2);
    assert_eq!(page.bar().thumb, [191.0, 2.0, 7.0, 71.0]);
    page.scroll(2, [0.0, 900.0]);
    assert_eq!(page.bar().thumb, [191.0, 227.0, 7.0, 71.0]);
    // Whole pixels, always the one before.
    page.scroll(2, [0.0, 7.0]);
    assert_eq!(page.bar().thumb[1], 3.0);
}

#[test]
fn the_look_of_a_bar_is_that_of_its_box() {
    let look = |style: &str| {
        let style = format!("{LIST}; {style}");
        let mut page = list(&style, &[]);
        page.wake(2);
        let idle = page.bars().first().map(|b| b.thumb);
        page.go(if style.contains("rtl") { 5.0 } else { 195.0 }, 200.0);
        page.wait(300.0);
        (idle, page.bars().first().map(|b| b.thumb))
    };
    assert_eq!(look(""), (Some([191.0, 2.0, 7.0, 71.0]), Some([187.0, 2.0, 11.0, 71.0])));
    assert_eq!(look("scrollbar-width: thin"), (Some([193.0, 2.0, 6.0, 71.0]), Some([189.0, 2.0, 9.0, 71.0])));
    assert_eq!(look("direction: rtl"), (Some([3.0, 2.0, 7.0, 71.0]), Some([3.0, 2.0, 11.0, 71.0])));
    // Inside of the border. A long list has a thumb with 26 pixels, 2 of them empty at both ends.
    assert_eq!(look("box-sizing: border-box; border: 10px solid red").0, Some([181.0, 12.0, 7.0, 61.0]));
    let mut page = list(LIST, &[(4, 2, "div", "", "height: 100000px")]);
    page.wake(2);
    assert_eq!(page.bar().thumb[3], 22.0);
    // A thin one is half a pixel further away from the edge, where the screen has such pixels.
    let mut page = list(&format!("{LIST}; scrollbar-width: thin"), &[]);
    page.engine.set_screen(2.0, [0.0; 4]);
    page.wake(2);
    assert_eq!(page.bar().thumb[0], 192.5);
}

#[test]
fn a_bar_goes_away_by_itself() {
    let mut page = list(LIST, &[]);
    let items = page.log.borrow().live_items;
    page.wake(2);
    page.wait(490.0);
    assert_eq!(page.bar().opacity, 1.0);
    page.wait(130.0);
    let half = page.bar().opacity;
    assert!(half > 0.3 && half < 0.7, "{half}");
    // A scroll brings it back at once.
    page.scroll(2, [0.0, 50.0]);
    assert_eq!(page.bar().opacity, 1.0);
    page.wait(760.0);
    assert_eq!(page.bars(), []);
    assert_eq!(page.log.borrow().live_items, items);
    // It stays below the mouse, and keeps its wide form when the mouse goes.
    page.go(195.0, 200.0);
    assert_eq!(page.bars(), [], "the mouse alone shows nothing");
    page.wake(2);
    page.wait(3000.0);
    assert!(page.bar().wide && page.bar().opacity == 1.0);
    page.go(100.0, 200.0);
    page.wait(400.0);
    assert!(page.bar().wide && page.bar().opacity == 1.0);
    page.wait(360.0);
    assert_eq!(page.bars(), []);
}

#[test]
fn some_boxes_have_no_bar() {
    let shows = |style: &str, class: &str| {
        let style = format!("{LIST}; {style}");
        let mut page = list(&style, &[]);
        page.engine.set_attribute(2, "class", Some(class));
        page.wake(2);
        page.bars().len()
    };
    assert_eq!((shows("", ""), shows("height: 28px", "")), (1, 1));
    for style in ["overflow: hidden", "scrollbar-width: none", "visibility: hidden", "height: 27px"] {
        assert_eq!(shows(style, ""), 0, "{style}");
    }
    // The pseudo element counts only as long as the properties of the standard have their first values.
    assert_eq!((shows("", "hide"), shows("", "flat"), shows("", "slim")), (0, 0, 1));
    assert_eq!((shows("scrollbar-color: red blue", "hide"), shows("scrollbar-width: thin", "hide")), (1, 1));
    // `scrollbar-width` is not inherited.
    let mut page = list(LIST, &[]);
    page.style(1, "scrollbar-width: none");
    page.wake(2);
    assert_eq!(page.bars().len(), 1);
    page.style(2, &format!("{LIST}; scrollbar-width: none"));
    assert_eq!(page.bars(), []);
    // Fingers and an app that wants none.
    let mut page = list(LIST, &[]);
    page.engine.set_env(Env { width: 400.0, height: 800.0, dark: false, reduced_motion: false, hover: false });
    page.wake(2);
    assert_eq!((page.bars().len(), page.engine.bar_count()), (0, 0));
    let mut page = list(LIST, &[]);
    page.wake(2);
    page.engine.show_bars(false);
    page.flush();
    assert_eq!(page.bars(), []);
    page.wake(2);
    assert_eq!(page.bars(), []);
    page.engine.show_bars(true);
    page.wake(2);
    assert_eq!(page.bars().len(), 1);
}

#[test]
fn a_rule_for_a_pseudo_element_that_nobody_knows_changes_nothing() {
    // `::-webkit-scrollbar` is the last one that this engine knows, so a newer compiler numbers its own from 14.
    let table: &[u8] = include_bytes!("scrollbars.vgcss");
    // The number, four bytes of specificity, then one compound with one part.
    let is_known = |part: &[u8]| part[0] == 13 && part[5..] == [1, 0, 1];
    for number in [14, 255] {
        let mut newer = table.to_vec();
        let places: Vec<usize> = table.windows(8).enumerate().filter(|(_, part)| is_known(part)).map(|(at, _)| at).collect();
        assert_eq!(places.len(), 3);
        for at in places {
            newer[at] = number;
        }
        let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "hide", LIST), (3, 2, "div", "", "height: 1200px")]);
        page.engine.load(&newer, false).unwrap();
        page.at(1000.0);
        page.wake(2);
        assert_eq!(page.bars().len(), 1, "{number}");
    }
}

#[test]
fn the_colour_comes_from_the_background_or_the_theme() {
    let fill = |style: &str, dark: bool| {
        let style = format!("{LIST}; {style}");
        let mut page = list(&style, &[]);
        page.engine.set_env(Env { width: 400.0, height: 800.0, dark, reduced_motion: false, hover: true });
        page.wake(2);
        page.bar().fill
    };
    assert_eq!((fill("", false), fill("", true)), (BLACK, BLACK));
    assert_eq!((fill("background: rgb(127 127 127)", false), fill("background: rgb(128 128 128)", false)), (WHITE, BLACK));
    assert_eq!((fill("background: rgb(0 0 0 / 0.1)", false), fill("background: yellow", false)), (WHITE, WHITE));
    assert_eq!((fill("color-scheme: dark", false), fill("color-scheme: only dark", false), fill("color-scheme: light", true)), (WHITE, WHITE, BLACK));
    assert_eq!((fill("color-scheme: light dark", false), fill("color-scheme: light dark", true)), (BLACK, WHITE));
    // A light background is more important than the theme.
    assert_eq!(fill("color-scheme: dark; background: rgb(200 200 200)", false), BLACK);
}

#[test]
fn current_colour_is_that_of_the_box_with_the_bar() {
    let mut page = list(LIST, &[]);
    page.engine.set_attribute(1, "class", Some("page"));
    page.style(1, "color: rgb(255 0 0)");
    page.wake(2);
    assert_eq!(page.bar().fill, Rgba { r: 1.0, g: 0.0, b: 0.0, a: 0.5 });
    // A dark theme changes the colour of the text in the box, and nobody writes `scrollbar-color` again.
    page.style(2, &format!("{LIST}; color: rgb(0 255 0)"));
    assert_eq!(page.bar().fill, Rgba { r: 0.0, g: 1.0, b: 0.0, a: 0.5 });
    assert_eq!(page.value(1, "scrollbar-color"), "rgba(255, 0, 0, 0.5) rgba(0, 0, 0, 0)");
    assert_eq!(page.value(2, "scrollbar-color"), "rgba(0, 255, 0, 0.5) rgba(0, 0, 0, 0)");
    // The wide form fills the track with the second colour.
    page.style(2, &format!("{LIST}; scrollbar-color: red blue"));
    page.go(195.0, 200.0);
    page.wait(300.0);
    let log = page.log.borrow();
    let item = log.states.iter().find(|(_, s)| s.above != 0).unwrap().0;
    let [track, _] = &log.boxes_in[item][..] else { panic!("a track and a thumb") };
    assert_eq!((track.w, track.h, track.fill), (16.0, 300.0, Rgba { r: 0.0, g: 0.0, b: 1.0, a: 1.0 }));
}

/// How a bar looks below the mouse, over content with this grey: its first pixel, the track, the thumb, and the last pixel.
#[test]
fn the_track_has_the_colours_of_chrome() {
    let row = |style: &str, below: f32| {
        let style = format!("{LIST}; {style}");
        let mut page = list(&style, &[]);
        page.wake(2);
        page.go(if style.contains("rtl") { 5.0 } else { 195.0 }, 200.0);
        page.wait(300.0);
        let log = page.log.borrow();
        let item = log.states.iter().find(|(_, s)| s.above != 0).unwrap().0;
        let boxes = &log.boxes_in[item];
        [0.5, 1.5, 7.5, 15.5].map(|x| {
            let on = boxes.iter().filter(|b| b.x <= x && x < b.x + b.w);
            on.fold(below, |back, b| back + (b.fill.r * 255.0 - back) * b.fill.a).round()
        })
    };
    let near = |[a, b]: [[f32; 4]; 2]| assert!(a.iter().zip(b).all(|(a, b)| (a - b).abs() <= 2.0), "{a:?}, Chrome {b:?}");
    near([row("", 255.0), [224.0, 250.0, 125.0, 236.0]]);
    near([row("", 0.0), [223.0, 191.0, 95.0, 223.0]]);
    near([row("background: black", 0.0), [71.0, 32.0, 144.0, 61.0]]);
    near([row("background: black", 255.0), [244.0, 248.0, 252.0, 244.0]]);
    near([row("direction: rtl", 255.0), [236.0, 250.0, 125.0, 224.0]]);
}

#[test]
fn values_that_nobody_knows_change_nothing() {
    let mut page = list(LIST, &[]);
    let mut value = |style: &str, name: &str| {
        page.style(2, &format!("{LIST}; {style}"));
        page.value(2, name)
    };
    assert_eq!(value("", "scrollbar-color"), "auto");
    for bad in ["red", "red blue green", "auto blue", "1px 2px"] {
        assert_eq!(value(&format!("scrollbar-color: red blue; scrollbar-color: {bad}"), "scrollbar-color"), "rgb(255, 0, 0) rgb(0, 0, 255)", "{bad}");
    }
    assert_eq!((value("scrollbar-width: thin", "scrollbar-width"), value("scrollbar-width: 8px", "scrollbar-width")), ("thin".into(), "auto".into()));
    assert_eq!(value("color-scheme: only light", "color-scheme"), "light");
    // The rule of daisyUI: `if()` in it is skipped alone.
    page.engine.set_attribute(2, "class", Some("page"));
    page.style(2, &format!("{LIST}; color: rgb(0 0 255)"));
    assert_eq!(page.value(2, "scrollbar-color"), "rgba(0, 0, 255, 0.5) rgba(0, 0, 0, 0)");
    assert_eq!(page.rect(2), [0.0, 0.0, 200.0, 300.0]);
}

#[test]
fn a_scroll_draws_nothing_again() {
    let mut page = list(LIST, &[]);
    page.scroll(2, [0.0, 10.0]);
    let boxes = page.log.borrow().boxes;
    for step in 0..20 {
        page.scroll(2, [0.0, 10.0 + step as f32 * 7.0]);
        page.wait(16.0);
    }
    assert_eq!(page.log.borrow().boxes, boxes);
}

#[test]
fn the_mouse_drags_the_thumb() {
    let mut page = list(LIST, &[(4, 1, "input", "", "display: block; width: 200px")]);
    let node = page.engine.node_of(4);
    page.engine.focus_by_script(node, None, false);
    page.wake(2);
    page.events();
    assert_eq!(page.over(195.0, 40.0), 2);
    page.go(195.0, 40.0);
    assert_eq!(page.engine.cursor(), 0);
    let press = page.down(195.0, 40.0);
    assert_eq!(press.iter().filter(|e| e.starts_with("pointer")).collect::<Vec<_>>(), ["pointerdown:2"]);
    assert!(press.contains(&"focusout:4".into()), "{press:?}");
    assert!(!press.iter().any(|e| e.starts_with("select")), "{press:?}");
    // Sideways and outside changes nothing.
    let mut moves = page.go(195.0, 70.0);
    assert_eq!(page.top(2), 120.0);
    moves.extend(page.go(350.0, 71.0));
    assert_eq!(page.top(2), 124.0);
    moves.extend(page.wait(700.0));
    assert!(!moves.iter().any(|e| e.starts_with("pointer") || e.starts_with("scrollend")), "{moves:?}");
    assert!(moves.contains(&"scroll:2".into()), "{moves:?}");
    assert_eq!(page.bar().opacity, 1.0);
    page.go(350.0, 5000.0);
    assert_eq!(page.top(2), 900.0);
    page.go(350.0, 41.0);
    assert_eq!(page.top(2), 4.0);
    let release = page.up(350.0, 41.0);
    assert_eq!(release.iter().filter(|e| !e.starts_with("scroll")).collect::<Vec<_>>(), ["pointerup:2", "pointerout:2", "pointerover:1"]);
    let after = page.wait(200.0);
    assert!(after.contains(&"scrollend:2".into()), "{after:?}");
}

#[test]
fn the_content_gets_the_press_while_no_bar_shows() {
    let mut page = list(LIST, &[]);
    assert_eq!(page.over(195.0, 40.0), 3);
    page.down(195.0, 40.0);
    page.go(195.0, 90.0);
    page.up(195.0, 90.0);
    assert_eq!(page.top(2), 0.0);
    // The right button does nothing to a bar.
    page.wake(2);
    page.go(195.0, 40.0);
    let press = page.mouse(0, [195.0, 40.0], 2, Modifiers::default());
    assert_eq!(press.iter().filter(|e| e.starts_with("pointer") || e.starts_with("context")).collect::<Vec<_>>(), ["pointerdown:2", "contextmenu:2"]);
    page.go(195.0, 90.0);
    page.mouse(2, [195.0, 90.0], 2, Modifiers::default());
    assert_eq!(page.top(2), 0.0);
    // Nor does a box that lets the mouse through have one, or a finger find one.
    page.style(2, &format!("{LIST}; pointer-events: none"));
    page.style(3, "height: 1200px; pointer-events: auto");
    page.wake(2);
    assert_eq!(page.over(195.0, 40.0), 3);
    page.style(2, LIST);
    page.wake(2);
    let touch = PointerInput { id: 7, kind: PointerKind::Touch, at: [195.0, 40.0], button: 0, buttons: 1, modifiers: Modifiers::default() };
    page.engine.pointer_down(touch);
    assert!(page.events().contains(&"pointerdown:3".into()));
}

#[test]
fn a_list_that_grows_in_a_drag_stays_in_place() {
    let mut page = list(LIST, &[]);
    page.wake(2);
    page.down(195.0, 40.0);
    page.go(195.0, 70.0);
    assert_eq!(page.top(2), 120.0);
    page.style(3, "height: 2400px");
    page.wait(20.0);
    assert_eq!(page.top(2), 120.0);
    page.go(195.0, 71.0);
    assert_eq!(page.top(2), 120.0);
    // 2100 pixels of content on 300 - 37.5 pixels of track. The length of a thumb is a whole number.
    page.go(195.0, 81.0);
    assert!((page.top(2) - 200.0).abs() < 0.5, "{}", page.top(2));
    page.up(195.0, 81.0);
}

#[test]
fn a_press_on_the_track_turns_pages() {
    let mut page = list(LIST, &[]);
    page.wake(2);
    page.down(195.0, 200.0);
    page.up(195.0, 200.0);
    assert_eq!(page.top(2), 0.0, "it moves as smoothly as after a notch of the wheel");
    page.wait(300.0);
    assert_eq!(page.top(2), PAGE_300);
    page.down(195.0, 10.0);
    page.up(195.0, 10.0);
    page.wait(300.0);
    assert_eq!(page.top(2), 0.0);
    // Held: until the thumb is below the mouse.
    page.down(195.0, 200.0);
    page.wait(240.0);
    assert_eq!(page.top(2), PAGE_300);
    page.wait(1000.0);
    assert_eq!(page.top(2), 2.0 * PAGE_300);
    page.go(195.0, 290.0);
    page.wait(1000.0);
    assert_eq!(page.top(2), 900.0);
    page.up(195.0, 290.0);
}

#[test]
fn a_page_leaves_some_pixels_of_the_screen_on_macos() {
    // A box with 500 pixels at three densities, as in Chrome.
    for (ratio, way) in [(1.0, 460.0), (2.0, 480.0), (3.0, 486.666_66)] {
        let mut page = list("width: 200px; height: 500px; overflow: auto", &[(4, 2, "div", "", "height: 4000px")]);
        page.engine.set_screen(ratio, [0.0; 4]);
        page.wake(2);
        page.down(195.0, 400.0);
        page.up(195.0, 400.0);
        page.wait(300.0);
        let wanted = if APPLE { way } else { 437.5 };
        assert!((page.top(2) - wanted).abs() < 0.01, "{ratio}: {} and not {wanted}", page.top(2));
    }
}

#[test]
fn a_press_with_a_key_brings_the_thumb_to_the_mouse() {
    let mut page = list(LIST, &[]);
    page.wake(2);
    let key = if APPLE { Modifiers { alt: true, ..Default::default() } } else { Modifiers { shift: true, ..Default::default() } };
    page.mouse(0, [195.0, 150.0], 0, key);
    assert_eq!(page.top(2), 450.0);
    page.go(195.0, 160.0);
    assert_eq!(page.top(2), 490.0);
    page.up(195.0, 160.0);
}

#[test]
fn a_bar_lies_over_what_has_a_z_index_in_its_box() {
    // The header is painted with the boxes outside, because the list starts no stacking context.
    let header = "position: sticky; top: 0; height: 40px; z-index: 5";
    let mut page = list(&format!("{LIST}; margin: 10px 0 0 20px"), &[(4, 2, "div", "", header), (5, 1, "div", "", "position: absolute; left: 0; top: 200px; width: 400px; height: 20px; z-index: 9")]);
    page.style(3, "height: 1160px");
    let holder = |page: &Page| {
        let log = page.log.borrow();
        let state = log.states.values().find(|s| s.above != 0).copied().unwrap();
        state.parent
    };
    let sleeve = |page: &Page| page.engine.nodes[page.engine.node_of(4) as usize].layout.as_deref().unwrap().sleeve.as_ref().map(|s| s.item);
    page.wake(2);
    assert_eq!(Some(holder(&page)), sleeve(&page));
    assert_eq!(page.bar().thumb, [211.0, 12.0, 7.0, 71.0]);
    page.scroll(2, [0.0, 900.0]);
    assert_eq!(page.bar().thumb, [211.0, 237.0, 7.0, 71.0]);
    assert_eq!(page.over(215.0, 30.0), 2, "over the header");
    assert_eq!(page.over(215.0, 210.0), 5, "but below a box outside");
    // The header goes and comes back while the bar shows.
    page.scroll(2, [0.0, 0.0]);
    page.style(4, "display: none");
    page.style(3, "height: 1200px");
    assert_eq!(holder(&page), page.engine.item_of(page.engine.node_of(2)));
    assert_eq!(page.bar().thumb, [211.0, 12.0, 7.0, 71.0]);
    page.style(3, "height: 1160px");
    page.style(4, header);
    assert_eq!(Some(holder(&page)), sleeve(&page));
    assert_eq!(page.bar().thumb, [211.0, 12.0, 7.0, 71.0]);
    page.engine.remove(4);
    page.style(3, "height: 1200px");
    page.flush();
    assert_eq!(holder(&page), page.engine.item_of(page.engine.node_of(2)));
    // One that begins later, in a page that nobody has painted since.
    page.engine.create_element(6, "div");
    page.engine.set_attribute(6, "style", Some(header));
    page.engine.insert(6, 2, 3);
    page.engine.set_attribute(3, "style", Some("height: 1160px"));
    page.flush();
    assert_ne!(holder(&page), page.engine.item_of(page.engine.node_of(2)));
    assert_eq!(page.bar().thumb, [211.0, 12.0, 7.0, 71.0]);
}

#[test]
fn a_lifted_bar_keeps_the_clips_around_its_list() {
    // The outer box cuts the list at 100 pixels, and it is scrolled itself.
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", "width: 300px; height: 100px; overflow: auto"),
        (3, 2, "div", "", "width: 200px; height: 300px; overflow: auto; margin-top: 50px"),
        (4, 3, "div", "", "height: 1190px"),
        (5, 3, "div", "", "position: sticky; bottom: 0; height: 10px; z-index: 1"),
    ]);
    page.at(1000.0);
    page.scroll(2, [0.0, 30.0]);
    page.wake(3);
    let bars = page.bars();
    assert_eq!(bars.len(), 2);
    let log = page.log.borrow();
    let states: Vec<_> = { let mut items: Vec<_> = log.states.iter().filter(|(_, s)| s.above != 0).collect(); items.sort_unstable_by_key(|(item, _)| **item); items.iter().map(|(_, s)| **s).collect() };
    assert_eq!(bars[1].thumb, [191.0, 22.0, 7.0, 71.0]);
    // From the top of the bar at 20 to the end of the outer box at 100.
    assert_eq!(states[1].clip_rect, [0.0, 0.0, 16.0, 80.0]);
    assert!(states[0].parent == states[1].parent && states[0].index > states[1].index, "the outer bar is above: {states:?}");
}

#[test]
fn a_bar_moves_with_its_box() {
    let mut page = list(&format!("{LIST}; transform: scale(0.5); border-radius: 30px"), &[]);
    page.wake(2);
    let matrix = { let log = page.log.borrow(); let item = *log.states.iter().find(|(_, s)| s.above != 0).unwrap().0; log.matrix_of(item) };
    assert_eq!(matrix, [0.5, 0.0, 0.0, 0.5, 50.0 + 92.0, 75.0]);
    assert_eq!(page.over(50.0 + 97.0, 95.0), 2);
    page.down(50.0 + 97.0, 95.0);
    page.go(50.0 + 97.0, 110.0);
    assert_eq!(page.top(2), 120.0);
}

#[test]
fn the_bar_of_the_page_is_above_everything() {
    let mut page = Page::new(&[
        (1, 0, "html", "", "display: block"),
        (2, 1, "body", "", "display: block; height: 3200px"),
        (3, 2, "div", "", "position: fixed; inset: 0; z-index: 999"),
        (4, 2, "dialog", "", "position: fixed; inset: 0; width: 400px; height: 800px; max-width: none; max-height: none; border: 0; padding: 0"),
    ]);
    page.engine.load(include_bytes!("scrollbars.vgcss"), false).unwrap();
    page.at(1000.0);
    page.wake(1);
    assert_eq!(page.bar().thumb, [391.0, 2.0, 7.0, 196.0]);
    assert_eq!((page.over(395.0, 40.0), page.over(300.0, 40.0)), (1, 3));
    page.engine.show_top_layer(4, TopKind::Modal);
    page.flush();
    page.wake(1);
    assert_eq!((page.over(395.0, 40.0), page.over(300.0, 40.0)), (1, 4));
    page.down(395.0, 40.0);
    page.go(395.0, 100.0);
    assert_eq!(page.top(1), 240.0);
    page.up(395.0, 100.0);
    // The properties of `body` do not count, the old pseudo element does. The background is that of the canvas.
    page.style(2, "display: block; height: 3200px; scrollbar-width: none; direction: rtl; background: black");
    assert_eq!((page.bars().len(), page.bar().fill), (1, WHITE));
    page.engine.set_attribute(2, "class", Some("hide"));
    page.flush();
    assert_eq!(page.bars(), []);
    page.style(1, "display: block; scrollbar-color: red blue; direction: rtl");
    assert_eq!(page.bar().thumb[0], 391.0);
    page.style(1, "display: block; scrollbar-width: none");
    assert_eq!(page.bars(), []);
}

#[test]
fn a_held_bar_holds_only_its_own_box() {
    let mut page = list(LIST, &[(5, 1, "div", "", LIST), (6, 5, "div", "", "height: 900px")]);
    page.wake(2);
    page.wait(100.0);
    page.down(195.0, 40.0);
    let mut held = page.go(195.0, 70.0);
    page.scroll(5, [0.0, 100.0]);
    held.extend(page.wait(100.0));
    assert!(held.contains(&"scrollend:5".into()) && !held.contains(&"scrollend:2".into()), "{held:?}");
    page.up(195.0, 70.0);
    let after = page.wait(100.0);
    assert!(after.contains(&"scrollend:2".into()), "{after:?}");
}

#[test]
fn a_box_can_go_while_the_mouse_holds_its_bar() {
    let mut page = list(LIST, &[(5, 1, "div", "", "width: 200px; height: 300px; overflow: auto"), (6, 5, "div", "", "height: 900px")]);
    let items = page.log.borrow().live_items;
    page.wake(2);
    page.wake(5);
    page.down(195.0, 40.0);
    page.go(195.0, 70.0);
    page.engine.remove(2);
    page.go(195.0, 90.0);
    page.wait(20.0);
    // The other list came up, and its bar is not held.
    assert_eq!((page.top(5), page.bars().len()), (0.0, 1));
    page.go(195.0, 120.0);
    page.up(195.0, 120.0);
    assert_eq!(page.top(5), 0.0);
    page.go(100.0, 120.0);
    page.wait(1000.0);
    assert_eq!((page.bars().len(), page.engine.bar_count()), (0, 0));
    // Two boxes with their items went.
    assert_eq!(page.log.borrow().live_items, items - 2);
    // Hidden in a drag, and the whole page.
    page.wake(5);
    page.down(195.0, 40.0);
    page.style(5, "display: none");
    page.go(195.0, 90.0);
    page.up(195.0, 90.0);
    page.style(5, LIST);
    page.wake(5);
    page.engine.set_root(0);
    page.wait(1000.0);
    page.go(195.0, 50.0);
    // Its host takes the pointer away.
    let mut page = list(LIST, &[]);
    page.wake(2);
    page.down(195.0, 40.0);
    page.engine.cancel_pointers();
    page.wait(1000.0);
    assert!(page.bars().is_empty() && page.engine.scroll.grip.is_none());
    // The whole page goes for a while, and so does the release.
    let mut page = list(LIST, &[]);
    page.wake(2);
    page.down(195.0, 40.0);
    page.go(195.0, 50.0);
    page.engine.set_root(0);
    page.wait(1000.0);
    page.engine.set_root(1);
    page.wait(16.0);
    page.down(100.0, 40.0);
    assert!(page.engine.scroll.grip.is_none());
    page.go(100.0, 90.0);
    assert_eq!(page.top(2), 0.0);
}

#[test]
fn a_late_answer_does_not_take_the_bar_from_the_mouse() {
    let mut page = list(LIST, &[]);
    page.wake(2);
    let press = |x: f32, buttons| PointerInput { id: 1, kind: PointerKind::Mouse, at: [x, 40.0], button: 0, buttons, modifiers: Modifiers::default() };
    // Nobody answers the first press before the second one, which is on the bar, and that one not before the next button.
    page.engine.pointer_down(press(100.0, 1));
    page.engine.pointer_up(press(100.0, 0));
    page.engine.pointer_down(press(195.0, 1));
    page.engine.pointer_down(press(100.0, 3));
    page.events();
    page.go(195.0, 50.0);
    assert!(page.top(2) > 0.0);
    page.up(195.0, 50.0);
    assert!(page.engine.scroll.grip.is_none());
}

#[test]
fn a_text_field_with_lines_has_a_bar() {
    let mut page = list(LIST, &[(4, 1, "textarea", "", "display: block; border: 0; padding: 0; width: 200px; height: 100px; font-size: 20px; overflow: auto"), (5, 1, "input", "", "border: 0; padding: 0; width: 100px; font-size: 20px")]);
    let (area, line) = (page.engine.node_of(4), page.engine.node_of(5));
    page.engine.set_text_state(area, Some(&"x\n".repeat(40)), None);
    page.engine.set_text_state(line, Some(&"x".repeat(100)), None);
    page.wake(4);
    page.scroll(5, [20.0, 0.0]);
    assert_eq!(page.bar().thumb[0], 191.0);
    // A press on it does not move the caret.
    page.engine.set_text_state(area, None, Some((3, 3)));
    let before = page.engine.text_state(area);
    page.down(195.0, 310.0);
    page.go(195.0, 330.0);
    page.up(195.0, 330.0);
    assert!(page.top(4) > 0.0);
    assert_eq!(page.engine.text_state(area), before);
}
