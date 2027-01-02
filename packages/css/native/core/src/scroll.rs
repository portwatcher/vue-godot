//! Coordinates, scroll positions and scroll motion. Nothing here needs JavaScript.

use crate::bars::{Bar, Grip};
use crate::dom::{Kind, NodeId, NONE};
use crate::edges::{Edge, EdgeEffect};
use crate::engine::{is_gone, Engine, PAGE_VISIBLE};
use crate::motion::Easing;
use crate::paint::{borders, matrix, multiply};
use crate::style::Snap;
use taffy::geometry::Point;
use taffy::style::{LengthPercentageAuto, Overflow, Position};

/// The time that the frames show, from the times at which their work starts. These come early and late by some
/// milliseconds, but the display shows its pictures evenly. A motion that follows the clock of the wall would shake.
#[derive(Default)]
pub struct Pace {
    /// The time of the last frame. Nothing before the first one.
    clock: Option<f64>,
    real: f64,
    /// The lengths of the last frames, and how many there were in all.
    lengths: [f64; 24],
    count: usize,
}

impl Pace {
    /// A frame starts. Returns the time that it shows.
    pub fn next(&mut self, real: f64) -> f64 {
        let Some(clock) = self.clock else {
            (self.clock, self.real) = (Some(real), real);
            return real;
        };
        let length = real - self.real;
        self.real = real;
        self.lengths[self.count % self.lengths.len()] = length;
        self.count += 1;
        let period = self.period();
        // Whole frames. One that is late by less than most of a frame is shown at the next chance all the same.
        let frames = ((real - clock) / period + 0.3).floor().max(1.0);
        let even = clock + frames * period;
        let off = real - even;
        let next = if off.abs() < period && frames < 6.0 { even + 0.1 * off } else { real };
        // It runs ahead by half a frame at most, and never stands still.
        let part = length.min(period).max(0.0);
        let next = next.min(real + 0.5 * part).max(clock + 0.2 * part);
        self.clock = Some(next);
        next
    }
    /// The time between two pictures of the display. An app starts with long frames, a display can change its rate, and a
    /// frame with much work takes the time of several. So only the last ones count, and of these the short ones.
    fn period(&self) -> f64 {
        let count = self.count.min(self.lengths.len());
        let mut sorted = self.lengths;
        sorted[..count].sort_by(f64::total_cmp);
        let short = sorted[count / 4];
        let (sum, number) = sorted[..count].iter().filter(|l| **l >= short / 1.7 && **l < short * 1.7).fold((0.0, 0.0), |(s, n), l| (s + l, n + 1.0));
        if number > 0.0 { (sum / number).max(1.0) } else { 1.0 }
    }
    /// The time that the last frame showed, when there was one just now.
    fn last(&self, now: f64) -> Option<f64> {
        self.clock.filter(|_| (0.0..=50.0).contains(&(now - self.real)))
    }
}

/// The boxes of a list in a box that scrolls. Those far outside of what shows are hidden, because the renderer looks at
/// each box that is not, in every frame.
pub struct Rows {
    scroller: NodeId,
    /// The place of the list in the content of the scroller.
    at: [f32; 2],
    /// Each box, its item, and what it covers in the list: left, top, right and bottom.
    boxes: Vec<(NodeId, u32, [f32; 4])>,
}

#[derive(Default)]
pub struct Scrolling {
    pub rows: Vec<Rows>,
    /// Counts the paints, for `row_of`.
    pub paints: u32,
    pub pace: Pace,
    /// `sticky` boxes, and `fixed` ones that stay in the viewport.
    pub pinned: Vec<NodeId>,
    /// Boxes with a sleeve, which follows the scroll positions of the boxes that it stands for.
    pub sleeved: Vec<NodeId>,
    pub motions: Vec<Motion>,
    /// Boxes that moved since the last frame.
    pub moved: Vec<NodeId>,
    /// Boxes that moved and wait for `scrollend`.
    pub ending: Vec<NodeId>,
    pub bars: Vec<Bar>,
    pub grip: Option<Grip>,
    /// The host wants no scroll bars.
    pub no_bars: bool,
    /// What a finger or a throw past the end of the content does, and the boxes where it shows.
    pub edge_effect: EdgeEffect,
    pub edges: Vec<Edge>,
    /// Positions that the script read since the last frame, and whether anything went on since then without it, see `glide`.
    pub read: Vec<(NodeId, [f32; 2])>,
    pub glided: bool,
}

pub struct Motion {
    pub node: NodeId,
    from: [f32; 2],
    /// In the time of `Pace`. Nothing for a motion that starts with the next frame.
    start: Option<f64>,
    kind: MotionKind,
}

