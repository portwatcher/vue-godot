//! Random changes and input with a fixed seed. Nothing may panic, run without an end, give a box without a place, or stay
//! in memory.
//!
//! The run takes a few seconds. `VGCSS_RANDOM_SECONDS=300 cargo test --release --test random -- --nocapture` goes on for
//! five minutes; `VGCSS_RANDOM_SEED=…` starts at another document. A failure prints the seed and the last steps.

mod common;

use common::{same_parts, Page, Parts, Undrawn, LOST};
use std::rc::Rc;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};
use vuegodot_css_core::dom::{state, NodeId, NONE};
use vuegodot_css_core::engine::{flag, hosted, Engine, Env};
use vuegodot_css_core::input::{Align, Gesture, Modifiers, PointerInput, PointerKind, TopKind, EVENTS};
use vuegodot_css_core::keys::Key;
use vuegodot_css_core::style::{Prop, Style};

/// One document with all its steps has to end in this time.
const LIMIT: Duration = Duration::from_secs(30);
const STEPS: usize = 300;
/// How often `check_late` found something to look at.
static RESTS: AtomicU32 = AtomicU32::new(0);

const TAGS: [&str; 24] = [
    "div", "div", "div", "span", "span", "input", "textarea", "select", "option", "optgroup", "button", "svg", "path", "img", "fieldset", "legend",
    "br", "label", "progress", "dialog", "details", "summary", "li", "ol",
];
const TEXTS: [&str; 8] = ["", " ", "a", "hello big world", "US$5.00，通过、好", "e\u{301}👨‍👩‍👧 x", "a\n\nb", "한국어 テキスト"];
const CASCADE: [&str; 30] = [
    "w-20", "themed", "card", "grow", "mark", "late", "scope", "on", "sign", "tick", "flex", "off", "narrow", "top", "deep", "wide", "badge",
    "after", "panel", "wrap", "icon", "label", "error", "press", "row", "row", "kin", "kin", "pick", "twice",
];
/// Those in the rules about siblings at the end of `fixtures/cascade.css`, with what else they ask for.
const BESIDE: [&str; 21] = [
    "label", "icon", "error", "after", "sign", "off", "deep", "press", "wrap", "panel", "top", "on", "tick", "grow", "label icon", "icon sign",
    "alone", "error deep", "label on", "scope late", "wrap flex",
];
/// What the rules with a list in `:has()` want, and the one with `.shut`. They need several elements in one place.
const AROUND: [&str; 14] = [
    "tile", "around", "leaf", "ahead", "middle", "hides", "behind", "close", "tile around", "middle leaf", "stem", "stem shut", "bud", "bud",
];
const BESIDE_ATTRIBUTES: [&str; 3] = ["tabindex", "id", "type"];
const BESIDE_VALUES: [&str; 2] = ["open", "0"];
const BESIDE_STATES: [u32; 5] = [state::HOVER, state::ACTIVE, state::FOCUS, state::CHECKED, state::FOCUS_WITHIN];
const TOKENS: [&str; 104] = [
    "0", "1", "-1", "2", "0.5", "1e9", "-1e9", "1e39", "0px", "1px", "-3px", "20px", "1e7px", "50%", "-20%", "100%", "3e5%", "1fr", "0fr", "auto",
    "none", "inherit", "initial", "unset", "normal", "red", "currentcolor", "#12", "#1234", "rgb(1 2 3)", "rgb(1,2)", "rgb(1% 2% 3% 4% 5%)",
    "hsl(1 2% 3%)", "oklch(1 2 3)", "color-mix(in srgb, red, blue)", "calc(1px + 2%)", "calc(1px * -1)", "calc(infinity * 1px)", "calc(1px / 0)",
    "calc(0 * infinity)", "round(1px, 0px)", "min(1px, 2%)", "clamp(1px, 2%, 3px)", "var(--x)", "var(--x, 3px)", "var(--x,)", "flex", "grid",
    "block", "inline", "inline-block", "contents", "absolute", "fixed", "sticky", "relative", "hidden", "scroll", "visible", "clip", "min-content",
    "max-content", "fit-content", "repeat(3, 1fr)", "repeat(auto-fill, minmax(10px, 1fr))", "minmax(1px, 2fr)", "span 3", "a / b", "/", ",",
    "linear-gradient(red, blue)", "radial-gradient(red, blue)", "0 0 / 16px 16px", "1s", "-1s", "infinite", "fade", "grow", "inline-size", "size",
    "\"a b\"", "'x y' 'x z'", "polygon(0 0, 1px 1px, 50% 3%)", "url(x)", "10cqw", "2em", "1rem", "100vh", "underline", "line-through", "ellipsis",
    "list-item", "nowrap", "inside", "disclosure-open", "counter(a)", "counters(a, \".\", lower-roman)", "a 2147483647", "monospace", "contain", "cover", "intersect", "round",
    "url(\"data:image/svg+xml,%3Csvg viewBox='0 0 9 9' xmlns='http://www.w3.org/2000/svg'%3E%3Ccircle cx='4' cy='4' r='3'%3E%3Canimate attributeName='r' values='1;4' dur='1s' repeatCount='indefinite'/%3E%3C/circle%3E%3C/svg%3E\")",
];
const ATTRIBUTES: [&str; 21] = [
    "type", "value", "rows", "size", "viewBox", "disabled", "checked", "tabindex", "placeholder", "open", "width", "height", "id", "lang", "d", "fill",
    "selected", "readonly", "min", "max", "step",
];
const VALUES: [&str; 22] = [
    "0", "-1", "3", "checkbox", "radio", "password", "range", "file", "number", "abc", "open", "0 0 24 24", "0 0 0 0", "", "red", "1e9", "color", "0.1", "any", "-1e300", "zh-CN", "ja",
];
const KEYS: [u32; 15] = [
    0x400002, 0x400004, 0x400005, 0x400008, 0x40000d, 0x40000e, 0x40000f, 0x400010, 0x400011, 0x400012, 0x400013, 0x400001, 65, 67, 32,
];

