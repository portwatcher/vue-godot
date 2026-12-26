//! Scroll bars for a mouse, as Chrome shows them on a Mac by default. They lie over the content and take no room, come when it
//! scrolls, and go away by themselves. The numbers and colours are measured in Chrome.
//!
//! A bar exists only while it shows, so a page at rest and a device without a mouse have nothing to do here.

use crate::dom::{NodeId, NONE};
use crate::engine::{is_gone, Engine};
use crate::host::{mask, BoxPaint, ItemState};
use crate::input::Gesture;
use crate::paint::{borders, unmapped};
use crate::style::{Outer, BAR_WIDTHS};
use crate::value::{color, Rgba};
use taffy::style::{Dimension, Direction};

/// `::-webkit-scrollbar` in the table. Keep in step with `compiler/selectors.ts`.
const SCROLLBAR: u8 = 13;

/// How long a bar stays after the last scroll, goes away, and grows below the mouse, in milliseconds.
const STAY_MS: f64 = 500.0;
const FADE_MS: f64 = 250.0;
const GROW_MS: f64 = 240.0;
/// A press on the track that goes on: before the second page, and between the others.
const WAIT_MS: f64 = 250.0;
const REPEAT_MS: f64 = 50.0;
/// The gap at both ends of a thumb, and its smallest length together with the gaps.
const GAP: f32 = 2.0;
const SHORTEST: f32 = 26.0;

/// Which bar: the box that scrolls, and 0 for the horizontal one or 1 for the vertical one.
pub type BarId = (NodeId, usize);

/// A bar that shows, or would show if its box had one.
pub struct Bar {
    id: BarId,
    /// 0 when nothing shows.
    item: u32,
    /// The time of the last scroll, or of the last frame in which the mouse was on the bar.
    since: f64,
    /// When the mouse came to it. It stays wide until it is gone.
    grows: Option<f64>,
    /// The paint that it was last in.
    paints: u32,
    state: Option<ItemState>,
    drawn: Vec<BoxPaint>,
}

impl Bar {
    /// Draws everything again with the next paint.
    pub fn forget(&mut self) {
        self.drawn.clear();
    }
}

/// The mouse holds a bar.
pub struct Grip {
    id: BarId,
    /// The mouse on the track and the scroll position when both last belonged together.
    at: f32,
    from: f32,
    /// The track and the way of the content at that time.
    sizes: [f32; 2],
    /// The way of a press on the track, and when it goes on.
    turns: Option<(f32, f64)>,
}

struct Track {
    /// x, y, width and height in the border box.
    strip: [f32; 4],
    length: f32,
    /// The length of the thumb with its gaps.
    thumb: f32,
    /// How far the content goes.
    range: f32,
}

impl Track {
    /// Where the thumb begins at a scroll position. As in Chrome, on whole pixels of the screen.
    fn offset(&self, scroll: f32, pixel_ratio: f32) -> f32 {
        let exact = (self.length - self.thumb) * (scroll / self.range).clamp(0.0, 1.0);
        // The small part is for rounding errors.
        (exact * pixel_ratio + 0.001).floor() / pixel_ratio
    }
}

/// Slow at both ends.
fn smooth(t: f64) -> f32 {
    let t = t.clamp(0.0, 1.0) as f32;
    t * t * (3.0 - 2.0 * t)
}

fn grey(level: f32, a: f32) -> Rgba {
    Rgba { r: level / 255.0, g: level / 255.0, b: level / 255.0, a }
}

impl Engine {
    /// The content scrolled: shows the bars of the axes on which it moved.
    #[inline]
    pub fn wake_bars(&mut self, node: NodeId, before: [f32; 2]) {
        if self.env.hover && !self.scroll.no_bars {
            self.wake_bars_of(node, before);
        }
    }

    fn wake_bars_of(&mut self, node: NodeId, before: [f32; 2]) {
        let at = self.scroll_of(node);
        for axis in (0..2).filter(|i| at[*i] != before[*i]) {
            if !self.user_scrolls(node, axis) {
                continue;
            }
            let since = self.input.now;
            match self.scroll.bars.iter_mut().find(|b| b.id == (node, axis)) {
                Some(bar) => bar.since = since,
                None => self.scroll.bars.push(Bar { id: (node, axis), item: 0, since, grows: None, paints: 0, state: None, drawn: Vec::new() }),
            }
        }
    }