enum MotionKind {
    /// The curve of Android's `OverScroller`: distance and duration for each axis, and the part of the distance that is done.
    Fling { distance: [f32; 2], duration: f64, done: f32 },
    Smooth { to: [f32; 2] },
    /// The notches of a wheel, as in Chrome. `at` is where the last frame left the content.
    Wheel { to: [f32; 2], at: [f32; 2], duration: f64, curve: Easing },
}

const SMOOTH_MS: f64 = 260.0;

/// The milliseconds in which Chrome scrolls by a notch: 200 for up to 120 pixels, and less for more, down to 100.
fn notch_time(way: f32) -> f64 {
    (14.0 - f64::from(way.abs()) / 60.0).clamp(6.0, 12.0) * 1000.0 / 60.0
}
const INFLECTION: f64 = 0.35;
const FRICTION: f64 = 0.015;
/// Gravity in inches, 160 px for each inch, and a factor that Android chose for its look.
const PHYSICAL: f64 = 9.80665 * 39.37 * 160.0 * 0.84;

/// `ln(0.78) / ln(0.9)`.
fn deceleration() -> f64 {
    0.78f64.ln() / 0.9f64.ln()
}

/// Distance in pixels and duration in milliseconds of a fling that starts with `velocity` pixels each second.
fn fling_length(velocity: f64) -> (f64, f64) {
    if velocity == 0.0 {
        return (0.0, 0.0);
    }
    let rate = deceleration();
    let l = (INFLECTION * velocity.abs() / (FRICTION * PHYSICAL)).ln();
    let distance = FRICTION * PHYSICAL * (rate / (rate - 1.0) * l).exp();
    (distance * velocity.signum(), 1000.0 * (l / (rate - 1.0)).exp())
}

/// Part of the distance that a fling has done at the part `t` of its time.
fn fling_curve(t: f64) -> f64 {
    const START: f64 = 0.5;
    const END: f64 = 1.0;
    let p1 = START * INFLECTION;
    let p2 = 1.0 - END * (1.0 - INFLECTION);
    let (mut low, mut high) = (0.0f64, 1.0f64);
    let mut x = t;
    for _ in 0..24 {
        x = (low + high) / 2.0;
        let coef = 3.0 * x * (1.0 - x);
        let at = coef * ((1.0 - x) * p1 + x * p2) + x * x * x;
        if at < t { low = x } else { high = x }
    }
    let coef = 3.0 * x * (1.0 - x);
    coef * ((1.0 - x) * START + x) + x * x * x
}

fn ease(t: f64) -> f64 {
    if t < 0.5 { 4.0 * t * t * t } else { 1.0 - (-2.0 * t + 2.0).powi(3) / 2.0 }
}

/// The nearest position in a range. Never panics, whatever a script or a style gives.
fn within(at: [f32; 2], range: [f32; 2]) -> [f32; 2] {
    std::array::from_fn(|i| at[i].max(0.0).min(range[i].max(0.0)))
}

impl Engine {
    // --------------------------------------------------------- coordinates

    pub fn paint_parent(&self, node: NodeId) -> NodeId {
        let slot = &self.nodes[node as usize];
        match slot.layout.as_deref() {
            Some(state) if slot.style.layout.position.is_out_of_flow() => state.hoisted_by,
            _ => slot.box_parent,
        }
    }

    pub fn is_fixed_to_page(&self, node: NodeId) -> bool {
        self.nodes[node as usize].style.layout.position == Position::Fixed
            && self.nodes[node as usize].layout.as_deref().is_some_and(|l| l.hoisted_by == self.root)
    }

    /// The scroll position that a fixed or sticky box follows.
    pub fn followed_scroll(&self, node: NodeId) -> [f32; 2] {
        if self.is_fixed_to_page(node) {
            return self.scroll_of(self.root);
        }
        if self.nodes[node as usize].style.layout.position != Position::Sticky {
            return [0.0; 2];
        }
        let mut up = self.paint_parent(node);
        while up != NONE && !self.is_scroller(up) {
            up = self.paint_parent(up);
        }
        if up == NONE { [0.0; 2] } else { self.scroll_of(up) }
    }

    /// Matrix from the box to the content of its paint parent.
    pub fn local_matrix(&self, node: NodeId) -> [f32; 6] {
        let slot = &self.nodes[node as usize];
        let Some(state) = slot.layout.as_deref() else { return crate::paint::IDENTITY };
        let shift = if self.is_fixed_to_page(node) {
            self.scroll_of(self.root)
        } else if slot.style.layout.position == Position::Sticky {
            self.sticky_shift(node)
        } else {
            [0.0; 2]
        };
        let at = state.layout.location;
        matrix(&slot.style, at.x + shift[0], at.y + shift[1], [state.layout.size.width, state.layout.size.height])
    }