struct Random(u64);

impl Random {
    fn new(seed: u64) -> Random {
        Random(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1)
    }
    fn below(&mut self, limit: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 11) as usize % limit
    }
    fn one_in(&mut self, count: usize) -> bool {
        self.below(count) == 0
    }
    fn pick<'a>(&mut self, list: &[&'a str]) -> &'a str {
        list[self.below(list.len())]
    }
}

/// The tables of an app with Tailwind and daisyUI.
fn load_app(engine: &mut Engine) {
    engine.load(include_bytes!("ua.vgcss"), true).unwrap();
    engine.load(include_bytes!("app.vgcss"), false).unwrap();
}

struct Run {
    page: Page,
    random: Random,
    classes: Vec<&'static str>,
    /// See `load_app`.
    app: bool,
    /// A dozen elements that change again and again, with the classes, attributes and states that rules about siblings want.
    few: bool,
    live: Vec<u32>,
    next: u32,
    now: f64,
    log: Arc<Mutex<Vec<String>>>,
}

impl Run {
    fn new(seed: u64, log: Arc<Mutex<Vec<String>>>) -> Run {
        let mut page = Page::new(&[(1, 0, "div", "", "")]);
        let app = seed % 2 == 0;
        if app {
            load_app(&mut page.engine);
        }
        for event in EVENTS.iter().filter(|e| !e.is_empty()) {
            page.engine.listen(1, event, true);
        }
        let few = seed % 4 == 1;
        let classes = if app { include_str!("app.classes.txt").lines().collect() } else if seed % 8 == 5 { AROUND.to_vec() } else if few { BESIDE.to_vec() } else { CASCADE.to_vec() };
        Run { page, random: Random::new(seed), classes, app, few, live: vec![1], next: 2, now: 0.0, log }
    }

    fn say(&self, step: String) {
        self.log.lock().unwrap().push(step);
    }

    fn node(&mut self) -> u32 {
        self.live[self.random.below(self.live.len())]
    }

    fn class_list(&mut self) -> String {
        let count = self.random.below(if self.few { 3 } else { 5 });
        (0..count).map(|_| self.classes[self.random.below(self.classes.len())]).collect::<Vec<_>>().join(" ")
    }

    fn style_text(&mut self) -> String {
        let mut out = String::new();
        for _ in 0..1 + self.random.below(4) {
            out += if self.random.one_in(12) { "--x" } else { self.random.pick(Prop::NAMES) };
            out += ":";
            for _ in 0..1 + self.random.below(3) {
                out += " ";
                out += self.random.pick(&TOKENS);
            }
            out += ";";
        }
        out
    }