    /// Nodes went away.
    pub fn forget_bars(&mut self) {
        let (nodes, host) = (&self.nodes, &mut self.host);
        self.scroll.grip.take_if(|grip| is_gone(nodes, grip.id.0));
        self.scroll.bars.retain(|bar| {
            let stays = !is_gone(nodes, bar.id.0);
            if !stays && bar.item != 0 {
                host.free_item(bar.item);
            }
            stays
        });
    }

    /// Whether the user wants scroll bars at all.
    pub fn show_bars(&mut self, shows: bool) {
        self.scroll.no_bars = !shows;
    }

    /// How many bars show.
    pub fn bar_count(&self) -> usize {
        self.scroll.bars.iter().filter(|b| b.item != 0).count()
    }

    // -------------------------------------------------------------- places

    /// Nothing for a box without this bar.
    fn track(&self, (node, axis): BarId) -> Option<Track> {
        let slot = &self.nodes[node as usize];
        let size = slot.layout.as_deref().map(|l| [l.layout.size.width, l.layout.size.height])?;
        let look = BAR_WIDTHS[usize::from(slot.style.bar_width)];
        let range = self.scroll_range(node);
        let has = |axis: usize| range[axis] > 0.0 && self.user_scrolls(node, axis);
        if !has(axis) || look == "none" || !slot.style.text.visible {
            return None;
        }
        let [x, y, w, h] = if node == self.root {
            [0.0, 0.0, self.env.width, self.env.height]
        } else {
            let [top, right, bottom, left] = borders(&slot.style);
            let [w, h] = self.snapped_size(self.place_of(node), size);
            [left, top, w - left - right, h - top - bottom]
        };
        let width = self.bar_width(node);
        let left = self.has_left_bar(node);
        let mut strip = match axis {
            0 => [x, y + h - width, w, width],
            _ => [if left { x } else { x + w - width }, y, width, h],
        };
        // The corner belongs to nobody.
        if has(1 - axis) {
            strip[2 + axis] -= width;
            if axis == 0 && left {
                strip[0] += width;
            }
        }
        let length = strip[2 + axis];
        let shows = self.port(node)[axis] / self.content_extent(node)[axis];
        (length >= SHORTEST + GAP).then(|| Track { strip, length, thumb: self.snap(length * shows).max(SHORTEST).min(length), range: range[axis] })
    }

    /// Text from right to left has the bar on the other side, but not the page.
    fn has_left_bar(&self, node: NodeId) -> bool {
        node != self.root && self.nodes[node as usize].style.layout.direction == Direction::Rtl
    }

    fn is_thin(&self, node: NodeId) -> bool {
        BAR_WIDTHS[usize::from(self.nodes[node as usize].style.bar_width)] == "thin"
    }

    /// The part at the edge of a box that belongs to its bar.
    fn bar_width(&self, node: NodeId) -> f32 {
        if self.is_thin(node) { 14.0 } else { 16.0 }
    }

    /// How far along a track a point of the viewport is, and whether it is on the track.
    fn along(&self, (node, axis): BarId, track: &Track, at: [f32; 2]) -> Option<(f32, bool)> {
        let p = unmapped(&self.to_viewport(node), at)?;
        let [x, y, w, h] = track.strip;
        let on = p[0] >= x && p[0] < x + w && p[1] >= y && p[1] < y + h;
        Some((p[axis] - track.strip[axis], on))
    }

    /// The bar at a point where `hit` is. What lies above a box also lies above its bar, but for what is in it.
    pub fn bar_at(&self, hit: NodeId, at: [f32; 2]) -> Option<BarId> {
        if self.scroll.bars.is_empty() {
            return None;
        }
        let (mut found, mut up) = (None, hit);
        while up != NONE {
            for bar in self.scroll.bars.iter().filter(|b| b.item != 0 && b.id.0 == up) {
                let on = self.track(bar.id).and_then(|track| self.along(bar.id, &track, at)).is_some_and(|p| p.1);
                if on {
                    // The bar of a box further out is above.
                    found = Some(bar.id);
                }
            }
            up = self.paint_parent(up);
        }
        found.filter(|(node, _)| *node == self.root || self.nodes[*node as usize].style.text.pointer_events && !self.is_inert(*node))
    }

    // --------------------------------------------------------------- paint

    /// `scrollbar-color`: the thumb and the track.
    pub fn bar_colors(&self, node: NodeId) -> Option<[Rgba; 2]> {
        let text = &self.nodes[node as usize].style.text;
        let units = self.units(text.size, [0.0; 2]);
        let [thumb, track] = text.bar_color.as_deref()?;
        Some([color(thumb, text.color, &units)?, color(track, text.color, &units)?])
    }