    /// Matrix from the box to the viewport.
    pub fn to_viewport(&self, node: NodeId) -> [f32; 6] {
        let mut out = self.local_matrix(node);
        let mut up = self.paint_parent(node);
        while up != NONE {
            let scroll = self.scroll_of(up);
            out[4] -= scroll[0];
            out[5] -= scroll[1];
            out = multiply(&self.local_matrix(up), &out);
            up = self.paint_parent(up);
        }
        out
    }

    pub fn scroll_of(&self, node: NodeId) -> [f32; 2] {
        self.nodes[node as usize].layout.as_deref().map_or([0.0; 2], |l| l.scroll)
    }

    /// Place in the document without transforms and scroll positions.
    pub fn place_of(&self, node: NodeId) -> [f32; 2] {
        let mut out = [0.0; 2];
        let mut up = node;
        while up != NONE {
            if let Some(state) = self.nodes[up as usize].layout.as_deref() {
                out[0] += state.layout.location.x;
                out[1] += state.layout.location.y;
            }
            up = self.paint_parent(up);
        }
        out
    }

    /// `offsetParent`, then offset, client, scroll position and scroll size: see `BoxMetrics`.
    pub fn metrics(&self, node: NodeId) -> (u32, [f32; 12]) {
        let mut out = [0.0f32; 12];
        let slot = &self.nodes[node as usize];
        let Some(state) = slot.layout.as_deref() else {
            // Inline elements have only their rectangle.
            if let Some(r) = self.rect(node) {
                let scroll = self.scroll_of(self.root);
                out[..4].copy_from_slice(&[r[0] + scroll[0], r[1] + scroll[1], r[2], r[3]]);
            }
            return (self.public(self.root), out);
        };
        let mut parent = slot.parent;
        while parent != NONE && parent != self.root && !self.nodes[parent as usize].style.layout.position.is_positioned() {
            parent = self.nodes[parent as usize].parent;
        }
        let at = self.place_of(node);
        let (from, edge) = match parent {
            NONE => ([0.0; 2], [0.0; 4]),
            p => (self.place_of(p), borders(&self.nodes[p as usize].style)),
        };
        let [top, _, _, left] = borders(&slot.style);
        let (port, scroll, extent) = (self.port(node), self.scroll_of(node), self.content_extent(node));
        let size = state.layout.size;
        out = [
            at[0] - from[0] - edge[3], at[1] - from[1] - edge[0], size.width, size.height,
            left, top, port[0], port[1],
            scroll[0], scroll[1], extent[0], extent[1],
        ];
        (self.public(parent), out)
    }

    // ----------------------------------------------------------- extents

    fn overflow(&self, node: NodeId) -> Point<Overflow> {
        if node != self.root {
            let own = self.nodes[node as usize].style.layout.overflow;
            // A one-line input follows its caret, whatever its style says.
            let one_line = self.nodes[node as usize].control.is_some() && !matches!(own.y, Overflow::Scroll);
            return if one_line { Point { x: Overflow::Hidden, y: Overflow::Hidden } } else { own };
        }
        let page = if self.page_overflow[0] != PAGE_VISIBLE { self.page_overflow[0] } else { self.page_overflow[1] };
        // The page scrolls unless it is told not to.
        let one = |v: Overflow| if v == Overflow::Visible { Overflow::Scroll } else { v };
        Point { x: one(page.x), y: one(page.y) }
    }

    pub fn is_scroller(&self, node: NodeId) -> bool {
        let o = self.overflow(node);
        node == self.root || [o.x, o.y].iter().any(|v| matches!(v, Overflow::Hidden | Overflow::Scroll))
    }

    /// Width and height of the scroll port: the padding box, or the viewport.
    pub fn port(&self, node: NodeId) -> [f32; 2] {
        if node == self.root {
            return [self.env.width, self.env.height];
        }
        let slot = &self.nodes[node as usize];
        let [top, right, bottom, left] = borders(&slot.style);
        let size = slot.layout.as_deref().map_or(taffy::geometry::Size::ZERO, |l| l.layout.size);
        [(size.width - left - right).max(0.0), (size.height - top - bottom).max(0.0)]
    }

    /// `scrollWidth` and `scrollHeight`.
    pub fn content_extent(&self, node: NodeId) -> [f32; 2] {
        let port = self.port(node);
        if let Some(more) = self.control_overflow(node) {
            return [port[0] + more[0], port[1] + more[1]];
        }
        let Some(state) = self.nodes[node as usize].layout.as_deref() else { return port };
        let overflow = &state.layout.scrollable_overflow_rect;
        let mut size = [overflow.right(), overflow.bottom()];
        if node == self.root {
            size[0] = size[0].max(state.layout.size.width);
            size[1] = size[1].max(state.layout.size.height);
        }
        [size[0].max(port[0]), size[1].max(port[1])]
    }