    fn insert_new(&mut self, id: u32) {
        let (parent, before) = (self.node(), self.node());
        self.page.engine.insert(id, parent, before);
        self.live.push(id);
        self.next += 1;
    }

    /// A box that scrolls, with rows of which most do not show. Random changes alone hardly ever make one.
    fn add_list(&mut self) -> u32 {
        let list = self.next;
        self.say(format!("list {list} with 24 rows"));
        self.page.engine.create_element(list, "div");
        self.page.engine.set_attribute(list, "style", Some("height: 200px; overflow: auto"));
        self.page.engine.insert(list, self.live[0], 0);
        self.live.push(list);
        self.next += 1;
        for _ in 0..24 {
            let (tag, class, row) = (self.random.pick(&TAGS), self.class_list(), self.next);
            self.page.engine.create_element(row, tag);
            self.page.engine.set_attribute(row, "class", Some(&class));
            self.page.engine.set_attribute(row, "style", Some("display: block; height: 60px"));
            self.page.engine.create_text(row + 1, self.random.pick(&TEXTS));
            self.page.engine.insert(row + 1, row, 0);
            self.page.engine.insert(row, list, 0);
            self.live.extend([row, row + 1]);
            self.next += 2;
        }
        list
    }

    /// The hot update during development: other rules for the same page. What waits for the picture can come between.
    fn new_tables(&mut self) {
        let other = self.random.one_in(2);
        self.say(format!("new tables, other ones: {other}"));
        self.page.engine.clear_tables();
        self.check_late();
        let engine = &mut self.page.engine;
        if other {
            engine.load(include_bytes!("counters.vgcss"), false).unwrap();
        } else if self.app {
            load_app(engine);
        } else {
            engine.load(include_bytes!("cascade.vgcss"), false).unwrap();
        }
    }

    fn keep_a_root(&mut self, id: u32) {
        if self.page.engine.root == NONE {
            self.say(format!("root {id}"));
            self.page.engine.set_root(id);
        }
    }

    /// Changes the document. `styles` also allows every property with any value.
    fn change(&mut self, styles: bool) {
        let (id, other) = (self.node(), self.node());
        let kind = if self.few && self.live.len() > 12 { [7, 9, 9, 12, 12, 14, 14, 14][self.random.below(8)] } else { self.random.below(if styles { 20 } else { 15 }) };
        match kind {
            0..=4 => {
                let (tag, class, id) = (self.random.pick(&TAGS), self.class_list(), self.next);
                self.say(format!("create {id} <{tag} class=\"{class}\">"));
                self.page.engine.create_element(id, tag);
                self.page.engine.set_attribute(id, "class", Some(&class));
                self.insert_new(id);
            }
            5 => {
                let (text, id) = (self.random.pick(&TEXTS), self.next);
                self.say(format!("text {id} {text:?}"));
                self.page.engine.create_text(id, text);
                self.insert_new(id);
            }
            6 if self.live.len() > 12 => {
                self.say(format!("remove {id}"));
                self.page.engine.remove(id);
                let ids = &self.page.engine;
                self.live.retain(|i| ids.node_of(*i) != NONE);
                if self.live.is_empty() {
                    self.page.engine.create_element(self.next, "div");
                    self.live.push(self.next);
                    self.next += 1;
                }
                self.keep_a_root(self.live[0]);
            }
            7 => {
                self.say(format!("move {id} into {other}"));
                self.page.engine.insert(id, other, 0);
                self.keep_a_root(other);
            }
            8 if self.random.one_in(2) => {
                self.say(format!("take out {id}"));
                self.page.engine.take_out(id);
                self.keep_a_root(id);
            }
            9..=11 => {
                let class = self.class_list();
                self.say(format!("class {id} \"{class}\""));
                self.page.engine.set_attribute(id, "class", Some(&class));
            }
            12 => {
                let (names, values): (&[_], &[_]) = if self.few { (&BESIDE_ATTRIBUTES, &BESIDE_VALUES) } else { (&ATTRIBUTES, &VALUES) };
                let (name, value) = (self.random.pick(names), self.random.pick(values));
                let value = (!self.random.one_in(3)).then_some(value);
                self.say(format!("attribute {id} {name} {value:?}"));
                self.page.engine.set_attribute(id, name, value);
            }
            13 => {
                let text = self.random.pick(&TEXTS);
                self.say(format!("set text {id} {text:?}"));
                if self.page.engine.element_of(self.page.engine.node_of(id)) != self.page.engine.node_of(id) {
                    self.page.engine.set_text(id, text);
                } else {
                    // Only a picture takes it. An empty text ends it.
                    self.page.engine.set_fallback_text(id, Some(text));
                }
            }
            14 => {
                let bits = if self.few { BESIDE_STATES[self.random.below(BESIDE_STATES.len())] } else { 1 << self.random.below(12) };
                let on = self.random.one_in(2);
                self.say(format!("state {id} {bits} {on}"));
                self.page.engine.set_state(id, bits, on);
            }
            _ if styles => {
                let style = self.style_text();
                self.say(format!("style {id} {style}"));
                self.page.engine.set_attribute(id, "style", Some(&style));
            }
            _ => {}
        }
    }