    /// Whether the thumb has to be light. The background of the box says so, whatever is behind it.
    fn is_dark(&self, node: NodeId) -> bool {
        let style = &self.nodes[node as usize].style;
        let back = match self.canvas {
            _ if node != self.root => style.background,
            [html, body] => if html.a > 0.0 { html } else { body },
        };
        if back.a > 0.0 {
            let Rgba { r, g, b, .. } = back.clamped();
            return r.max(g).max(b) + r.min(g).min(b) <= 1.0;
        }
        style.text.scheme.is_dark(self.env.dark)
    }

    /// Whether `::-webkit-scrollbar` hides the bar. As in Chrome, the properties of the standard are more important.
    fn hides_bar(&mut self, (node, axis): BarId) -> bool {
        let style = &self.nodes[node as usize].style;
        if style.text.bar_color.is_some() || BAR_WIDTHS[usize::from(style.bar_width)] != "auto" {
            return false;
        }
        // Those of the page can be on `body` too.
        let body = if node == self.root { self.body() } else { NONE };
        [node, body].into_iter().filter(|n| *n != NONE).any(|node| {
            let own = self.nodes[node as usize].style.clone();
            let Some(bar) = self.compute(node, &own, SCROLLBAR) else { return false };
            let size = bar.layout.size;
            bar.outer == Outer::None || [size.height, size.width][axis] == Dimension::length(0.0)
        })
    }

    /// The item whose box the bar goes into, its place among other bars there, the place of the scroller, and what cuts it off.
    fn bar_holder(&self, node: NodeId) -> (u32, i32, [f32; 2], [f32; 4]) {
        const ALL: [f32; 4] = [f32::NEG_INFINITY, f32::NEG_INFINITY, f32::INFINITY, f32::INFINITY];
        // Boxes with a `z-index` can be in items behind the one of the scroller. The bar goes over the last of them, as in Chrome.
        if self.lets_through(node) {
            let last = self.scroll.sleeved.iter().filter(|n| self.depth_of(**n).is_some_and(|z| z > 0) && self.leaves_box(**n, node));
            let sleeve = |n: NodeId| self.nodes[n as usize].layout.as_deref()?.sleeve.as_deref().map(|s| (s.index(), s.item, n));
            if let Some((_, item, lifted)) = last.filter_map(|n| sleeve(*n)).max() {
                let holder = self.stack_parent(lifted);
                let way = self.way_to(holder, node);
                let (outer, _) = self.sleeve_state(holder, &way, 0, 0, None);
                let own = self.item_state(node, 0, 0, self.place_of(self.paint_parent(node)), self.place_of(holder));
                let [x, y, w, h] = outer.clip_rect;
                // The bar of a box further out is above.
                return (item, i32::MAX - way.len() as i32, [own.matrix[4] - outer.scroll[0], own.matrix[5] - outer.scroll[1]], [x, y, x + w, y + h]);
            }
        }
        (self.item_of(node), 1, [0.0; 2], ALL)
    }

    /// Whether a box with a sleeve sorts outside of `scroller`, which it is in.
    fn leaves_box(&self, lifted: NodeId, scroller: NodeId) -> bool {
        let mut up = self.paint_parent(lifted);
        while up != NONE && up != scroller && self.lets_through(up) {
            up = self.paint_parent(up);
        }
        up == scroller
    }

    /// Shows, moves and fades the bars. The host asks for a paint in every frame.
    #[inline]
    pub fn paint_bars(&mut self) {
        if !self.scroll.bars.is_empty() {
            self.paint_all_bars();
        }
    }

    fn paint_all_bars(&mut self) {
        for mut bar in std::mem::take(&mut self.scroll.bars) {
            let stays = self.paint_bar(&mut bar);
            if stays.is_none_or(|shows| !shows) && bar.item != 0 {
                self.host.free_item(bar.item);
                (bar.item, bar.state) = (0, None);
                bar.drawn.clear();
            }
            if stays.is_some() {
                self.scroll.bars.push(bar);
            }
        }
    }