    /// Largest scroll position of each axis.
    pub fn scroll_range(&self, node: NodeId) -> [f32; 2] {
        let (extent, port, o) = (self.content_extent(node), self.port(node), self.overflow(node));
        let one = |v: Overflow, extent: f32, port: f32| {
            // Less than half a pixel is a rounding rest, not content.
            if !matches!(v, Overflow::Visible | Overflow::Clip) && extent - port >= 0.5 { extent - port } else { 0.0 }
        };
        [one(o.x, extent[0], port[0]), one(o.y, extent[1], port[1])]
    }

    /// After a layout, content can be shorter than the scroll position.
    pub fn clamp_scrolls(&mut self) {
        for node in 0..self.nodes.len() as NodeId {
            if self.scroll_of(node) != [0.0; 2] {
                let at = self.scroll_of(node);
                self.scroll_to(node, at);
            }
        }
    }

    // ------------------------------------------------------------ sticky

    /// Nearest ancestor that scrolls.
    pub fn scroller_of(&self, node: NodeId) -> NodeId {
        let mut up = self.paint_parent(node);
        while up != NONE && !self.is_scroller(up) {
            up = self.paint_parent(up);
        }
        up
    }

    fn sticky_shift(&self, node: NodeId) -> [f32; 2] {
        let slot = &self.nodes[node as usize];
        let Some(own) = slot.layout.as_deref() else { return [0.0; 2] };
        let block = self.paint_parent(node);
        let mut origin = [0.0f32; 2];
        let mut up = block;
        while up != NONE && !self.is_scroller(up) {
            if let Some(state) = self.nodes[up as usize].layout.as_deref() {
                origin[0] += state.layout.location.x;
                origin[1] += state.layout.location.y;
            }
            up = self.paint_parent(up);
        }
        if up == NONE || block == NONE {
            return [0.0; 2];
        }
        let port = self.port(up);
        let scroll = self.scroll_of(up);
        let [top, _, _, left] = if up == self.root { [0.0; 4] } else { borders(&self.nodes[up as usize].style) };
        // The box stays inside the content box of its containing block.
        let parent = &self.nodes[block as usize];
        let Some(parent_box) = parent.layout.as_deref() else { return [0.0; 2] };
        let calcs = self.calcs.borrow();
        let length = |v: LengthPercentageAuto, basis: f32| v.resolve_to_option(basis, |h, b| calcs.resolve(h, b));
        let inset = &slot.style.layout.inset;
        let axis = |at: f32, size: f32, start: Option<f32>, end: Option<f32>, i: usize, inner: [f32; 2], margin: [f32; 2]| {
            let edge = scroll[i] + [left, top][i];
            let here = origin[i] + at;
            let mut shift = 0.0f32;
            if let Some(end) = end {
                let wanted = edge + port[i] - end - size - here;
                shift = wanted.min(0.0).max((origin[i] + inner[0] + margin[0] - here).min(0.0));
            }
            if let Some(start) = start {
                let wanted = edge + start - here;
                if wanted > shift {
                    shift = wanted.max(0.0).min((origin[i] + inner[1] - margin[1] - size - here).max(0.0));
                }
            }
            shift
        };
        let [bt, br, bb, bl] = borders(&parent.style);
        let pad = &parent.style.layout.padding;
        let p = |v: taffy::style::LengthPercentage| length(v.into(), parent_box.layout.size.width).unwrap_or(0.0);
        let is_port = block == up;
        let extent = self.content_extent(up);
        let inner_x = if is_port { [0.0, extent[0]] } else { [bl + p(pad.left), parent_box.layout.size.width - br - p(pad.right)] };
        let inner_y = if is_port { [0.0, extent[1]] } else { [bt + p(pad.top), parent_box.layout.size.height - bb - p(pad.bottom)] };
        let m = &slot.style.layout.margin;
        let margin = |v: LengthPercentageAuto| length(v, port[0]).unwrap_or(0.0);
        let (at, size) = (own.layout.location, own.layout.size);
        [
            axis(at.x, size.width, length(inset.left, port[0]), length(inset.right, port[0]), 0, inner_x, [margin(m.left), margin(m.right)]),
            axis(at.y, size.height, length(inset.top, port[1]), length(inset.bottom, port[1]), 1, inner_y, [margin(m.top), margin(m.bottom)]),
        ]
    }

    // ------------------------------------------------------------- moving