    /// Everything that a user or a script does without changing the document.
    fn act(&mut self) {
        let id = self.node();
        let node = self.page.engine.node_of(id);
        let mut at = [self.random.below(420) as f32, self.random.below(820) as f32];
        let modifiers =
            Modifiers { alt: self.random.one_in(6), ctrl: self.random.one_in(6), meta: self.random.one_in(6), shift: self.random.one_in(4) };
        let other = self.node();
        if self.random.one_in(3) {
            at = self.place_on_a_bar().unwrap_or(at);
        }
        let engine = &mut self.page.engine;
        match self.random.below(18) {
            0..=4 => {
                let (phase, finger) = (self.random.below(8), self.random.one_in(2));
                self.log.lock().unwrap().push(format!("pointer {phase} {at:?} finger {finger}"));
                let kind = if finger { PointerKind::Touch } else { PointerKind::Mouse };
                let input = PointerInput { id: i32::from(finger), kind, at, button: 0, buttons: u32::from(phase < 5), modifiers };
                if phase == 0 && !finger && !modifiers.shift {
                    // Three presses at one place: the paragraph has the word.
                    engine.cancel_pointers();
                    engine.input.now += 5000.0;
                    let mut texts = [(); 3].map(|()| {
                        engine.pointer_down(input);
                        engine.pointer_up(PointerInput { buttons: 0, ..input });
                        while engine.next_event().is_some() {
                            engine.answer(false);
                        }
                        engine.selected_text()
                    });
                    let paragraph = texts[2].split_off(0);
                    assert!(paragraph.contains(texts[1].trim()), "{:?} is not in {paragraph:?}", texts[1]);
                }
                match phase {
                    0 | 1 => engine.pointer_down(input),
                    2..=4 => engine.pointer_move(input),
                    5 | 6 => engine.pointer_up(input),
                    _ => engine.cancel_pointers(),
                }
            }
            5 | 6 => {
                let key = KEYS[self.random.below(KEYS.len())];
                self.log.lock().unwrap().push(format!("key {key:x} {modifiers:?}"));
                engine.key(Key::new(key, key, if key < 100 { key + 32 } else { 0 }, false, modifiers), true);
            }
            7 => {
                let (text, caret) = (self.random.pick(&TEXTS), self.random.below(9));
                self.log.lock().unwrap().push(format!("compose {text:?} {caret}"));
                engine.compose(text.into(), caret);
            }
            8 => {
                self.log.lock().unwrap().push(format!("focus {id}"));
                engine.focus_by_script(node, None, false);
            }
            9 => {
                let (text, from, to) = (self.random.pick(&TEXTS), self.random.below(20) as u32, self.random.below(20) as u32);
                self.log.lock().unwrap().push(format!("value {id} {text:?} {from} {to}"));
                engine.set_text_state(node, Some(text), Some((from, to)));
                engine.text_state(node);
            }
            10 => {
                self.log.lock().unwrap().push(format!("wheel {at:?}"));
                engine.wheel(at, [3.0, 90.0 - at[1] / 4.0], at[0] > 100.0, modifiers);
            }
            11 => {
                self.log.lock().unwrap().push(format!("scroll {id} {at:?}"));
                engine.update();
                engine.scroll_toward(node, at, at[0] > 200.0, self.now);
                engine.fling(node, [at[1], -at[0]], self.now, at[0] > 0.0);
            }
            12 => {
                self.log.lock().unwrap().push(format!("show {id}"));
                engine.scroll_into_view(node, [Align::Nearest; 2], true);
            }
            13 | 14 => {
                let kind = self.random.below(5);
                self.log.lock().unwrap().push(format!("top layer {kind} {id}"));
                match kind {
                    0 => engine.show_top_layer(id, TopKind::Modal),
                    1 | 2 => engine.show_top_layer(id, TopKind::Auto),
                    3 => engine.hide_top_layer(id),
                    _ => {
                        engine.dismiss("escape");
                    }
                }
            }
            15 | 16 => {
                let ends = [id, self.random.below(12) as u32, other, self.random.below(12) as u32];
                self.log.lock().unwrap().push(format!("select {ends:?}"));
                engine.set_page_selection(ends);
            }
            _ => {
                let width = [0.0, 1.0, 320.0, 400.0, 3000.0][self.random.below(5)];
                self.log.lock().unwrap().push(format!("resize {width}, picture {id}"));
                engine.set_env(Env { width, height: 800.0, dark: at[0] > 200.0, reduced_motion: at[1] > 700.0, hover: true });
                engine.set_picture(id, Some([at[0], at[1]]));
                engine.set_hosted(id, hosted::CONTROL, at[0] > 100.0);
            }
        }
    }

