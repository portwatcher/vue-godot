//! Pointers, keys, focus, the top layer, and the queue of events for the caller.
//!
//! The engine never calls into JavaScript. It puts events in a queue; the host takes one, sends it,
//! and returns the answer. No part of the engine is borrowed while a listener runs, so a listener
//! can change and measure the document.

use crate::bars::BarId;
use crate::dom::{state, Kind, NodeId, NONE};
use crate::engine::{flag, is_gone, Engine};
use crate::parts::Parts;
use crate::keys;
use crate::layout::Item;
use crate::paint::{radii, unmapped, Lifts};
use crate::style::{Outer, CURSORS};
use std::collections::VecDeque;
use std::fmt::Write;

/// Names in the order of the bits in `Node::listens`.
pub const EVENTS: [&str; 38] = [
    "pointerover", "pointerout", "pointerdown", "pointermove", "pointerup", "pointercancel", "click", "contextmenu", "wheel",
    "keydown", "keyup", "focusin", "focusout", "beforeinput", "input", "change", "compositionstart", "compositionupdate",
    "compositionend", "selectionchange", "scroll", "scrollend", "load", "error", "transitionrun", "transitionstart",
    "transitionend", "transitioncancel", "animationstart", "animationiteration", "animationend", "animationcancel", "resize",
    "dismiss", "selectstart", "copy", "intersection", "",
];
/// An act without an event for the caller.
/// Milliseconds.
const UNIT_KEYS_TIME: f64 = 30.0;
const INTERNAL: &str = "";