    /// Sets a scroll position inside the valid range. Returns whether it changed.
    pub fn scroll_to(&mut self, node: NodeId, to: [f32; 2]) -> bool {
        let range = self.scroll_range(node);
        let next = within(to, range);
        let Some(state) = self.nodes[node as usize].layout.as_deref_mut() else { return false };
        if state.scroll == next {
            return false;
        }
        let before = std::mem::replace(&mut state.scroll, next);
        self.refresh_item(node);
        for index in 0..self.scroll.pinned.len() {
            let pinned = self.scroll.pinned[index];
            if self.nodes[pinned as usize].layout.is_some() {
                self.refresh_item(pinned);
            }
        }
        for index in 0..self.scroll.sleeved.len() {
            self.refresh_sleeve(self.scroll.sleeved[index]);
        }
        self.hide_rows(Some(node));
        self.draw_shown_now();
        self.wake_bars(node, before);
        if !self.scroll.moved.contains(&node) {
            self.scroll.moved.push(node);
        }
        if !self.sights.is_empty() {
            self.sights.go(self.scroll_distance(node, before));
        }
        true
    }

    /// The longest way in pixels of the viewport that content can have gone in a scroll from `before` to here, on both axes
    /// together. A transform can enlarge it.
    fn scroll_distance(&self, node: NodeId, before: [f32; 2]) -> f32 {
        let at = self.scroll_of(node);
        let m = self.to_viewport(node);
        let longest = (m[0].abs() + m[1].abs()).max(m[2].abs() + m[3].abs()).max(1.0);
        ((at[0] - before[0]).abs() + (at[1] - before[1]).abs()) * longest
    }

    /// Scrolls by script or keyboard.
    pub fn scroll_toward(&mut self, node: NodeId, to: [f32; 2], smooth: bool, now: f64) {
        if !smooth || self.env.reduced_motion {
            // As in Chrome, a fling and a wheel go on from there. A list can correct its position while it moves.
            self.scroll.motions.retain(|m| m.node != node || !matches!(m.kind, MotionKind::Smooth { .. }));
            self.scroll_to(node, to);
            return;
        }
        self.stop_motion(node);
        let range = self.scroll_range(node);
        let to = within(to, range);
        let from = self.scroll_of(node);
        if to != from {
            self.scroll.motions.push(Motion { node, from, start: self.scroll.pace.last(now), kind: MotionKind::Smooth { to } });
        }
    }

    /// A box on the way up from `node` that a wheel still moves on this axis. It keeps the wheel, also when it gets to its end.
    pub fn wheeled(&self, node: NodeId, axis: usize) -> NodeId {
        let moves = |m: &&Motion| matches!(m.kind, MotionKind::Wheel { to, .. } if to[axis] != m.from[axis]) && self.user_scrolls(m.node, axis) && self.is_inside(node, m.node);
        self.scroll.motions.iter().find(moves).map_or(NONE, |m| m.node)
    }

    /// Scrolls by a notch of a wheel. One that comes before the end of the last one goes on with the speed of the content.
    pub fn wheel_by(&mut self, node: NodeId, by: [f32; 2], now: f64) {
        let (range, port, from) = (self.scroll_range(node), self.port(node), self.scroll_of(node));
        let start = self.scroll.pace.last(now);
        let (mut rest, mut speed) = ([0.0; 2], [0.0; 2]);
        if let Some(Motion { from: first, start: begin, kind: MotionKind::Wheel { to, at, duration, curve }, .. }) = self.scroll.motions.iter().find(|m| m.node == node) {
            rest = std::array::from_fn(|i| to[i] - at[i]);
            if let Some(begin) = begin {
                let t = ((start.unwrap_or(now) - begin) / duration) as f32;
                let slope = f64::from(curve.at(t + 0.01) - curve.at(t - 0.01)) / 0.02 / duration;
                speed = std::array::from_fn(|i| f64::from(to[i] - first[i]) * slope);
            }
        }
        self.stop_motion(node);
        // One notch moves by what shows at most, so nothing is skipped.
        let to = within(std::array::from_fn(|i| from[i] + rest[i] + by[i].min(port[i]).max(-port[i])), range);
        if self.env.reduced_motion {
            self.scroll_to(node, to);
            return;
        }
        let way: [f32; 2] = std::array::from_fn(|i| to[i] - from[i]);
        let axis = usize::from(way[1].abs() > way[0].abs());
        if way[axis] == 0.0 {
            return;
        }
        // The time that the way takes at this speed, and more because it gets slower. Below zero it has to turn.
        let bound = 2.5 * f64::from(way[axis]) / speed[axis];
        let duration = if bound > 0.0 { notch_time(way[axis]).min(bound) } else { notch_time(way[axis]) };
        let slope = (speed[axis] * duration / f64::from(way[axis])).clamp(-1000.0, 1000.0) as f32;
        let curve = Easing::Bezier([0.42, 0.42 * slope, 0.58, 1.0]);
        self.scroll.motions.push(Motion { node, from, start, kind: MotionKind::Wheel { to, at: from, duration, curve } });
    }