    /// A point on the thumb or the track of a scroll bar that shows.
    fn place_on_a_bar(&mut self) -> Option<[f32; 2]> {
        let log = self.page.log.borrow();
        let mut items: Vec<u32> = log.states.iter().filter(|(_, s)| s.above != 0).map(|(item, _)| *item).collect();
        items.sort_unstable();
        let item = *items.get(self.random.below(items.len().max(1)))?;
        let [x, y, w, h] = log.states[&item].clip_rect;
        let (m, way) = (log.matrix_of(item), self.random.below(100) as f32 / 100.0);
        let p = if w > h { [x + w * way, y + h / 2.0] } else { [x + w / 2.0, y + h * way] };
        Some([m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]])
    }

    /// Every item is in one that is there, and only the mouse holds a bar.
    fn check_items(&self) {
        let log = self.page.log.borrow();
        assert_eq!(log.states.values().filter(|s| s.above != 0).count(), self.page.engine.bar_count());
        // What is in a page that does not show gets its place when it shows.
        let engine = &self.page.engine;
        let holds = |node: NodeId, item: u32| engine.nodes[node as usize].layout.as_deref().is_some_and(|l| l.item == item || l.sleeve.as_ref().is_some_and(|s| s.item == item));
        let blank = |item: u32| {
            let mut up = (0..engine.nodes.len() as NodeId).find(|node| holds(*node, item)).unwrap_or(NONE);
            while up != NONE && !engine.nodes[up as usize].layout.as_deref().is_some_and(|l| l.blank) {
                up = engine.paint_parent(up);
            }
            up != NONE
        };
        let lost = log.states.iter().find(|(item, s)| s.parent == LOST && !blank(**item));
        assert!(lost.is_none(), "an item without a place: {lost:?}");
        assert_eq!(self.page.engine.scroll.grip.is_some(), self.page.engine.input.pointers.iter().any(|p| p.gesture == Gesture::Bar));
    }

    fn frame(&mut self) {
        self.now += self.random.below(300) as f64;
        self.say(format!("frame {}", self.now));
        self.page.engine.frame(self.now);
        self.page.flush();
        self.page.engine.observe();
        while self.page.engine.next_event().is_some() {
            // The listener changes the page, and sometimes takes all of it away.
            if self.random.one_in(4) {
                self.change(true);
            }
            if self.random.one_in(12) {
                self.say("no root".into());
                self.page.engine.set_root(0);
            }
            let prevented = self.random.one_in(3);
            self.page.engine.answer(prevented);
        }
        self.keep_a_root(self.live[0]);
        self.page.flush();
        self.check_items();
        self.check_picture();
        self.check_selection();
    }

    /// What was left out because it did not show, and came back, looks like a new paint.
    fn check_picture(&mut self) {
        if self.page.engine.has_selection() || !self.random.one_in(4) {
            return;
        }
        // A caret blinks, and the marks of a text field come and go with the focus.
        let holds = |([_, _, w, _], what): &([f32; 4], String)| *w != 1.0 && !what.contains("a: 0.35 }");
        let drawn = |page: &Page| -> Parts { page.parts([400.0, 800.0]).into_iter().filter(holds).collect() };
        let before = drawn(&self.page);
        self.page.engine.repaint_at_once();
        self.page.flush();
        let after = drawn(&self.page);
        assert!(same_parts(&before, &after), "{before:?}, and in a new paint {after:?}");
    }

    /// The marks on the screen are those of a new paint, and the text between the ends is the same from both sides.
    fn check_selection(&mut self) {
        if !self.page.engine.has_selection() {
            return;
        }
        let drawn = |page: &Page| -> [Parts; 2] {
            page.parts([3000.0, 800.0]).into_iter().partition::<Vec<_>, _>(|(_, what)| what.contains("a: 0.6 }")).into()
        };
        let [before, rest] = drawn(&self.page);
        self.page.engine.refresh_selection();
        self.page.engine.repaint();
        self.page.flush();
        let [marks, others] = drawn(&self.page);
        // A text at the edge of two pixels can take the other one, and its marks go with it.
        if same_parts(&rest, &others) {
            assert!(same_parts(&before, &marks), "marks {before:?}, and in a new paint {marks:?}");
        }
        // A drag goes on, unless a script sets the selection.
        if !self.random.one_in(8) {
            return;
        }
        let engine = &mut self.page.engine;
        let Some(ends @ [anchor, from, head, to]) = engine.selection() else { return };
        let text = engine.selected_text();
        engine.text_rects(ends);
        engine.set_page_selection([head, to, anchor, from]);
        assert_eq!(engine.selection(), Some([head, to, anchor, from]));
        assert_eq!(engine.selected_text(), text);
        engine.set_page_selection(ends);
        self.page.flush();
    }

    fn rects(&self) -> Vec<(u32, Option<[f32; 4]>)> {
        let engine = &self.page.engine;
        self.live.iter().map(|id| (*id, engine.rect(engine.node_of(*id)))).collect()
    }

    /// The tree with its boxes, for a message.
    fn describe(&self) -> Vec<String> {
        let engine = &self.page.engine;
        let mut out = Vec::new();
        let mut open = vec![(engine.root, 0)];
        while let Some((node, depth)) = open.pop() {
            let slot = &engine.nodes[node as usize];
            let words = slot.element.as_deref().map(|e| {
                let classes: Vec<&str> = e.classes.iter().map(|c| &**engine.atoms.name(*c)).collect();
                format!("<{} \"{}\" {:x}>", engine.atoms.name(e.tag), classes.join(" "), e.state)
            });
            let (style, rect) = (&slot.style, engine.rect(node));
            let (words, text) = (words.unwrap_or_default(), slot.text.as_deref().unwrap_or(""));
            let pad = " ".repeat(depth);
            out.push(format!("{pad}{} {words}{text:?} {:?}/{:?} {rect:?}", slot.public, style.outer, style.layout.display));
            open.extend(slot.children.iter().rev().map(|n| (*n, depth + 1)));
        }
        out
    }

    /// An update leaves no box in the tree that still has to collect its children.
    fn check_boxes(&self) {
        let engine = &self.page.engine;
        let mut open = vec![engine.root];
        while let Some(node) = open.pop().filter(|n| *n != NONE) {
            let slot = &engine.nodes[node as usize];
            let Some(state) = slot.layout.as_deref() else { continue };
            assert!(slot.flags & flag::BOXES == 0, "{} waits for its children", slot.public);
            open.extend(&state.boxes);
        }
    }

    fn check_places(&self) {
        for (id, rect) in self.rects() {
            assert!(rect.unwrap_or_default().iter().all(|v| v.is_finite()), "the box of {id} is {rect:?}");
            let (_, metrics) = self.page.engine.metrics(self.page.engine.node_of(id));
            assert!(metrics.iter().all(|v| v.is_finite()), "the metrics of {id} are {metrics:?}");
        }
    }

    /// A row that the engine hides must have nothing on the screen, and a covered page nothing with `visibility: visible`.
    fn check_hidden(&self) {
        let (engine, log) = (&self.page.engine, self.page.log.borrow());
        for slot in &engine.nodes {
            // A text and an inline element are in the lines of a box further out.
            let own = slot.layout.as_deref().or_else(|| engine.nodes.get(slot.box_parent as usize)?.layout.as_deref());
            let Some(state) = own.filter(|s| s.item != 0 && slot.style.text.visible && !log.hidden.is_empty()) else { continue };
            // The item and those around it, from the inside out.
            let mut way = vec![state.item];
            while let Some(up) = log.states.get(&way[way.len() - 1]).map(|s| s.parent).filter(|p| *p != 0) {
                way.push(up);
            }
            if !way.iter().any(|item| log.hidden.contains(item)) {
                continue;
            }
            // From, to on each axis, in the item, and then in each one around it.
            let mut shows = [[0.0, state.layout.size.width], [0.0, state.layout.size.height]];
            for (index, item) in way.iter().enumerate() {
                let next = &log.states[item];
                if index > 0 && next.clip != 0 {
                    let [x, y, w, h] = next.clip_rect;
                    let clip = [[x, x + w], [y, y + h]];
                    shows = [0, 1].map(|i| [0, 1].map(|end| shows[i][end] - next.scroll[i]));
                    shows = [0, 1].map(|i| [shows[i][0].max(clip[i][0]), shows[i][1].min(clip[i][1])]);
                }
                if shows.iter().any(|[from, to]| to <= from) {
                    break;
                }
                let [x, y] = shows;
                let points = [[x[0], y[0]], [x[1], y[0]], [x[0], y[1]], [x[1], y[1]]];
                let m = next.matrix;
                let points = points.map(|[x, y]| [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
                shows = [0, 1].map(|i| [points.iter().map(|p| p[i]).fold(f32::INFINITY, f32::min), points.iter().map(|p| p[i]).fold(f32::NEG_INFINITY, f32::max)]);
            }
            assert!(shows.iter().any(|[from, to]| to <= from), "{} is hidden and shows at {shows:?}", slot.public);
        }
    }

    /// Of what shows, nothing waits for the picture to be out. The rest is drawn at some other time, or a change comes first.
    fn check_late(&mut self) {
        let engine = &self.page.engine;
        if engine.paint_dirty || engine.layout_dirty || !engine.has_late_boxes() || self.random.one_in(3) {
            return;
        }
        self.say("draw the rest".into());
        assert_eq!(self.page.finish(), Undrawn::default());
        assert!(!self.page.engine.has_late_boxes());
        RESTS.fetch_add(1, Ordering::Relaxed);
    }

    /// What the changes left has to look like the same document styled from the start.
    fn check_styles(&mut self) {
        self.page.engine.input.now = self.now;
        self.page.flush();
        self.check_boxes();
        let before = self.rects();
        let styles = self.styles();
        let tree = self.describe();
        let env = Env { width: self.page.engine.env.width, height: 800.0, dark: false, reduced_motion: true, hover: true };
        self.page.engine.set_env(env);
        let root = self.page.engine.root;
        self.page.engine.mark(root, flag::SUBTREE);
        self.page.flush();
        for ((id, before), (_, after)) in before.into_iter().zip(self.rects()) {
            let near = match (before, after) {
                (Some(a), Some(b)) => (0..4).all(|i| (a[i] - b[i]).abs() < 0.1),
                (a, b) => a == b,
            };
            if !near {
                for (old, new) in tree.iter().zip(self.describe()) {
                    println!("{}{new}{}", if *old == new { "  " } else { "! " }, if *old == new { "".into() } else { format!("\n    was {old}") });
                }
                panic!("{id} has {before:?} and should have {after:?}");
            }
        }
        for ((id, before), (_, after)) in styles.into_iter().zip(self.styles()) {
            if before != after {
                let (old, new) = (format!("{before:#?}"), format!("{after:#?}"));
                let other: Vec<_> = old.lines().zip(new.lines()).filter(|(a, b)| a != b).take(9).collect();
                panic!("the style of {id} has and should have {other:#?}");
            }
        }
    }

    /// The styles of the elements in the document. What was taken out keeps an old one, and a text only follows what it inherits.
    fn styles(&self) -> Vec<(u32, Rc<Style>)> {
        let engine = &self.page.engine;
        let mut out = Vec::new();
        let mut open = vec![engine.root];
        while let Some(slot) = open.pop().map(|node| &engine.nodes[node as usize]) {
            if slot.element.is_some() {
                out.push((slot.public, slot.style.clone()));
            }
            open.extend(&slot.children);
        }
        out
    }

    fn close(mut self) {
        for id in std::mem::take(&mut self.live) {
            self.page.engine.remove(id);
        }
        self.page.flush();
        assert_eq!(self.page.engine.sweep(usize::MAX), 0);
        let engine = &self.page.engine;
        assert!(engine.nodes.iter().all(|n| n.flags & flag::LIVE == 0), "nodes stay");
        assert!(engine.nodes.iter().all(|n| n.element.is_none() && n.text.is_none() && n.layout.is_none()), "their memory stays");
        assert!(engine.moving.is_empty() && engine.containers.is_empty() && engine.controls.is_empty(), "lists stay");
        let log = self.page.log.borrow();
        assert_eq!((log.live_items, log.live_paragraphs), (0, 0), "items and paragraphs stay");
    }
}

fn any(seed: u64, log: Arc<Mutex<Vec<String>>>) {
    let mut run = Run::new(seed, log);
    let list = (seed % 5 == 0).then(|| run.add_list());
    for _ in 0..STEPS {
        if run.random.one_in(3) { run.act() } else { run.change(true) }
        let scroller = list.map_or(NONE, |list| run.page.engine.node_of(list));
        if scroller != NONE && run.random.one_in(5) {
            let to = [0.0, run.random.below(2000) as f32 - 200.0];
            run.say(format!("scroll the list to {to:?}"));
            run.page.engine.scroll_to(scroller, to);
        }
        run.check_late();
        if run.random.one_in(60) {
            run.new_tables();
        }
        if run.random.one_in(4) {
            run.page.engine.sweep(run.random.below(20));
            run.frame();
            run.check_places();
            run.check_boxes();
            run.check_hidden();
            run.check_late();
        }
    }
    run.close();
}

fn styles(seed: u64, log: Arc<Mutex<Vec<String>>>) {
    let mut run = Run::new(seed, log);
    let env = Env { width: 400.0, height: 800.0, dark: false, reduced_motion: true, hover: true };
    run.page.engine.set_env(env);
    for _ in 0..STEPS / 3 {
        for _ in 0..1 + run.random.below(4) {
            run.change(false);
        }
        run.check_styles();
    }
    run.close();
}

/// Runs documents until the time is over, each in its own thread, so that one without an end is found. Returns their number.
fn repeat(name: &str, seconds: u64, one: fn(u64, Arc<Mutex<Vec<String>>>)) -> u64 {
    let number = |key: &str| std::env::var(key).ok().and_then(|v| v.parse::<u64>().ok());
    let time = Duration::from_secs(number("VGCSS_RANDOM_SECONDS").unwrap_or(seconds));
    let (start, first) = (Instant::now(), number("VGCSS_RANDOM_SEED").unwrap_or(1));
    let mut seed = first;
    while seed == first || start.elapsed() < time {
        let log = Arc::new(Mutex::new(Vec::new()));
        let (done, wait) = mpsc::channel();
        let steps = log.clone();
        let thread = std::thread::Builder::new().stack_size(4 << 20).spawn(move || {
            one(seed, steps);
            let _ = done.send(());
        });
        let answer = wait.recv_timeout(LIMIT);
        if answer.is_err() {
            let steps = log.lock().unwrap_or_else(|e| e.into_inner());
            let last = steps[steps.len().saturating_sub(number("VGCSS_RANDOM_LINES").unwrap_or(12) as usize)..].join("\n  ");
            let reason = if answer == Err(mpsc::RecvTimeoutError::Timeout) { "has no end" } else { "panics" };
            panic!("{name}: seed {seed} {reason} after {} steps:\n  {last}", steps.len());
        }
        thread.unwrap().join().unwrap();
        seed += 1;
    }
    println!("{name}: {} documents in {:?}", seed - first, start.elapsed());
    seed - first
}

#[test]
fn random_changes_and_input_do_no_harm() {
    let documents = repeat("any", 10, any);
    let rests = RESTS.load(Ordering::Relaxed);
    println!("any: the rest of a page was drawn {rests} times");
    // A single seed can be a document without a long list.
    assert!(rests > 0 || documents < 50, "no document had something that is drawn after the picture");
}

#[test]
fn random_changes_give_the_style_of_a_new_document() {
    repeat("styles", 10, styles);
}