/// How far a finger may move and still tap, in CSS pixels.
const SLOP: f32 = 8.0;
const LONG_PRESS_MS: f64 = 500.0;
const DOUBLE_CLICK_MS: f64 = 500.0;
const LINE: f32 = 40.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PointerKind {
    Mouse,
    Touch,
    Pen,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct Modifiers {
    pub alt: bool,
    pub ctrl: bool,
    pub meta: bool,
    pub shift: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct PointerInput {
    pub id: i32,
    pub kind: PointerKind,
    pub at: [f32; 2],
    pub button: i32,
    pub buttons: u32,
    pub modifiers: Modifiers,
}

/// What the engine does when nobody prevents it.
pub enum Act {
    None,
    PointerDown { pointer: i32, node: u32, on_bar: bool },
    /// The listeners can keep the focus until the finger has left.
    TapEnd,
    TapFocus { node: u32, at: [f32; 2] },
    Wheel { node: u32, delta: [f32; 2], notch: bool },
    Key { node: u32, key: keys::Key },
    KeyUp { node: u32, key: keys::Key },
    Edit { node: u32, edit: crate::edit::Edit },
    /// A click on a colour field.
    PickColor { node: u32 },
    /// The press of a mouse on the page.
    SelectText { pointer: i32, at: [f32; 2], button: i32, count: u32, shift: bool },
    SelectAll,
    Copy,
}

struct Pending {
    kind: &'static str,
    target: u32,
    json: String,
    act: Act,
}

#[derive(Clone, Copy, PartialEq)]
pub enum Gesture {
    /// Mouse, or a finger that has not decided yet.
    Open,
    /// The finger belongs to the caller: no scroll and no click.
    Free,
    Scroll { node: NodeId, axes: [bool; 2] },
    Select { node: NodeId },
    /// The mouse selects text of the page.
    Text,
    /// The thumb of a slider follows.
    Slide { node: NodeId },
    /// The mouse holds a scroll bar, see `Scrolling::grip`.
    Bar,
    /// The press stopped a fling or opened a menu.
    Spent,
}

pub struct Pointer {
    pub input: PointerInput,
    over: u32,
    down: u32,
    captured: u32,
    start: [f32; 2],
    since: f64,
    /// The time of a long press is over.
    due: bool,
    /// A mouse is over text that it can select.
    on_text: bool,
    /// A mouse is over a scroll bar.
    bar: Option<BarId>,
    pub gesture: Gesture,
    keep_focus: bool,
    samples: Vec<(f64, [f32; 2])>,
    /// Frames since the last move.
    still: u32,
}

/// The moves in this time before the release give the speed of a throw.
const THROW_MS: f64 = 100.0;

/// The slope at time 0 of the line, or of the parabola, that is closest to the points.
fn slope(points: impl Iterator<Item = (f64, f64)> + Clone, bent: bool) -> f64 {
    let count = points.clone().count() as f64;
    let mean = |f: &dyn Fn(f64, f64) -> f64| points.clone().map(|(t, y)| f(t, y)).sum::<f64>() / count;
    let (t1, t2, y) = (mean(&|t, _| t), mean(&|t, _| t * t), mean(&|_, y| y));
    let tt = mean(&|t, _| (t - t1) * (t - t1));
    let ty = mean(&|t, v| (t - t1) * (v - y));
    if tt <= 0.0 {
        return 0.0;
    }
    if !bent {
        return ty / tt;
    }
    let ts = mean(&|t, _| (t - t1) * (t * t - t2));
    let ss = mean(&|t, _| (t * t - t2) * (t * t - t2));
    let sy = mean(&|t, v| (t * t - t2) * (v - y));
    let det = tt * ss - ts * ts;
    // Too few different times for a parabola.
    if det <= 1e-9 * tt * ss { ty / tt } else { (ty * ss - sy * ts) / det }
}

impl Pointer {
    /// The scroll bar below a mouse that holds nothing.
    pub fn rests_on(&self) -> Option<BarId> {
        self.bar.filter(|_| self.down == 0)
    }

    pub fn is_down(&self) -> bool {
        self.down != 0
    }

    /// Keeps the last three places too when frames are so slow that they are old.
    fn remember(&mut self, now: f64) {
        self.samples.push((now, self.input.at));
        while self.samples.len() > 3 && now - self.samples[0].0 > THROW_MS {
            self.samples.remove(0);
        }
    }

    /// Pixels in a second at the release, which is the last sample. The host joins the moves of one frame, and their time is
    /// the time of the frame.
    ///
    /// Android puts a parabola through the places and takes its slope at the end, because a throw gets faster until the
    /// finger leaves. With times that are only those of frames the parabola alone shakes, so a line through the same
    /// places holds it.
    fn velocity(&self) -> [f32; 2] {
        let mut samples = &self.samples[..];
        // The release repeats the last place, some time later.
        if let [.., before, last] = samples {
            if samples.len() > 2 && before.1 == last.1 && last.0 - before.0 < 50.0 {
                samples = &samples[..samples.len() - 1];
            }
        }
        let last = samples[samples.len() - 1];
        let recent = samples.iter().position(|(t, _)| last.0 - t <= THROW_MS).unwrap_or(0);
        if samples[recent].1 != last.1 {
            samples = &samples[recent..];
        }
        std::array::from_fn(|i| {
            let places = || samples.iter().map(|(t, p)| ((t - last.0) / 1000.0, f64::from(last.1[i] - p[i])));
            let line = slope(places(), false);
            let bent = if samples.len() > 3 { slope(places(), true) } else { line };
            (if bent * line > 0.0 { 0.7 * bent + 0.3 * line } else { line }) as f32
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TopKind {
    Modal,
    Auto,
    Manual,
}

pub struct TopEntry {
    pub node: NodeId,
    pub kind: TopKind,
    /// Public id of the element that had the focus before.
    before: u32,
}

pub struct Input {
    /// A new queue for each nested call, so that `focus()` in a listener sends only its own events.
    queues: Vec<VecDeque<Pending>>,
    out: Vec<Pending>,
    awaiting: Vec<Act>,
    pub pointers: Vec<Pointer>,
    pub focused: NodeId,
    pub top: Vec<TopEntry>,
    pub now: f64,
    /// The screen keyboard of Android sends Backspace once for each UTF-16 unit that it takes away, and Godot parts it from the
    /// field after Enter.
    pub android_keyboard: bool,
    /// How many of these are for a letter that is gone already, and the time of the first one.
    pub spare_keys: (usize, f64),
    skipped_keys: usize,
    /// Time, place and count of the last click.
    clicked: (f64, [f32; 2], u32),
    pressed_by_space: u32,
    observed: Vec<(u32, [f32; 6])>,
    keyboard: bool,
    tap_prevented: bool,
    /// The last paint that `follow_content` knows, and how many scroll bars there were.
    seen: (u32, usize),
    /// Whether a transition or an animation ran in the last frame. One that is over stays in `Engine::moving`, but does not count.
    pub ran: bool,
}

impl Default for Input {
    fn default() -> Input {
        Input {
            queues: vec![VecDeque::new()],
            out: Vec::new(),
            awaiting: Vec::new(),
            pointers: Vec::new(),
            focused: NONE,
            top: Vec::new(),
            now: 0.0,
            android_keyboard: false,
            spare_keys: (0, 0.0),
            skipped_keys: 0,
            clicked: (f64::MIN, [0.0; 2], 0),
            pressed_by_space: 0,
            observed: Vec::new(),
            keyboard: false,
            tap_prevented: false,
            seen: (0, 0),
            ran: false,
        }
    }
}

/// A JSON string with its quotes.
pub fn quoted(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

impl Modifiers {
    fn json(self) -> String {
        format!("\"alt\":{},\"ctrl\":{},\"meta\":{},\"shift\":{}", self.alt, self.ctrl, self.meta, self.shift)
    }
}

impl Engine {
    // -------------------------------------------------------------- queue

    pub fn push_event(&mut self, kind: &'static str, target: u32, fields: &str, act: Act) {
        let comma = if fields.is_empty() { "" } else { "," };
        let json = if kind == INTERNAL { String::new() } else { format!("{{\"type\":\"{kind}\",\"target\":{target}{comma}{fields}}}") };
        self.input.out.push(Pending { kind, target, json, act });
    }

    /// New events go before the ones that wait, because they belong to the event that made them.
    fn settle(&mut self) {
        let out = std::mem::take(&mut self.input.out);
        if let Some(queue) = self.input.queues.last_mut() {
            for pending in out.into_iter().rev() {
                queue.push_front(pending);
            }
        }
    }

    pub fn begin_events(&mut self) {
        self.settle();
        self.input.queues.push(VecDeque::new());
    }

    pub fn end_events(&mut self) {
        if self.input.queues.len() > 1 {
            self.input.queues.pop();
        }
    }

    pub fn wanted(&self, node: NodeId, kind: &str) -> bool {
        let Some(bit) = EVENTS.iter().position(|e| *e == kind) else { return false };
        let mut up = node;
        while up != NONE {
            if self.nodes[up as usize].listens & (1 << bit) != 0 {
                return true;
            }
            up = self.nodes[up as usize].parent;
        }
        false
    }

    /// The next event for the caller. Send it, then call `answer`.
    pub fn next_event(&mut self) -> Option<String> {
        self.settle();
        loop {
            let pending = self.input.queues.last_mut()?.pop_front()?;
            let node = self.node_of(pending.target);
            if node == NONE {
                continue;
            }
            if pending.kind != INTERNAL && self.wanted(node, pending.kind) {
                self.input.awaiting.push(pending.act);
                return Some(pending.json);
            }
            self.run(pending.act, false);
            self.settle();
        }
    }

    pub fn answer(&mut self, prevented: bool) {
        if let Some(act) = self.input.awaiting.pop() {
            self.run(act, prevented);
            self.settle();
        }
    }

    pub fn listen(&mut self, id: u32, kind: &str, on: bool) {
        let node = self.node_of(id);
        let Some(bit) = EVENTS.iter().position(|e| *e == kind && !e.is_empty()) else { return };
        if node == NONE {
            return;
        }
        let listens = &mut self.nodes[node as usize].listens;
        if on { *listens |= 1 << bit } else { *listens &= !(1 << bit) }
        if kind == "resize" {
            self.input.observed.retain(|(n, _)| *n != id);
            if on {
                self.input.observed.push((id, [f32::NAN; 6]));
            }
        }
    }

    fn run(&mut self, act: Act, prevented: bool) {
        match act {
            Act::None => {}
            Act::PointerDown { pointer, node, on_bar } => {
                let Some(p) = self.input.pointers.iter_mut().find(|p| p.input.id == pointer) else { return };
                p.keep_focus = prevented;
                if !prevented && p.input.kind != PointerKind::Touch {
                    let PointerInput { at, button, kind, modifiers: Modifiers { shift, .. }, .. } = p.input;
                    // Another press can have come before the answer.
                    if on_bar || p.gesture == Gesture::Bar {
                        self.focus_around(node);
                        return;
                    }
                    let count = if button == 0 { self.click_count(at) } else { 1 };
                    self.focus_from_press(node, at, count, button);
                    self.press_slider(pointer, node, at, button);
                    if kind == PointerKind::Mouse {
                        self.press_text(pointer, at, button, count, shift);
                    }
                }
            }
            Act::TapEnd => self.input.tap_prevented |= prevented,
            Act::TapFocus { .. } if self.input.tap_prevented => {}
            Act::TapFocus { node, at } => self.focus_from_press(node, at, self.input.clicked.2, -1),
            Act::Wheel { node, delta, notch } if !prevented => self.wheel_scroll(self.node_of(node), delta, notch),
            Act::Key { node, key } if !prevented => self.key_default(self.node_of(node), &key),
            Act::KeyUp { node, key } if !prevented => {
                if key.key == " " && self.input.pressed_by_space == node {
                    self.keyboard_click(self.node_of(node));
                }
            }
            Act::Edit { node, edit } if !prevented => self.apply_edit(self.node_of(node), edit),
            Act::PickColor { node } if !prevented => self.pick_color(node),
            Act::SelectText { pointer, at, button, count, shift } if !prevented => self.start_text(pointer, at, button, count, shift),
            Act::SelectAll if !prevented => self.select_page(),
            Act::Copy if !prevented => self.copy_text(),
            Act::Edit { node, .. } => self.sync_text_input(self.node_of(node)),
            _ => {}
        }
        if self.input.pressed_by_space != 0 && self.node_of(self.input.pressed_by_space) == NONE {
            self.input.pressed_by_space = 0;
        }
    }

    // ----------------------------------------------------------- hit test

    /// The element of any node: text belongs to its parent, a pseudo element to its host.
    pub fn element_of(&self, node: NodeId) -> NodeId {
        let mut at = node;
        while at != NONE {
            at = match self.nodes[at as usize].kind {
                Kind::Element => return at,
                Kind::Anonymous => self.nodes[at as usize].box_parent,
                _ => self.nodes[at as usize].parent,
            };
        }
        NONE
    }

    fn hit_box(&self, node: NodeId, point: [f32; 2], lifts: &Lifts) -> NodeId {
        let slot = &self.nodes[node as usize];
        let Some(state) = slot.layout.as_deref() else { return NONE };
        // A row of a list that is far from what shows, or a page that is covered. After a layout that is known only with the next paint.
        if !state.shows() && !self.paint_dirty {
            return NONE;
        }
        let Some(p) = unmapped(&self.local_matrix(node), point) else { return NONE };
        let is_root = node == self.root;
        let [top, _, _, left] = crate::paint::borders(&slot.style);
        let port = self.port(node);
        let inside = |p: [f32; 2], at: [f32; 2], size: [f32; 2]| (0..2).all(|i| p[i] >= at[i] && p[i] < at[i] + size[i]);
        if is_root || !slot.style.clips || inside(p, [left, top], port) {
            let content = [p[0] + state.scroll[0], p[1] + state.scroll[1]];
            for (_, child) in self.paint_order(node, lifts).into_iter().rev() {
                let parent = self.paint_parent(child);
                let point = if parent == node {
                    content
                } else {
                    let Some(point) = self.reach(content, node, parent) else { continue };
                    point
                };
                let hit = self.hit_box(child, point, lifts);
                if hit != NONE {
                    return hit;
                }
            }
            for placed in state.ifc.iter().flat_map(|i| i.placed.iter().map(move |p| (i, p))) {
                let (ifc, placed) = placed;
                let Some(&Item::Text(text)) = ifc.items.get(placed.item as usize) else { continue };
                let style = &self.nodes[text as usize].style;
                let at = [placed.x, placed.baseline - placed.ascent];
                if style.text.pointer_events && style.text.visible && inside(content, at, [placed.width, placed.ascent + placed.descent]) {
                    return text;
                }
            }
            // The paddings and borders of the inline elements, those further in first.
            for (ifc, slice) in state.ifc.iter().flat_map(|i| i.slices.iter().rev().map(move |s| (i, s))) {
                let inline = ifc.inlines[slice.inline as usize].node;
                let style = &self.nodes[inline as usize].style;
                let [x, y, w, h] = slice.rect();
                if style.text.pointer_events && style.text.visible && inside(content, [x, y], [w, h]) {
                    return inline;
                }
            }
        }
        let size = [state.layout.size.width, state.layout.size.height];
        let own = slot.kind != Kind::Anonymous && slot.style.text.pointer_events && slot.style.text.visible;
        if !own || !inside(p, [0.0; 2], size) {
            return NONE;
        }
        // The cut corners of a rounded box are not part of it.
        let r = radii(&slot.style, size);
        let corners = [(0.0, 0.0, r[0]), (size[0], 0.0, r[1]), (size[0], size[1], r[2]), (0.0, size[1], r[3])];
        let cut = corners.iter().any(|&(cx, cy, r)| {
            let [dx, dy] = [r[0] - (p[0] - cx).abs(), r[1] - (p[1] - cy).abs()];
            dx > 0.0 && dy > 0.0 && (dx / r[0]).hypot(dy / r[1]) > 1.0
        });
        if cut { NONE } else { node }
    }

    /// A point in the content of `holder`, seen from the content of a box inside. Nothing when a box between them cuts it
    /// off. Only `lets_through` boxes are between them, so nothing there is transformed.
    fn reach(&self, point: [f32; 2], holder: NodeId, inside: NodeId) -> Option<[f32; 2]> {
        let mut way = Vec::new();
        let mut up = inside;
        while up != NONE && up != holder {
            way.push(up);
            up = self.paint_parent(up);
        }
        let mut p = point;
        for node in way.into_iter().rev() {
            let m = self.local_matrix(node);
            p = [p[0] - m[4], p[1] - m[5]];
            let style = &self.nodes[node as usize].style;
            let [top, _, _, left] = crate::paint::borders(style);
            let port = self.port(node);
            if style.clips && !(p[0] >= left && p[1] >= top && p[0] < left + port[0] && p[1] < top + port[1]) {
                return None;
            }
            let scroll = self.scroll_of(node);
            p = [p[0] + scroll[0], p[1] + scroll[1]];
        }
        Some(p)
    }

    /// The topmost element at a viewport position. The page itself when nothing else is there.
    pub fn hit_test(&self, at: [f32; 2]) -> NodeId {
        self.element_of(self.hit_inside(at))
    }

    /// The same, but the text or the pseudo element itself.
    pub fn hit_inside(&self, at: [f32; 2]) -> NodeId {
        self.look_at(at, true).0
    }

    /// The same, and the scroll bar there. A bar belongs to the box that it scrolls.
    fn look_at(&self, at: [f32; 2], bars: bool) -> (NodeId, Option<BarId>) {
        if self.root == NONE || self.nodes[self.root as usize].layout.is_none() {
            return (NONE, None);
        }
        let hit = self.hit_box(self.root, at, &self.lifts());
        let hit = if hit == NONE { self.root } else { hit };
        if let Some(bar) = self.bar_at(hit, at).filter(|_| bars) {
            return (bar.0, Some(bar));
        }
        (if self.is_inert(self.element_of(hit)) { self.modal_node().unwrap_or(hit) } else { hit }, None)
    }

    /// Whether a press at this position belongs to the document, and not to what is behind it.
    pub fn covers(&self, at: [f32; 2]) -> bool {
        self.modal().is_some() || (self.root != NONE && self.hit_box(self.root, at, &self.lifts()) != NONE)
    }

    fn modal(&self) -> Option<usize> {
        self.input.top.iter().rposition(|t| t.kind == TopKind::Modal)
    }

    /// The topmost modal dialog.
    pub fn modal_node(&self) -> Option<NodeId> {
        self.modal().map(|index| self.input.top[index].node)
    }

    /// The topmost modal dialog and what is above it, or nothing when the whole page can be used.
    pub fn in_front(&self) -> Option<Vec<NodeId>> {
        self.modal().map(|index| self.input.top[index..].iter().map(|t| t.node).collect())
    }

    pub fn is_inside(&self, node: NodeId, ancestor: NodeId) -> bool {
        let mut up = node;
        while up != NONE {
            if up == ancestor {
                return true;
            }
            up = self.nodes[up as usize].parent;
        }
        false
    }

    /// Outside the topmost modal dialog, and not in an entry above it.
    pub fn is_inert(&self, node: NodeId) -> bool {
        self.modal().is_some_and(|index| !self.input.top[index..].iter().any(|t| self.is_inside(node, t.node)))
    }

    pub fn public(&self, node: NodeId) -> u32 {
        if node == NONE { 0 } else { self.nodes[node as usize].public }
    }

    // ----------------------------------------------------------- pointers

    fn pointer_fields(input: &PointerInput, related: u32, detail: u32) -> String {
        let kind = match input.kind {
            PointerKind::Mouse => "mouse",
            PointerKind::Touch => "touch",
            PointerKind::Pen => "pen",
        };
        format!(
            "\"related\":{related},\"pointerId\":{},\"pointerType\":\"{kind}\",\"x\":{},\"y\":{},\"button\":{},\"buttons\":{},\"detail\":{detail},{}",
            input.id, input.at[0], input.at[1], input.button, input.buttons, input.modifiers.json()
        )
    }

    fn send_pointer(&mut self, kind: &'static str, target: u32, input: &PointerInput, related: u32, detail: u32, act: Act) {
        let mut input = *input;
        if matches!(kind, "pointerover" | "pointerout" | "pointermove" | "pointercancel") {
            input.button = -1;
        }
        let fields = Self::pointer_fields(&input, related, detail);
        self.push_event(kind, target, &fields, act);
    }

    fn set_chain(&mut self, node: NodeId, bits: u32, on: bool) {
        let mut up = node;
        while up != NONE {
            self.set_state_of(up, bits, on);
            up = self.nodes[up as usize].parent;
        }
    }

    fn move_over(&mut self, index: usize, next: u32) {
        let (old, input) = (self.input.pointers[index].over, self.input.pointers[index].input);
        if old == next {
            return;
        }
        self.input.pointers[index].over = next;
        if old != 0 {
            let act = if input.kind == PointerKind::Touch { Act::TapEnd } else { Act::None };
            self.send_pointer("pointerout", old, &input, next, 0, act);
        }
        if next != 0 {
            self.send_pointer("pointerover", next, &input, old, 0, Act::None);
        }
        // `:hover` is for pointers that can hover. A finger would leave it behind.
        if input.kind == PointerKind::Mouse {
            let (from, to) = (self.node_of(old), self.node_of(next));
            let mut up = from;
            while up != NONE && !self.is_inside(to, up) {
                self.set_state_of(up, state::HOVER, false);
                up = self.nodes[up as usize].parent;
            }
            self.set_chain(to, state::HOVER, true);
        }
    }

    /// Content that moves below a mouse at rest changes what the mouse is over, as in browsers. Not while a button is down.
    fn follow_content(&mut self) {
        let now = (self.scroll.paints, self.bar_count());
        let painted = std::mem::replace(&mut self.input.seen, now) != now;
        if !painted && !self.input.ran && self.scroll.moved.is_empty() {
            return;
        }
        for index in 0..self.input.pointers.len() {
            let p = &self.input.pointers[index];
            if p.input.kind == PointerKind::Mouse && p.down == 0 {
                let hit = self.look_below(index);
                self.move_over(index, self.public(hit));
            }
        }
    }

    /// The element below a pointer.
    fn look_below(&mut self, index: usize) -> NodeId {
        let PointerInput { at, kind, .. } = self.input.pointers[index].input;
        // Fingers go through to the content.
        let (hit, bar) = self.look_at(at, kind == PointerKind::Mouse);
        self.input.pointers[index].bar = bar;
        self.input.pointers[index].on_text = hit != NONE && self.nodes[hit as usize].kind == Kind::Text && self.nodes[hit as usize].style.text.is_selectable();
        self.element_of(hit)
    }

    /// The `Control.CursorShape` for what is below the mouse. An arrow when there is no mouse.
    pub fn cursor(&self) -> u8 {
        let Some(p) = self.input.pointers.iter().find(|p| p.input.kind == PointerKind::Mouse) else { return 0 };
        let node = self.node_of(p.over);
        if node == NONE || p.gesture == Gesture::Bar || p.rests_on().is_some() {
            return 0;
        }
        let (name, shape) = CURSORS[usize::from(self.nodes[node as usize].style.text.cursor)];
        // A drag that selects text keeps the shape of text everywhere, as in Chrome.
        if name == "auto" && (p.on_text || matches!(p.gesture, Gesture::Select { .. } | Gesture::Text)) { 1 } else { shape }
    }

    fn pointer_index(&mut self, input: &PointerInput) -> usize {
        if let Some(index) = self.input.pointers.iter().position(|p| p.input.id == input.id) {
            self.input.pointers[index].input = *input;
            return index;
        }
        self.input.pointers.push(Pointer {
            input: *input,
            over: 0,
            down: 0,
            captured: 0,
            start: input.at,
            since: self.input.now,
            due: false,
            on_text: false,
            bar: None,
            gesture: Gesture::Open,
            keep_focus: false,
            samples: Vec::new(),
            still: 0,
        });
        self.input.pointers.len() - 1
    }

    fn target_of(&self, index: usize, hit: NodeId) -> u32 {
        let captured = self.input.pointers[index].captured;
        if captured != 0 && self.node_of(captured) != NONE { captured } else { self.public(hit) }
    }

    pub fn pointer_down(&mut self, input: PointerInput) {
        self.update();
        // A finger that comes down again went up while nobody told us.
        if input.kind != PointerKind::Mouse && self.input.pointers.iter().any(|p| p.input.id == input.id && p.down != 0) {
            self.pointer_cancel(input.id);
        }
        self.input.keyboard = false;
        let index = self.pointer_index(&input);
        let hit = self.look_below(index);
        let first = self.input.pointers[index].down == 0;
        let target = self.target_of(index, hit);
        self.move_over(index, target);
        if !first {
            // A second mouse button is only a move with other `buttons`.
            self.send_pointer("pointermove", target, &input, 0, 0, Act::None);
            return;
        }
        let now = self.input.now;
        let mut stopped = false;
        if input.kind == PointerKind::Mouse {
            // The page can have gone below a mouse that held a bar, and its release was not told.
            self.release_bar();
        } else {
            let mut up = hit;
            while up != NONE {
                stopped |= self.stop_motion(up) || self.leading_finger(up).is_some();
                up = self.nodes[up as usize].parent;
            }
            // As in Chrome, also those elsewhere. This one still clicks: only a finger on moving content just stops it.
            self.stop_throws();
        }
        let p = &mut self.input.pointers[index];
        p.down = target;
        p.start = input.at;
        p.since = now;
        p.due = false;
        p.keep_focus = false;
        p.gesture = if stopped { Gesture::Spent } else { Gesture::Open };
        p.samples = vec![(now, input.at)];
        p.still = 0;
        self.set_chain(hit, state::ACTIVE, true);
        self.dismiss_outside(hit);
        let on_bar = self.input.pointers[index].bar.is_some();
        self.send_pointer("pointerdown", target, &input, 0, 0, Act::PointerDown { pointer: input.id, node: target, on_bar });
        if input.kind == PointerKind::Mouse && input.button == 2 {
            self.send_pointer("contextmenu", target, &input, 0, 0, Act::None);
        } else if let Some(bar) = self.input.pointers[index].bar {
            let jumps = if cfg!(target_vendor = "apple") { input.modifiers.alt } else { input.modifiers.shift && input.button == 0 };
            if self.press_bar(bar, input.at, jumps) {
                self.input.pointers[index].gesture = Gesture::Bar;
            }
        }
    }

    pub fn pointer_move(&mut self, input: PointerInput) {
        self.update();
        let index = self.pointer_index(&input);
        let now = self.input.now;
        let p = &mut self.input.pointers[index];
        p.remember(now);
        p.still = 0;
        let (start, down, gesture) = (p.start, p.down, p.gesture);
        match gesture {
            Gesture::Scroll { node, axes } => {
                let before = self.input.pointers[index].samples.iter().rev().nth(1).map_or(start, |s| s.1);
                self.drag_scroll(index, node, axes, [before[0] - input.at[0], before[1] - input.at[1]]);
                return;
            }
            Gesture::Select { node } => {
                self.select_to_point(node, input.at);
            }
            Gesture::Text => self.drag_text(input.id, input.at),
            Gesture::Slide { node } => self.slide_to(node, input.at),
            Gesture::Bar => {
                self.drag_bar(input.at);
                return;
            }
            Gesture::Spent | Gesture::Open if input.kind == PointerKind::Touch && down != 0 => {
                let moved = [start[0] - input.at[0], start[1] - input.at[1]];
                if moved[0].hypot(moved[1]) < SLOP {
                    return;
                }
                if moved[0].abs() >= moved[1].abs() && self.start_slide(index, self.node_of(down)) {
                    self.slide_to(self.node_of(down), input.at);
                } else if self.start_scroll(index, moved) {
                    // One slow frame can bring the whole swipe as one move.
                    if let Gesture::Scroll { node, axes } = self.input.pointers[index].gesture {
                        let part = 1.0 - SLOP / moved[0].hypot(moved[1]);
                        self.drag_scroll(index, node, axes, moved.map(|v| v * part));
                    }
                    return;
                }
                if !matches!(self.input.pointers[index].gesture, Gesture::Slide { .. }) {
                    self.input.pointers[index].gesture = Gesture::Free;
                    self.set_chain(self.node_of(down), state::ACTIVE, false);
                }
            }
            _ => {}
        }
        let hit = self.look_below(index);
        let mut target = self.target_of(index, hit);
        let holds = input.kind == PointerKind::Touch || matches!(gesture, Gesture::Slide { .. });
        if holds && down != 0 && self.input.pointers[index].captured == 0 {
            // A finger stays with the element that it pressed, and a slider with its pointer.
            target = down;
        }
        self.move_over(index, target);
        self.send_pointer("pointermove", target, &input, 0, 0, Act::None);
    }

    /// Turns a drag into a scroll if `touch-action` and the content allow it.
    fn start_scroll(&mut self, index: usize, moved: [f32; 2]) -> bool {
        let down = self.node_of(self.input.pointers[index].down);
        let main = usize::from(moved[1].abs() >= moved[0].abs());
        if down == NONE {
            return false;
        }
        let mut node = self.find_scroller(down, main, moved[main]);
        if node == NONE {
            // At the edge already: hold the box that could go the other way.
            node = self.find_scroller(down, main, -moved[main]);
        }
        if node == NONE {
            return false;
        }
        let range = self.scroll_range(node);
        let mut axes = [range[0] > 0.0, range[1] > 0.0];
        // A clear direction locks the other axis.
        if moved[main].abs() > 2.0 * moved[1 - main].abs() {
            axes[1 - main] = false;
        }
        let way = usize::from(moved[main] > 0.0);
        let mut up = down;
        while up != NONE {
            let pan = self.nodes[up as usize].style.pan;
            axes = std::array::from_fn(|i| axes[i] && if i == main { pan[i][way] } else { pan[i] != [false; 2] });
            if up == node {
                break;
            }
            up = self.nodes[up as usize].parent;
        }
        if !axes[main] {
            return false;
        }
        let input = self.input.pointers[index].input;
        let target = self.target_of(index, down);
        self.set_chain(down, state::ACTIVE, false);
        self.send_pointer("pointercancel", target, &input, 0, 0, Act::None);
        self.move_over(index, 0);
        let p = &mut self.input.pointers[index];
        p.gesture = Gesture::Scroll { node, axes };
        p.captured = 0;
        // As in Chrome, the scroll takes the other fingers on this box too, so none of them taps at the end.
        for other in 0..self.input.pointers.len() {
            let Pointer { input, down, gesture, .. } = self.input.pointers[other];
            let waits = matches!(gesture, Gesture::Open | Gesture::Spent) && input.kind == PointerKind::Touch && down != 0;
            if !waits || !self.is_inside(self.node_of(down), node) {
                continue;
            }
            self.set_chain(self.node_of(down), state::ACTIVE, false);
            self.send_pointer("pointercancel", down, &input, 0, 0, Act::None);
            self.move_over(other, 0);
            let p = &mut self.input.pointers[other];
            p.gesture = Gesture::Scroll { node, axes };
            p.captured = 0;
        }
        true
    }

    /// A finger that stopped the content, or that the system took away, leaves no box between two places.
    fn snap_around(&mut self, node: NodeId) {
        let mut up = node;
        while up != NONE {
            self.rest_at_place(up, [0.0; 2], self.input.now, false);
            up = self.nodes[up as usize].parent;
        }
    }

    /// Of several fingers that scroll a box, only the first one moves it. Else two fingers would go twice as far.
    fn leading_finger(&self, scroller: NodeId) -> Option<i32> {
        self.input.pointers.iter().filter(|p| matches!(p.gesture, Gesture::Scroll { node, .. } if node == scroller)).map(|p| p.input.id).min()
    }

    fn drag_scroll(&mut self, index: usize, node: NodeId, axes: [bool; 2], delta: [f32; 2]) {
        if self.nodes[node as usize].layout.is_none() {
            self.input.pointers[index].gesture = Gesture::Spent;
            return;
        }
        if self.leading_finger(node) != Some(self.input.pointers[index].input.id) {
            return;
        }
        let delta = self.give_back_pull(node, std::array::from_fn(|i| if axes[i] { delta[i] } else { 0.0 }));
        let at = self.scroll_of(node);
        self.scroll_to(node, std::array::from_fn(|i| at[i] + delta[i]));
        let now = self.scroll_of(node);
        self.pull_edge(node, std::array::from_fn(|i| at[i] + delta[i] - now[i]));
    }

    pub fn pointer_up(&mut self, input: PointerInput) {
        self.update();
        let index = self.pointer_index(&input);
        if input.buttons != 0 {
            let hit = self.hit_test(input.at);
            let target = self.target_of(index, hit);
            self.send_pointer("pointermove", target, &input, 0, 0, Act::None);
            return;
        }
        let now = self.input.now;
        let p = &mut self.input.pointers[index];
        p.remember(now);
        let (down, gesture, keep_focus) = (p.down, p.gesture, p.keep_focus);
        p.down = 0;
        let touch = input.kind != PointerKind::Mouse;
        if let Gesture::Scroll { node, axes } = gesture {
            let p = &self.input.pointers[index];
            // A finger that rests before it goes up does not throw the content. In slow frames the release comes late, so
            // only a whole frame without a move is a rest.
            let previous = p.samples.iter().rev().nth(1).map_or(now, |s| s.0);
            let rested = now - previous >= 50.0 && p.still > 1;
            let last = !self.input.pointers.iter().any(|p| p.input.id != input.id && matches!(p.gesture, Gesture::Scroll { node: other, .. } if other == node));
            if last && !rested && self.nodes[node as usize].layout.is_some() {
                let (velocity, with_drag) = (p.velocity(), p.still == 0);
                let velocity = self.let_go_of_edge(node, std::array::from_fn(|i| if axes[i] { velocity[i] } else { 0.0 }));
                if !self.rest_at_place(node, velocity, now, with_drag) {
                    self.fling(node, velocity, now, with_drag);
                }
            } else if last {
                self.let_go_of_edge(node, [0.0; 2]);
                self.rest_at_place(node, [0.0; 2], now, false);
            }
            self.input.pointers.remove(index);
            return;
        }
        if gesture == Gesture::Text {
            self.release_text(true);
        }
        let on_bar = gesture == Gesture::Bar;
        if on_bar {
            self.release_bar();
        }
        let hit = self.look_below(index);
        let target = if (touch || on_bar) && down != 0 { down } else { self.target_of(index, hit) };
        if !touch {
            self.move_over(index, target);
        }
        self.input.pointers[index].captured = 0;
        let pressed = self.node_of(down);
        if gesture == Gesture::Spent {
            self.snap_around(pressed);
        }
        self.set_chain(pressed, state::ACTIVE, false);
        self.input.tap_prevented = false;
        self.send_pointer("pointerup", target, &input, 0, 0, if touch { Act::TapEnd } else { Act::None });
        if touch {
            self.move_over(index, 0);
        } else if on_bar {
            self.move_over(index, self.public(hit));
        }
        if matches!(gesture, Gesture::Open) && touch && input.button == 0 {
            self.slide_to(pressed, input.at);
        }
        if pressed != NONE && self.parts_of(pressed) == Some(Parts::Range) {
            self.send_change(pressed);
        }
        // The click goes to the element that holds both the press and the release. A tap is one point, so it goes to what is
        // there now, as in Chrome: the page can change under the finger.
        let tap = touch && down != 0 && gesture == Gesture::Open;
        let mut common = if tap { hit } else { pressed };
        while common != NONE && !self.is_inside(hit, common) {
            common = self.nodes[common as usize].parent;
        }
        let clicks = matches!(gesture, Gesture::Open | Gesture::Select { .. } | Gesture::Text | Gesture::Slide { .. }) && input.button == 0 && common != NONE;
        if clicks {
            let id = self.public(common);
            if touch && !keep_focus {
                self.push_event(INTERNAL, id, "", Act::TapFocus { node: id, at: input.at });
            }
            if !self.is_disabled(common) {
                let (time, place, count) = self.input.clicked;
                let near = (place[0] - input.at[0]).hypot(place[1] - input.at[1]) < 2.0 * SLOP;
                let count = if near && now - time < DOUBLE_CLICK_MS { count + 1 } else { 1 };
                self.input.clicked = (now, input.at, count);
                self.send_pointer("click", id, &input, 0, count, self.click_act(common));
            }
        }
        if touch {
            self.input.pointers.remove(index);
        } else {
            self.input.pointers[index].gesture = Gesture::Open;
        }
    }

    /// The system took the pointer away, or it left the surface.
    pub fn pointer_cancel(&mut self, id: i32) {
        let Some(index) = self.input.pointers.iter().position(|p| p.input.id == id) else { return };
        let (down, input, gesture) = {
            let p = &self.input.pointers[index];
            (p.down, p.input, p.gesture)
        };
        match gesture {
            Gesture::Text => self.release_text(false),
            Gesture::Bar => self.release_bar(),
            _ => {}
        }
        match gesture {
            Gesture::Scroll { node, .. } => {
                self.let_go_of_edge(node, [0.0; 2]);
                self.snap_around(node);
            }
            Gesture::Spent => self.snap_around(self.node_of(down)),
            _ => {}
        }
        if !matches!(gesture, Gesture::Scroll { .. }) && down != 0 {
            self.set_chain(self.node_of(down), state::ACTIVE, false);
            self.send_pointer("pointercancel", down, &input, 0, 0, Act::None);
        }
        self.move_over(index, 0);
        self.input.pointers.remove(index);
    }

    /// The surface hides or leaves the tree, so the end of what is pressed will not come here.
    pub fn cancel_pointers(&mut self) {
        while let Some(pointer) = self.input.pointers.last() {
            self.pointer_cancel(pointer.input.id);
        }
    }

    /// Nodes went away: no gesture may hold their numbers.
    pub fn forget_gestures(&mut self) {
        let nodes = &self.nodes;
        for pointer in &mut self.input.pointers {
            pointer.bar.take_if(|bar| is_gone(nodes, bar.0));
            match pointer.gesture {
                Gesture::Scroll { node, .. } | Gesture::Select { node } | Gesture::Slide { node } if is_gone(nodes, node) => {
                    pointer.gesture = Gesture::Spent;
                }
                Gesture::Bar if self.scroll.grip.is_none() => pointer.gesture = Gesture::Spent,
                _ => {}
            }
        }
    }

    /// A subtree leaves under a pointer: its parent takes its place, so the elements above it lose `:hover` and `:active`
    /// when the pointer goes.
    fn forget_pointers(&mut self, node: NodeId) {
        let parent = self.public(self.nodes[node as usize].parent);
        for index in 0..self.input.pointers.len() {
            let p = &self.input.pointers[index];
            for (id, is_press) in [(p.over, false), (p.down, true)] {
                let mut up = self.node_of(id);
                if up == NONE || !self.is_inside(up, node) {
                    continue;
                }
                let p = &mut self.input.pointers[index];
                *(if is_press { &mut p.down } else { &mut p.over }) = parent;
                loop {
                    self.set_state_of(up, state::HOVER | state::ACTIVE, false);
                    if up == node {
                        break;
                    }
                    up = self.nodes[up as usize].parent;
                }
            }
        }
    }

    pub fn capture(&mut self, id: u32, pointer: i32, on: bool) {
        if let Some(p) = self.input.pointers.iter_mut().find(|p| p.input.id == pointer) {
            if on && p.down != 0 {
                p.captured = id;
            } else if !on && p.captured == id {
                p.captured = 0;
            }
        }
    }

    fn press_slider(&mut self, pointer: i32, id: u32, at: [f32; 2], button: i32) {
        let node = self.node_of(id);
        let Some(index) = self.input.pointers.iter().position(|p| p.input.id == pointer && p.down != 0) else { return };
        if button == 0 && self.start_slide(index, node) {
            self.slide_to(node, at);
        }
    }

    fn pick_color(&mut self, id: u32) {
        let node = self.node_of(id);
        if node != NONE && !self.is_disabled(node) {
            let value = self.clean_value(node).unwrap_or_default();
            self.host.pick_color(id, &value);
        }
    }

    pub fn select_with_pointer(&mut self, node: NodeId) {
        if let Some(p) = self.input.pointers.iter_mut().find(|p| p.input.kind == PointerKind::Mouse && p.down != 0) {
            p.gesture = Gesture::Select { node };
        }
    }

    /// Clicks in a row at this place, counting a press that is not released yet.
    pub fn click_count(&self, at: [f32; 2]) -> u32 {
        let (time, place, count) = self.input.clicked;
        let near = (place[0] - at[0]).hypot(place[1] - at[1]) < 2.0 * SLOP;
        if near && self.input.now - time < DOUBLE_CLICK_MS { count + 1 } else { 1 }
    }

    // -------------------------------------------------------------- wheel

    /// `notch` is a wheel that turns in steps. A touch pad gives the way of the fingers, and the content follows it at once.
    pub fn wheel(&mut self, at: [f32; 2], delta: [f32; 2], notch: bool, modifiers: Modifiers) {
        self.update();
        // Shift turns the wheel sideways. macOS has done so already.
        let delta = if notch && modifiers.shift && delta[0] == 0.0 { [delta[1], 0.0] } else { delta };
        let target = self.public(self.hit_test(at));
        let fields = format!("\"x\":{},\"y\":{},\"deltaX\":{},\"deltaY\":{},{}", at[0], at[1], delta[0], delta[1], modifiers.json());
        self.push_event("wheel", target, &fields, Act::Wheel { node: target, delta, notch });
    }

    fn wheel_scroll(&mut self, node: NodeId, delta: [f32; 2], notch: bool) {
        for axis in 0..2 {
            if delta[axis] == 0.0 || node == NONE {
                continue;
            }
            let moving = if notch { self.wheeled(node, axis) } else { NONE };
            let scroller = if moving == NONE { self.find_scroller(node, axis, delta[axis]) } else { moving };
            if scroller == NONE {
                continue;
            }
            let mut by = [0.0; 2];
            by[axis] = delta[axis];
            if notch {
                self.wheel_by(scroller, by, self.input.now);
            } else {
                self.stop_motion(scroller);
                let at = self.scroll_of(scroller);
                self.scroll_to(scroller, [at[0] + by[0], at[1] + by[1]]);
            }
        }
    }

    // --------------------------------------------------------------- keys

    /// Where key events go: the focused element, else `body`, else the root.
    fn key_target(&self) -> u32 {
        if self.input.focused != NONE {
            return self.public(self.input.focused);
        }
        if self.root == NONE {
            return 0;
        }
        let children = &self.nodes[self.root as usize].children;
        let body = children.iter().rev().find(|n| self.nodes[**n as usize].kind == Kind::Element);
        self.public(body.copied().unwrap_or(self.root))
    }

    pub fn key(&mut self, key: keys::Key, down: bool) {
        if key.key == "Backspace" {
            // They come together. A press of the user comes later.
            let (left, since) = self.input.spare_keys;
            if down && left > 0 && self.input.now - since <= UNIT_KEYS_TIME {
                self.input.spare_keys.0 -= 1;
                self.input.skipped_keys += 1;
                return;
            }
            if !down && self.input.skipped_keys > 0 {
                self.input.skipped_keys -= 1;
                return;
            }
        }
        if down {
            self.input.spare_keys.0 = 0;
        }
        self.update();
        if down && self.edited_host().is_some() {
            let types = key.text.is_some() || key.key == "Enter";
            if self.input.android_keyboard && key.key == "Backspace" && !self.has_selection() {
                self.input.spare_keys = (self.units_before_caret().saturating_sub(1), self.input.now);
            }
            if types || matches!(&*key.key, "Backspace" | "Delete") {
                self.note_typing(types);
            } else {
                self.note_move();
            }
        }
        let target = self.key_target();
        let fields = format!("\"key\":{},\"code\":\"{}\",\"repeat\":{},{}", quoted(&key.key), key.code, key.repeat, key.modifiers.json());
        if down {
            self.input.keyboard |= !key.is_modifier();
            self.push_event("keydown", target, &fields, Act::Key { node: target, key });
        } else {
            self.push_event("keyup", target, &fields, Act::KeyUp { node: target, key });
        }
    }

    fn key_default(&mut self, node: NodeId, key: &keys::Key) {
        if node == NONE {
            return;
        }
        if key.key == "Tab" && !key.modifiers.ctrl && !key.modifiers.alt && !key.modifiers.meta {
            self.focus_next(key.modifiers.shift);
            return;
        }
        if self.edit_key(node, key) || self.text_key(node, key) {
            return;
        }
        let plain = !key.modifiers.ctrl && !key.modifiers.alt && !key.modifiers.meta;
        if plain && self.slider_key(node, &key.key) {
            return;
        }
        if self.is_edit_host(node) && !matches!(&*key.key, "Escape" | "PageUp" | "PageDown") {
            return;
        }
        if key.key == "Escape" {
            self.dismiss("escape");
            return;
        }
        let tag = self.tag(node).to_string();
        let kind = self.attribute(node, "type").unwrap_or_default().to_ascii_lowercase();
        let presses = matches!(&*tag, "button" | "summary") || (tag == "input" && !self.is_text_control(node));
        let toggles = tag == "input" && matches!(&*kind, "checkbox" | "radio");
        let links = self.is_link(node);
        match &*key.key {
            "Enter" if (presses && !toggles) || links => {
                if !key.repeat {
                    self.keyboard_click(node);
                }
                return;
            }
            " " if presses => {
                self.input.pressed_by_space = self.public(node);
                return;
            }
            _ => {}
        }
        if key.modifiers.ctrl || key.modifiers.alt || key.modifiers.meta {
            return;
        }
        self.key_scroll(node, key);
    }

    fn key_scroll(&mut self, node: NodeId, key: &keys::Key) {
        let far = f32::MAX;
        let (axis, step, pages) = match &*key.key {
            "ArrowUp" => (1, -LINE, 0.0),
            "ArrowDown" => (1, LINE, 0.0),
            "ArrowLeft" => (0, -LINE, 0.0),
            "ArrowRight" => (0, LINE, 0.0),
            "PageUp" => (1, 0.0, -1.0),
            "PageDown" => (1, 0.0, 1.0),
            " " => (1, 0.0, if key.modifiers.shift { -1.0 } else { 1.0 }),
            "Home" => (1, -far, 0.0),
            "End" => (1, far, 0.0),
            _ => return,
        };
        let scroller = self.find_scroller(node, axis, step + pages);
        if scroller != NONE {
            let mut to = self.scroll_goal(scroller);
            to[axis] += step + pages * self.page_step(scroller, axis);
            self.scroll_toward(scroller, to, true, self.input.now);
        }
    }

    /// A click that no pointer made.
    pub fn keyboard_click(&mut self, node: NodeId) {
        self.input.pressed_by_space = 0;
        if node == NONE || self.is_disabled(node) {
            return;
        }
        self.update();
        let at = self.rect(node).map_or([0.0; 2], |r| [r[0] + r[2] / 2.0, r[1] + r[3] / 2.0]);
        let fields = format!(
            "\"related\":0,\"pointerId\":-1,\"pointerType\":\"\",\"x\":{},\"y\":{},\"button\":0,\"buttons\":0,\"detail\":0,{}",
            at[0], at[1], Modifiers::default().json()
        );
        self.push_event("click", self.public(node), &fields, self.click_act(node));
    }

    // -------------------------------------------------------------- focus

    pub fn tag(&self, node: NodeId) -> std::rc::Rc<str> {
        self.nodes[node as usize].element.as_ref().map_or_else(|| "".into(), |e| self.atoms.name(e.tag).clone())
    }

    pub fn attribute(&self, node: NodeId, name: &str) -> Option<String> {
        let atom = self.atoms.get(name)?;
        let element = self.nodes[node as usize].element.as_ref()?;
        element.attrs.iter().find(|(n, _)| *n == atom).map(|(_, v)| v.to_string())
    }

    pub fn has_state(&self, node: NodeId, bits: u32) -> bool {
        self.nodes[node as usize].element.as_ref().is_some_and(|e| e.state & bits != 0)
    }

    /// The nearest form control around the node is disabled, by itself or by its fieldset.
    pub fn is_disabled(&self, node: NodeId) -> bool {
        let mut up = node;
        let mut control = false;
        while up != NONE {
            let tag = self.tag(up);
            if matches!(&*tag, "button" | "input" | "select" | "textarea" | "option") {
                control = true;
                if self.has_state(up, state::DISABLED) {
                    return true;
                }
            }
            if control && &*tag == "fieldset" && self.has_state(up, state::DISABLED) {
                return true;
            }
            up = self.nodes[up as usize].parent;
        }
        false
    }

    fn is_rendered(&self, node: NodeId) -> bool {
        let mut up = node;
        while up != NONE {
            if self.nodes[up as usize].style.outer == Outer::None {
                return false;
            }
            if up == self.root {
                return self.nodes[node as usize].style.text.visible;
            }
            up = self.nodes[up as usize].parent;
        }
        false
    }

    pub fn is_link(&self, node: NodeId) -> bool {
        &*self.tag(node) == "a" && self.attribute(node, "href").is_some()
    }

    pub fn is_focusable(&self, node: NodeId) -> bool {
        if self.nodes[node as usize].element.is_none() {
            return false;
        }
        let native = match &*self.tag(node) {
            "button" | "select" | "textarea" | "summary" => true,
            "input" => self.attribute(node, "type").as_deref() != Some("hidden"),
            "a" => self.is_link(node),
            // A press on its empty space, or a dialog without controls. Tab passes it by.
            "dialog" => self.has_state(node, state::OPEN | state::MODAL),
            _ => self.is_edit_host(node),
        };
        let index = self.attribute(node, "tabindex").is_some_and(|v| v.trim().parse::<i32>().is_ok());
        (native || index) && !self.is_disabled(node) && self.is_rendered(node) && !self.is_inert(node)
    }

    fn is_tab_stop(&self, node: NodeId) -> bool {
        let index = self.attribute(node, "tabindex").and_then(|v| v.trim().parse::<i32>().ok());
        self.is_focusable(node) && index.unwrap_or(if &*self.tag(node) == "dialog" { -1 } else { 0 }) >= 0
    }

    fn collect(&self, node: NodeId, test: &dyn Fn(NodeId) -> bool, out: &mut Vec<NodeId>) {
        if self.nodes[node as usize].style.outer == Outer::None {
            return;
        }
        if test(node) {
            out.push(node);
        }
        for &child in &self.nodes[node as usize].children {
            self.collect(child, test, out);
        }
    }

    fn focus_next(&mut self, back: bool) {
        self.update();
        if self.root == NONE {
            return;
        }
        let mut stops = Vec::new();
        self.collect(self.root, &|n| self.is_tab_stop(n), &mut stops);
        if stops.is_empty() {
            return;
        }
        let at = stops.iter().position(|n| *n == self.input.focused);
        let next = match (at, back) {
            (Some(i), false) => (i + 1) % stops.len(),
            (Some(i), true) => (i + stops.len() - 1) % stops.len(),
            (None, false) => 0,
            (None, true) => stops.len() - 1,
        };
        self.input.keyboard = true;
        self.focus(stops[next], true, false);
        self.select_all(stops[next]);
    }

    /// The nearest element around a press that takes the focus, and whether it had it.
    fn focus_around(&mut self, id: u32) -> Option<(NodeId, bool)> {
        self.update();
        let mut node = self.node_of(id);
        while node != NONE && !self.is_focusable(node) {
            node = self.nodes[node as usize].parent;
        }
        if node == NONE {
            self.blur();
            return None;
        }
        let had_focus = node == self.input.focused;
        if !had_focus {
            self.focus(node, false, true);
        }
        Some((node, had_focus))
    }

    /// `button` is that of a mouse, or -1 for a finger.
    fn focus_from_press(&mut self, id: u32, at: [f32; 2], count: u32, button: i32) {
        let Some((node, had_focus)) = self.focus_around(id) else { return };
        // The menu of the right button is for the selection below it.
        let keeps = button == 2 && had_focus && self.is_selected(node, at);
        if self.is_text_control(node) && !keeps {
            self.place_caret_at(node, at, count, button == 0);
        } else if button == -1 && self.is_edit_host(node) {
            self.place_page_caret(at, count);
        }
    }

    /// Moves the focus. `visible` asks for a focus ring.
    pub fn focus(&mut self, node: NodeId, visible: bool, keep_scroll: bool) -> bool {
        self.update();
        if node == NONE || !self.is_focusable(node) {
            return false;
        }
        if node == self.input.focused {
            return true;
        }
        let old = self.leave_focus(node);
        self.input.focused = node;
        let ring = if visible || self.is_text_control(node) || self.is_edit_host(node) { state::FOCUS_VISIBLE } else { 0 };
        self.set_state_of(node, state::FOCUS | ring, true);
        self.set_chain(node, state::FOCUS_WITHIN, true);
        let id = self.public(node);
        self.push_event("focusin", id, &format!("\"related\":{old}"), Act::None);
        if self.is_text_control(node) {
            // It has a selection of its own.
            self.clear_selection();
        }
        self.start_editing(node);
        self.start_page_editing(node);
        if !keep_scroll {
            self.scroll_into_view(node, [Align::CenterIfHidden; 2], false);
        }
        true
    }

    /// Script asked for the focus: the ring depends on what the user used last.
    pub fn focus_by_script(&mut self, node: NodeId, visible: Option<bool>, keep_scroll: bool) -> bool {
        let visible = visible.unwrap_or(self.input.keyboard);
        self.focus(node, visible, keep_scroll)
    }

    fn clear_focus_states(&mut self, node: NodeId) {
        self.set_state_of(node, state::FOCUS | state::FOCUS_VISIBLE, false);
        self.set_chain(node, state::FOCUS_WITHIN, false);
    }

    fn leave_focus(&mut self, next: NodeId) -> u32 {
        let old = self.input.focused;
        if old == NONE {
            return 0;
        }
        self.stop_editing(old);
        self.stop_page_editing(old);
        self.input.focused = NONE;
        self.clear_focus_states(old);
        let (id, related) = (self.public(old), self.public(next));
        self.push_event("focusout", id, &format!("\"related\":{related}"), Act::None);
        id
    }

    pub fn blur(&mut self) {
        self.leave_focus(NONE);
    }

    /// A subtree leaves the document: the focus and the top layer forget it without events.
    pub fn forget_subtree(&mut self, node: NodeId) {
        self.forget_pointers(node);
        let focused = self.input.focused;
        if focused != NONE && self.is_inside(focused, node) {
            self.end_text_input(focused);
            self.end_page_editing(focused);
            self.input.focused = NONE;
            self.clear_focus_states(focused);
        }
        for index in (0..self.input.top.len()).rev() {
            let entry = self.input.top[index].node;
            if self.is_inside(entry, node) {
                self.leave_top_layer(index);
            }
        }
    }

    // ---------------------------------------------------------- top layer

    pub fn show_top_layer(&mut self, id: u32, kind: TopKind) {
        let node = self.node_of(id);
        if node == NONE || self.nodes[node as usize].element.is_none() || self.input.top.iter().any(|t| t.node == node) {
            return;
        }
        // The root holds the top layer, so it cannot be in it. What is outside the document has no place to show.
        if node == self.root || !self.is_inside(node, self.root) {
            return;
        }
        let before = self.public(self.input.focused);
        self.input.top.push(TopEntry { node, kind, before });
        self.nodes[node as usize].flags |= flag::TOP;
        let bit = if kind == TopKind::Modal { state::MODAL } else { state::POPOVER_OPEN };
        self.set_state_of(node, bit, true);
        self.top_layer_changed(node);
        if kind != TopKind::Modal {
            return;
        }
        self.update();
        let mut inside = Vec::new();
        self.collect(node, &|n| self.is_focusable(n), &mut inside);
        let wanted = inside.iter().copied().find(|n| self.attribute(*n, "autofocus").is_some());
        // Without controls the dialog itself takes the focus, so that Escape and Tab start from here.
        let wanted = wanted.or(inside.iter().copied().find(|n| *n != node)).or(inside.first().copied());
        match wanted {
            Some(first) => {
                self.focus_by_script(first, None, false);
            }
            None => self.blur(),
        }
    }

    pub fn hide_top_layer(&mut self, id: u32) {
        let node = self.node_of(id);
        let Some(index) = self.input.top.iter().position(|t| t.node == node) else { return };
        let before = self.input.top[index].before;
        let had_focus = self.input.focused == NONE || self.is_inside(self.input.focused, node);
        self.leave_top_layer(index);
        let before = self.node_of(before);
        if had_focus && before != NONE {
            self.focus_by_script(before, None, true);
        }
    }

    fn leave_top_layer(&mut self, index: usize) {
        let entry = self.input.top.remove(index);
        self.nodes[entry.node as usize].flags &= !flag::TOP;
        self.set_state_of(entry.node, state::MODAL | state::POPOVER_OPEN, false);
        self.top_layer_changed(entry.node);
    }

    fn top_layer_changed(&mut self, node: NodeId) {
        self.mark(node, flag::STYLE);
        let parent = self.nodes[node as usize].parent;
        if parent != NONE {
            self.dirty_boxes(parent);
        }
        if self.root != NONE {
            self.dirty_boxes(self.root);
        }
    }

    /// Asks the caller to close the topmost entry. Returns whether there is one.
    pub fn dismiss(&mut self, reason: &str) -> bool {
        let Some(entry) = self.input.top.iter().rev().find(|t| t.kind != TopKind::Manual) else { return false };
        let id = self.public(entry.node);
        self.push_event("dismiss", id, &format!("\"reason\":\"{reason}\""), Act::None);
        true
    }

    fn dismiss_outside(&mut self, hit: NodeId) {
        let Some(entry) = self.input.top.last() else { return };
        if entry.kind == TopKind::Auto && !self.is_inside(hit, entry.node) {
            self.dismiss("outside");
        }
    }

    // -------------------------------------------------------------- frame

    /// Start of a frame: motions, long presses and the scroll events of the last frame.
    pub fn frame(&mut self, now: f64) {
        self.input.now = now;
        self.forget_glide();
        self.update();
        let shown = self.scroll.pace.next(now);
        self.turn_pages();
        self.advance_scrolls(shown);
        self.follow_content();
        self.advance_motions(now);
        self.advance_pictures(now);
        self.blink();
        for index in 0..self.input.pointers.len() {
            let p = &mut self.input.pointers[index];
            p.still = p.still.saturating_add(1);
            if p.input.kind == PointerKind::Touch && p.down != 0 && p.gesture == Gesture::Open && now - p.since >= LONG_PRESS_MS {
                // After a slow frame the release can wait outside, so it gets one more frame to arrive.
                if !std::mem::replace(&mut p.due, true) {
                    continue;
                }
                p.gesture = Gesture::Spent;
                let (target, input) = (p.down, p.input);
                self.set_chain(self.node_of(target), state::ACTIVE, false);
                self.send_pointer("contextmenu", target, &input, 0, 0, Act::None);
            }
        }
        self.follow_text(now);
        for node in std::mem::take(&mut self.scroll.moved) {
            let id = self.public(node);
            self.push_event("scroll", id, "", Act::None);
            if !self.scroll.ending.contains(&node) {
                self.scroll.ending.push(node);
            }
        }
        // As in Chrome, a finger or a bar holds only the box that it scrolls, and a box that left the page never ends.
        for node in std::mem::take(&mut self.scroll.ending) {
            let held = |p: &Pointer| matches!(p.gesture, Gesture::Scroll { node: held, .. } if held == node);
            if self.nodes[node as usize].layout.is_none() {
                continue;
            }
            if self.input.pointers.iter().any(held) || self.holds_bar(node) || self.scroll.motions.iter().any(|m| m.node == node) {
                self.scroll.ending.push(node);
            } else {
                let id = self.public(node);
                self.push_event("scrollend", id, "", Act::None);
            }
        }
        let focused = self.input.focused;
        if focused != NONE && !self.is_focusable(focused) {
            self.blur();
        }
        self.look();
    }

    /// After the layout of a frame: `resize` for the elements that somebody watches.
    pub fn observe(&mut self) {
        self.update();
        for index in 0..self.input.observed.len() {
            let (id, old) = self.input.observed[index];
            let node = self.node_of(id);
            if node == NONE {
                continue;
            }
            let next = self.nodes[node as usize].layout.as_deref().map_or([0.0; 6], |l| {
                let c = self.content_box(node);
                let [top, _, _, left] = crate::paint::borders(&self.nodes[node as usize].style);
                [l.layout.size.width, l.layout.size.height, c[0] - left, c[1] - top, c[2], c[3]]
            });
            if next != old {
                self.input.observed[index].1 = next;
                let fields = format!(
                    "\"borderBox\":[{},{}],\"contentBox\":{{\"x\":{},\"y\":{},\"width\":{},\"height\":{}}}",
                    next[0], next[1], next[2], next[3], next[4], next[5]
                );
                self.push_event("resize", id, &fields, Act::None);
            }
        }
        self.input.observed.retain(|(id, _)| self.ids.get(*id as usize).is_some_and(|n| *n != NONE));
    }

    // --------------------------------------------------- scroll into view

    pub fn scroll_into_view(&mut self, node: NodeId, align: [Align; 2], smooth: bool) {
        self.update();
        let Some(rect) = self.rect(node) else { return };
        let scroller = if self.nodes[node as usize].layout.is_some() { self.scroller_of(node) } else { self.nodes[node as usize].box_parent };
        self.scroll_rect_into_view(rect, scroller, align, smooth);
    }

    /// `scroller` is the box from which the search for one that scrolls starts.
    pub fn scroll_rect_into_view(&mut self, mut rect: [f32; 4], mut scroller: NodeId, align: [Align; 2], smooth: bool) {
        while scroller != NONE && !self.is_scroller(scroller) {
            scroller = self.scroller_of(scroller);
        }
        while scroller != NONE {
            let port = self.port(scroller);
            let frame = self.to_viewport(scroller);
            let [top, _, _, left] = if scroller == self.root { [0.0; 4] } else { crate::paint::borders(&self.nodes[scroller as usize].style) };
            let origin = [frame[4] + left, frame[5] + top];
            let at = self.scroll_goal(scroller);
            let shown = self.scroll_of(scroller);
            let to: [f32; 2] = std::array::from_fn(|i| {
                let start = rect[i] - origin[i] + shown[i];
                let end = start + rect[i + 2];
                let (first, last) = (at[i], at[i] + port[i]);
                match align[i] {
                    Align::Start => start,
                    Align::End => end - port[i],
                    Align::Center => (start + end - port[i]) / 2.0,
                    // All of it shows already, or it fills the whole port.
                    _ if start >= first && end <= last || start <= first && end >= last => first,
                    Align::CenterIfHidden if end <= first || start >= last => (start + end - port[i]) / 2.0,
                    _ if (start < first) == (rect[i + 2] <= port[i]) => start,
                    _ => end - port[i],
                }
            });
            self.scroll_toward(scroller, to, smooth, self.input.now);
            let goal = self.scroll_goal(scroller);
            rect[0] += shown[0] - goal[0];
            rect[1] += shown[1] - goal[1];
            if scroller == self.root {
                return;
            }
            scroller = self.scroller_of(scroller);
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Align {
    Start,
    Center,
    End,
    Nearest,
    /// In the middle when nothing of it shows, else the nearest place: what browsers do for the focus.
    CenterIfHidden,
}