    /// The place on one axis where a box that snaps comes to rest after a throw of `velocity` pixels each second.
    /// Nothing for a box that does not snap. Only its children ask for places, not what is deeper in them.
    fn snap_place(&self, node: NodeId, axis: usize, velocity: f32) -> Option<f32> {
        /// Pixels each second. A slower finger lets go of the content, a faster one sends it on.
        const SWIPE: f32 = 200.0;
        if !self.nodes[node as usize].style.snap_type[axis] || !self.user_scrolls(node, axis) {
            return None;
        }
        let (at, range, port) = (self.scroll_of(node)[axis], self.scroll_range(node)[axis], self.port(node)[axis]);
        let edge = [borders(&self.nodes[node as usize].style)[3], borders(&self.nodes[node as usize].style)[0]][axis];
        let here = self.place_of(node)[axis] + edge;
        let places: Vec<(f32, bool)> = self.nodes[node as usize]
            .children
            .iter()
            .filter_map(|&child| {
                let (style, state) = (&self.nodes[child as usize].style, self.nodes[child as usize].layout.as_deref()?);
                let size = [state.layout.size.width, state.layout.size.height][axis];
                let rest = match style.snap_align[axis] {
                    Snap::None => return None,
                    Snap::Start => 0.0,
                    Snap::Center => (port - size) / 2.0,
                    Snap::End => port - size,
                };
                Some(((self.place_of(child)[axis] - here - rest).clamp(0.0, range), style.snap_stop))
            })
            .collect();
        let swiped = velocity.abs() >= SWIPE;
        let ahead = |place: f32| !swiped || (place - at) * velocity > 0.0;
        let goal = if swiped { at + fling_length(f64::from(velocity)).0 as f32 } else { at };
        let stop = places.iter().filter(|(place, stops)| swiped && *stops && ahead(*place)).map(|(place, _)| (place - at).abs()).min_by(f32::total_cmp);
        let near = |with: &dyn Fn(f32) -> bool| places.iter().map(|(place, _)| *place).filter(|p| with(*p)).min_by(|a, b| (a - goal).abs().total_cmp(&(b - goal).abs()));
        near(&|p| ahead(p) && stop.is_none_or(|way| (p - at).abs() <= way + 0.5)).or_else(|| near(&|_| true))
    }

    /// Moves a box that snaps to its place, with the speed that the finger gave it. Returns whether the box snaps.
    pub fn rest_at_place(&mut self, node: NodeId, velocity: [f32; 2], now: f64, with_drag: bool) -> bool {
        let places: [Option<f32>; 2] = std::array::from_fn(|axis| self.snap_place(node, axis, velocity[axis]));
        if places == [None; 2] {
            return false;
        }
        self.stop_motion(node);
        let from = self.scroll_of(node);
        let to: [f32; 2] = std::array::from_fn(|i| places[i].unwrap_or(from[i]));
        let way: [f32; 2] = std::array::from_fn(|i| to[i] - from[i]);
        let axis = usize::from(way[1].abs() > way[0].abs());
        if way[axis].abs() < 0.5 || self.env.reduced_motion {
            self.scroll_to(node, to);
            return true;
        }
        // The content goes on with the speed of the finger and gets slower from there, for a third of a second.
        let duration = 340.0f64.min(160.0 + f64::from(way[axis].abs()));
        let slope = (f64::from(velocity[axis]) / 1000.0 * duration / f64::from(way[axis])).clamp(1.0, 4.0) as f32;
        let curve = Easing::Bezier([0.22, 0.22 * slope, 0.3, 1.0]);
        let start = if with_drag { None } else { self.scroll.pace.last(now) };
        self.scroll.motions.push(Motion { node, from, start, kind: MotionKind::Wheel { to, at: from, duration, curve } });
        true
    }

    /// Where a smooth scroll is going, or where the box is.
    pub fn scroll_goal(&self, node: NodeId) -> [f32; 2] {
        self.scroll
            .motions
            .iter()
            .find_map(|m| match m.kind {
                MotionKind::Smooth { to } if m.node == node => Some(to),
                _ => None,
            })
            .unwrap_or_else(|| self.scroll_of(node))
    }

    /// Where a turning wheel or a scroll bar takes the box, or where it is.
    pub fn wheel_goal(&self, node: NodeId) -> [f32; 2] {
        let to = |m: &Motion| if let MotionKind::Wheel { to, .. } = m.kind { Some(to) } else { None };
        self.scroll.motions.iter().filter(|m| m.node == node).find_map(to).unwrap_or_else(|| self.scroll_of(node))
    }