    /// Whether the bar shows. Nothing when its time is over.
    fn paint_bar(&mut self, bar: &mut Bar) -> Option<bool> {
        let (now, node, axis) = (self.input.now, bar.id.0, bar.id.1);
        let held = self.scroll.grip.as_ref().is_some_and(|g| g.id == bar.id) || self.input.pointers.iter().any(|p| p.rests_on() == Some(bar.id));
        if held {
            bar.since = now;
            bar.grows.get_or_insert(now);
        }
        let faded = (now - bar.since - STAY_MS) / FADE_MS;
        if faded >= 1.0 || !self.env.hover || self.scroll.no_bars {
            return None;
        }
        let Some(track) = self.track(bar.id) else { return Some(false) };
        if self.hides_bar(bar.id) {
            return Some(false);
        }
        let (parent, index, place, clip) = self.bar_holder(node);
        if parent == 0 {
            return Some(false);
        }
        if bar.item == 0 {
            bar.item = self.host.new_item();
        }
        let offset = track.offset(self.scroll_of(node)[axis], self.pixel_ratio);
        let [x, y, w, h] = track.strip;
        // The item moves with the thumb, so a scroll draws nothing.
        let mut at = [place[0] + x, place[1] + y];
        at[axis] += offset;
        let mut own = [0.0, 0.0, w, h];
        own[axis] = -offset;
        let from = [own[0].max(clip[0] - at[0]), own[1].max(clip[1] - at[1])];
        let to = [(own[0] + w).min(clip[2] - at[0]), (own[1] + h).min(clip[3] - at[1])];
        let state = ItemState {
            parent,
            index,
            matrix: [1.0, 0.0, 0.0, 1.0, at[0], at[1]],
            opacity: 1.0 - smooth(faded),
            clip: 1,
            clip_rect: [from[0], from[1], (to[0] - from[0]).max(0.0), (to[1] - from[1]).max(0.0)],
            masked: 0,
            scroll: [0.0; 2],
            above: 1,
        };
        // A paint can have given the number of the parent to another item.
        if std::mem::replace(&mut bar.paints, self.scroll.paints) != self.scroll.paints || bar.state != Some(state) {
            self.host.update_item(bar.item, &state);
            bar.state = Some(state);
        }
        let boxes = self.bar_boxes(bar.id, &track, offset, bar.grows.map_or(0.0, |since| smooth((now - since) / GROW_MS)));
        if bar.drawn != boxes {
            self.host.clear_item(bar.item);
            self.host.mask(bar.item, mask::INSIDE);
            for paint in &boxes {
                self.host.draw_box(bar.item, paint);
            }
            self.host.mask(bar.item, mask::END);
            bar.drawn = boxes;
        }
        Some(true)
    }

    /// What a bar draws, from where its thumb begins. `grown` goes from 0 to 1 when the mouse comes to it.
    fn bar_boxes(&self, (node, axis): BarId, track: &Track, offset: f32, grown: f32) -> Vec<BoxPaint> {
        let (width, thin) = (self.bar_width(node), self.is_thin(node));
        let thick = if thin { 6.0 + 3.0 * grown } else { 7.0 + 4.0 * grown };
        let at_left = axis == 1 && self.has_left_bar(node);
        // A thin one lies between two pixels of many screens.
        let rest = if thin { self.snap(6.5) } else { 7.0 };
        let across = if at_left { 3.0 } else { rest + (3.0 - rest) * grown };
        let piece = |from: f32, length: f32, across: f32, thick: f32, fill: Rgba| {
            let ([x, y], size) = if axis == 1 { ([across, from], [thick, length]) } else { ([from, across], [length, thick]) };
            BoxPaint { x, y, fill: fill.clamped(), ..BoxPaint::plain(size) }
        };
        let own = self.bar_colors(node);
        let light = own.is_none() && self.is_dark(node);
        let mut out = Vec::new();
        if grown > 0.0 {
            let mut side = |across: f32, thick: f32, fill: Rgba| {
                if fill.a > 0.0 {
                    out.push(piece(-offset, track.length, across, thick, Rgba { a: fill.a * grown, ..fill }));
                }
            };
            if let Some([_, fill]) = own {
                side(0.0, width, fill);
            } else {
                // The track, a line on the side of the content, and one at the edge of the box.
                let [fill, inner, outer] = if light { [grey(204.0, 0.15), grey(229.0, 0.2), grey(216.0, 0.157)] } else { [grey(248.0, 0.763), grey(223.0, 0.976), grey(232.0, 0.776)] };
                let (inner_at, outer_at) = if at_left { (width - 1.0, 0.0) } else { (0.0, width - 1.0) };
                side(0.0, width, fill);
                side(inner_at, 1.0, inner);
                side(outer_at, 1.0, outer);
            }
        }
        let thumb = own.map_or_else(|| grey(if light { 255.0 } else { 0.0 }, 0.5), |own| own[0]);
        out.push(BoxPaint { radius: [[thick / 2.0; 2]; 4], ..piece(GAP, track.thumb - 2.0 * GAP, across, thick, thumb) });
        out
    }