    /// Nodes went away: nothing here may hold their numbers.
    pub fn forget_scroll(&mut self) {
        self.forget_bars();
        self.forget_edges();
        let nodes = &self.nodes;
        self.scroll.motions.retain(|m| !is_gone(nodes, m.node));
        for list in [&mut self.scroll.pinned, &mut self.scroll.sleeved, &mut self.scroll.ending] {
            list.retain(|n| !is_gone(nodes, *n));
        }
        self.scroll.moved.retain(|n| !is_gone(nodes, *n));
    }

    pub fn stop_motion(&mut self, node: NodeId) -> bool {
        let before = self.scroll.motions.len();
        self.scroll.motions.retain(|m| m.node != node);
        before != self.scroll.motions.len()
    }

    /// Ends every throw. The smooth scroll of a script goes on.
    pub fn stop_throws(&mut self) {
        self.scroll.motions.retain(|m| !matches!(m.kind, MotionKind::Fling { .. }));
    }

    /// Lets the content run on with a velocity in pixels each second. The frame that is next shows its first step, so that
    /// nothing stands still between the finger and the throw. `with_drag` is a finger that moved the content for that frame.
    pub fn fling(&mut self, node: NodeId, velocity: [f32; 2], now: f64, with_drag: bool) {
        let speed = f64::from(velocity[0]).hypot(f64::from(velocity[1])).min(8000.0);
        if speed < 50.0 {
            return;
        }
        let (length, duration) = fling_length(speed);
        let part = |v: f32| (length * f64::from(v) / f64::from(velocity[0]).hypot(f64::from(velocity[1]))) as f32;
        self.stop_motion(node);
        self.scroll.motions.push(Motion {
            node,
            from: self.scroll_of(node),
            start: if with_drag { None } else { self.scroll.pace.last(now) },
            kind: MotionKind::Fling { distance: [part(velocity[0]), part(velocity[1])], duration, done: 0.0 },
        });
    }

    /// One frame of all running motions.
    pub fn advance_scrolls(&mut self, now: f64) {
        let motions = std::mem::take(&mut self.scroll.motions);
        for mut motion in motions {
            if self.nodes[motion.node as usize].layout.is_none() {
                continue;
            }
            if let MotionKind::Fling { distance, .. } = &mut motion.kind {
                // What the user cannot scroll now has no throw, and gets none back.
                for (axis, distance) in distance.iter_mut().enumerate() {
                    if !self.user_scrolls(motion.node, axis) {
                        *distance = 0.0;
                    }
                }
                if *distance == [0.0; 2] {
                    continue;
                }
            }
            let passed = (now - *motion.start.get_or_insert(now)).max(0.0);
            let between = |from: [f32; 2], to: [f32; 2], part: f32| std::array::from_fn(|i| from[i] + (to[i] - from[i]) * part);
            let range = self.scroll_range(motion.node);
            let (to, done) = match &mut motion.kind {
                MotionKind::Fling { distance, duration, done } => {
                    let t = (passed / *duration).min(1.0);
                    let part = fling_curve(t) as f32;
                    let step = part - std::mem::replace(done, part);
                    let at = self.scroll_of(motion.node);
                    let to: [f32; 2] = std::array::from_fn(|i| at[i] + distance[i] * step);
                    for axis in 0..2 {
                        if to[axis] < -0.5 || to[axis] > range[axis] + 0.5 {
                            let slope = (fling_curve((t + 0.01).min(1.0)) - fling_curve(t)) / 0.01;
                            self.hit_edge(motion.node, axis, (f64::from(distance[axis]) * slope / *duration * 1000.0) as f32);
                            distance[axis] = 0.0;
                        }
                    }
                    (to, t >= 1.0)
                }
                MotionKind::Smooth { to } => {
                    let t = (passed / SMOOTH_MS).min(1.0);
                    (if t >= 1.0 { *to } else { between(motion.from, *to, ease(t) as f32) }, t >= 1.0)
                }
                MotionKind::Wheel { to, at, duration, curve } => {
                    // A script can have put the content elsewhere: the whole way moves along.
                    let here = self.scroll_of(motion.node);
                    for i in 0..2 {
                        motion.from[i] += here[i] - at[i];
                        to[i] += here[i] - at[i];
                    }
                    let t = (passed / *duration).min(1.0);
                    (if t >= 1.0 { *to } else { between(motion.from, *to, curve.at(t as f32)) }, t >= 1.0)
                }
            };
            self.scroll_to(motion.node, to);
            if let MotionKind::Wheel { at, .. } = &mut motion.kind {
                *at = self.scroll_of(motion.node);
            }
            // A fling ends at the edge of the content.
            let outside = (0..2).all(|i| to[i] <= 0.0 || to[i] >= range[i]) && passed > 0.0;
            let stuck = matches!(motion.kind, MotionKind::Fling { .. }) && outside;
            if !done && !stuck {
                self.scroll.motions.push(motion);
            }
        }
        self.advance_edges(now);
    }

    pub fn add_rows(&mut self, scroller: NodeId, at: [f32; 2], boxes: Vec<(NodeId, u32, [f32; 4])>) {
        for (node, ..) in &boxes {
            if let Some(state) = self.nodes[*node as usize].layout.as_deref_mut() {
                state.row_of = self.scroll.paints;
            }
        }
        self.scroll.rows.push(Rows { scroller, at, boxes });
    }

    /// Hides and shows the rows of one scroller, or of all.
    pub fn hide_rows(&mut self, only: Option<NodeId>) {
        /// Shadows and letters reach out of their boxes.
        const MARGIN: f32 = 200.0;
        let lists = std::mem::take(&mut self.scroll.rows);
        for Rows { scroller, at, boxes } in lists.iter().filter(|r| only.is_none_or(|n| n == r.scroller)) {
            let (scroll, port) = (self.scroll_of(*scroller), self.port(*scroller));
            let from: [f32; 2] = std::array::from_fn(|i| scroll[i] - at[i] - MARGIN);
            let to: [f32; 2] = std::array::from_fn(|i| scroll[i] - at[i] + port[i] + MARGIN);
            for (node, item, [left, top, right, bottom]) in boxes {
                let state = self.nodes[*node as usize].layout.as_deref_mut();
                // Anything can have happened to the box since the paint.
                let Some(state) = state.filter(|s| s.item == *item && s.row_of == self.scroll.paints) else { continue };
                let hidden = *left > to[0] || *right < from[0] || *top > to[1] || *bottom < from[1];
                state.hide(hidden, state.blank, &mut *self.host);
            }
        }
        self.scroll.rows = lists;
    }

    /// After a paint: boxes that are in no list any more show again.
    pub fn show_others(&mut self, before: &[Rows]) {
        for (node, item, _) in before.iter().flat_map(|r| &r.boxes) {
            let state = self.nodes[*node as usize].layout.as_deref_mut();
            if let Some(state) = state.filter(|s| s.item == *item && s.row_of != self.scroll.paints) {
                state.hide(false, state.blank, &mut *self.host);
            }
        }
    }

    /// The box moved without a paint, so nobody knows what the row around it covers now.
    pub fn show_row_of(&mut self, node: NodeId) {
        let mut up = node;
        let mut shown = false;
        while up != NONE {
            if let Some(state) = self.nodes[up as usize].layout.as_deref_mut().filter(|s| s.row_of != 0) {
                state.row_of = 0;
                if state.hidden {
                    state.hide(false, state.blank, &mut *self.host);
                    shown = true;
                }
            }
            up = self.stack_parent(up);
        }
        if shown {
            self.draw_shown_now();
        }
    }

    /// Whether an axis of this box is for the user. `hidden` scrolls only by script.
    pub fn user_scrolls(&self, node: NodeId, axis: usize) -> bool {
        let o = self.overflow(node);
        [o.x, o.y][axis] == Overflow::Scroll
    }

    /// Whether the user can scroll this box in the direction of `delta` on one axis.
    pub fn can_scroll(&self, node: NodeId, axis: usize, delta: f32) -> bool {
        if !self.user_scrolls(node, axis) {
            return false;
        }
        let (at, range) = (self.scroll_of(node)[axis], self.scroll_range(node)[axis]);
        if delta < 0.0 { at > 0.0 } else { at < range }
    }

    /// The box that takes a user scroll that starts at `node`, going up the tree.
    pub fn find_scroller(&self, node: NodeId, axis: usize, delta: f32) -> NodeId {
        let mut up = node;
        while up != NONE {
            if self.nodes[up as usize].layout.is_some() && self.is_scroller(up) {
                if self.can_scroll(up, axis, delta) {
                    return up;
                }
                if self.nodes[up as usize].style.contain_scroll[axis] && self.scroll_range(up)[axis] > 0.0 {
                    return NONE;
                }
            }
            up = if up == self.root { NONE } else { self.up(up) };
        }
        NONE
    }

    /// Next node on the way up: the paint parent of a box, else the parent element.
    fn up(&self, node: NodeId) -> NodeId {
        let slot = &self.nodes[node as usize];
        if slot.kind == Kind::Anonymous {
            return slot.box_parent;
        }
        // Hidden elements can remember a box that is no longer around them. Only the way up the document has an end.
        let up = self.paint_parent(node);
        if up != NONE && self.is_inside(slot.parent, up) { up } else { slot.parent }
    }
}