    // --------------------------------------------------------------- mouse

    /// The mouse went down on a bar. No listener can prevent that it scrolls, as in browsers.
    pub fn press_bar(&mut self, id: BarId, at: [f32; 2], jumps: bool) -> bool {
        let Some((track, (at, _))) = self.track(id).and_then(|track| self.along(id, &track, at).map(|p| (track, p))) else { return false };
        let (node, axis) = id;
        self.stop_motion(node);
        let begin = track.offset(self.scroll_of(node)[axis], self.pixel_ratio);
        let on_thumb = at >= begin && at < begin + track.thumb;
        if !on_thumb && jumps {
            // The middle of the thumb comes to the mouse, which then holds it.
            self.scroll_axis(id, (at - track.thumb / 2.0) / (track.length - track.thumb).max(0.01) * track.range);
        }
        let turns = (!on_thumb && !jumps).then_some((if at < begin { -1.0 } else { 1.0 }, self.input.now + WAIT_MS));
        self.scroll.grip = Some(Grip { id, at, from: self.scroll_of(node)[axis], sizes: [track.length, track.range], turns });
        if let Some((way, _)) = turns {
            self.turn_page(id, way, at);
        }
        true
    }

    fn scroll_axis(&mut self, (node, axis): BarId, to: f32) {
        let mut next = self.scroll_of(node);
        next[axis] = to;
        self.scroll_to(node, next);
    }

    pub fn drag_bar(&mut self, at: [f32; 2]) {
        let Some(id) = self.scroll.grip.as_ref().filter(|g| g.turns.is_none()).map(|g| g.id) else { return };
        let Some((track, (at, _))) = self.track(id).and_then(|track| self.along(id, &track, at).map(|p| (track, p))) else { return };
        let (here, sizes) = (self.scroll_of(id.0)[id.1], [track.length, track.range]);
        let Some(grip) = self.scroll.grip.as_mut() else { return };
        if grip.sizes != sizes {
            // The content became longer, as a list does that measures its rows. It stays where it is, and the mouse goes on from here.
            (grip.at, grip.from, grip.sizes) = (at, here, sizes);
            return;
        }
        let to = grip.from + (at - grip.at) * track.range / (track.length - track.thumb).max(0.01);
        self.scroll_axis(id, to);
    }

    pub fn release_bar(&mut self) {
        self.scroll.grip = None;
    }

    /// Whether the mouse holds a bar of this box.
    pub fn holds_bar(&self, node: NodeId) -> bool {
        self.scroll.grip.as_ref().is_some_and(|g| g.id.0 == node)
    }

    /// Scrolls by a page, as long as the thumb is not below the mouse.
    fn turn_page(&mut self, id: BarId, way: f32, at: f32) {
        let Some(track) = self.track(id) else { return };
        let begin = track.offset(self.wheel_goal(id.0)[id.1], self.pixel_ratio);
        if if way < 0.0 { at < begin } else { at >= begin + track.thumb } {
            let mut by = [0.0; 2];
            by[id.1] = way * self.page_step(id.0, id.1);
            self.wheel_by(id.0, by, self.input.now);
        }
    }

    /// In each frame: a press on the track goes on.
    pub fn turn_pages(&mut self) {
        let now = self.input.now;
        let Some(Grip { id, turns: Some((way, next)), .. }) = self.scroll.grip.as_mut() else { return };
        if now < *next {
            return;
        }
        *next = now + REPEAT_MS;
        let (id, way) = (*id, *way);
        let Some(mouse) = self.input.pointers.iter().find(|p| p.gesture == Gesture::Bar).map(|p| p.input.at) else { return };
        if let Some((at, true)) = self.track(id).and_then(|track| self.along(id, &track, mouse)) {
            self.turn_page(id, way, at);
        }
    }

    /// The way of one page: some of what shows stays. On macOS at most 40 pixels of the
    /// screen stay, as in Chrome: half as much of the page on a screen with two pixels for each.
    pub fn page_step(&self, node: NodeId, axis: usize) -> f32 {
        let port = self.port(node)[axis];
        let least = if cfg!(target_vendor = "apple") { port - 40.0 / self.pixel_ratio } else { 1.0 };
        (port * 0.875).max(least)
    }
}
