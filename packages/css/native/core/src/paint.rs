//! Paint: one canvas item for each box, updated only where something changed.

use crate::background::{self, Layers, Piece};
use crate::dom::{Kind, NodeId, NONE};
use crate::engine::{flag, hosted, Engine};
use crate::dashes::{self, Mark};
use crate::host::{mask, BoxPaint, ItemState};
use crate::layout::{Item, Slice, DOTS};
use crate::scroll::{is_outside, Row, Rows};
use crate::style::{line, Fit, LineLook, Lp, Shadow, Style, TextLine};
use crate::value::Rgba;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use taffy::style::{Display, Position};

pub type Corners = [[f32; 2]; 4];

pub struct Painted {
    style: Rc<Style>,
    size: [f32; 2],
    /// Radii that a rounded box further out gives to the corners of this one.
    cut: Corners,
    version: u32,
    state: ItemState,
    /// The birth of the item around it. The host gives the number of an item that is gone to a new one.
    around: u32,
    /// How far the box moved to reach a pixel of the screen, down. The baselines depend on it.
    nudge: f32,
    /// The baseline of the marker outside of a list item.
    marker: Option<f32>,
}

impl Painted {
    /// The style changed in a way that needs no new drawing.
    pub fn follow(&mut self, old: &Rc<Style>, next: &Rc<Style>) {
        if Rc::ptr_eq(&self.style, old) {
            self.style = next.clone();
        }
    }
}

/// An item around a box with a `z-index`. The box sorts further out than the boxes that clip and scroll it, so it is not in
/// their items, and this one does their work.
pub struct Sleeve {
    pub item: u32,
    state: ItemState,
    around: u32,
    /// The box with round corners that cut the content, and their radii. Only a paint decides about it.
    round: Option<(NodeId, Corners)>,
}

/// Boxes with a `z-index` that a box further out paints, because no box between them starts a stacking context.
#[derive(Default)]
pub struct Lifts {
    all: HashSet<NodeId>,
    /// By the box that paints them. The way down from it, as positions among the children, gives the order.
    by: HashMap<NodeId, Vec<(Vec<u32>, NodeId)>>,
}

impl Style {
    /// Whether the style leaves the boxes inside to the stacking context outside.
    pub fn lets_through(&self) -> bool {
        !self.isolates && self.opacity == 1.0 && !self.holds_fixed() && self.mask.is_none() && !matches!(self.layout.position, Position::Fixed | Position::Sticky)
    }
}

impl Engine {
    /// Forgets what is on the screen, so that the next `paint` records every item again.
    pub fn repaint(&mut self) {
        self.paint_dirty = true;
        for painted in self.nodes.iter_mut().filter_map(|n| n.layout.as_deref_mut()?.painted.as_mut()) {
            painted.size = [f32::NAN; 2];
        }
    }

    /// Records the item of one node again.
    pub fn redraw(&mut self, node: NodeId) {
        self.paint_dirty = true;
        // The block draws its inline elements.
        let slot = &self.nodes[node as usize];
        let node = if slot.layout.is_none() && slot.box_parent != NONE { slot.box_parent } else { node };
        if let Some(painted) = self.nodes[node as usize].layout.as_deref_mut().and_then(|l| l.painted.as_mut()) {
            painted.size = [f32::NAN; 2];
        }
    }

    pub fn paint(&mut self) {
        if self.root == NONE || self.nodes[self.root as usize].layout.is_none() {
            return;
        }
        if !self.paint_dirty {
            self.paint_late_rows();
            return;
        }
        self.paint_dirty = false;
        self.scroll.due.clear();
        self.scroll.pinned.clear();
        self.scroll.sleeved.clear();
        // 0 means no paint.
        self.scroll.paints = self.scroll.paints.wrapping_add(1).max(1);
        let rows = std::mem::take(&mut self.scroll.rows);
        let lifts = self.lifts();
        self.paint_box(self.root, 0, 0, Place { from: [0.0; 2], base: [0.0; 2], cut: [[0.0; 2]; 4], masked: false, port: None }, &lifts);
        self.scroll.lifts = lifts;
        self.hide_rows(None);
        self.show_others(&rows);
    }

    /// Draws the rows that came near since the last paint, which left them out. Nothing else changed since then.
    fn paint_late_rows(&mut self) {
        if self.scroll.due.is_empty() {
            return;
        }
        let lifts = std::mem::take(&mut self.scroll.lifts);
        // A row can hold a list of its own, with rows that show now too.
        while let Some((list, index)) = self.scroll.due.pop() {
            let Some(rows) = self.scroll.rows.get(list) else { continue };
            let (Row { node, item, index: at, cut, .. }, parent) = (rows.boxes[index], rows.item);
            let place = Place { cut, ..rows.place };
            if !self.nodes[node as usize].layout.as_deref().is_some_and(|s| s.late && !s.hidden && s.item == item) {
                continue;
            }
            let first = self.scroll.rows.len();
            self.paint_child(node, parent, at, place, &lifts);
            self.scroll.rows[list].boxes[index].item = self.item_of(node);
            self.hide_lists(first, None);
        }
        self.scroll.lifts = lifts;
    }

    /// Returns the same as `paint_box`, for a box without a sleeve.
    fn paint_child(&mut self, child: NodeId, parent_item: u32, index: i32, place: Place, lifts: &Lifts) -> [f32; 4] {
        let covers = self.paint_box(child, parent_item, index, place, lifts);
        // After the paint, which took the item of the box out of it.
        if let Some(old) = self.nodes[child as usize].layout.as_deref_mut().and_then(|l| l.sleeve.take()) {
            self.host.free_item(old.item);
        }
        covers
    }

    /// The nearest pixel of the screen, in CSS pixels. As in browsers, boxes and baselines start on whole pixels.
    pub fn snap(&self, v: f32) -> f32 {
        // The small part decides ties that rounding errors would decide at random.
        (v * self.pixel_ratio + 0.501).floor() / self.pixel_ratio
    }

    /// Puts a baseline of the box on a pixel of the screen.
    pub fn level(&self, node: NodeId, baseline: f32) -> f32 {
        let y = self.place_of(node)[1];
        self.snap(y + baseline) - self.snap(y)
    }

    pub fn snapped_size(&self, place: [f32; 2], size: [f32; 2]) -> [f32; 2] {
        std::array::from_fn(|i| self.snap(place[i] + size[i]) - self.snap(place[i]))
    }

    /// Where the box is in its parent item, and how it holds its content. `from` is the place of the paint parent, and
    /// `base` the place of the box that holds the item.
    fn item_state(&self, node: NodeId, parent: u32, index: i32, from: [f32; 2], base: [f32; 2]) -> ItemState {
        let slot = &self.nodes[node as usize];
        let (scroll, size) = slot.layout.as_deref().map_or(([0.0; 2], [0.0; 2]), |s| (s.scroll, [s.layout.size.width, s.layout.size.height]));
        let [top, right, bottom, left] = borders(&slot.style);
        let mut matrix = self.local_matrix(node);
        if matrix[..4] == IDENTITY[..4] {
            let followed = self.followed_scroll(node);
            for i in 0..2 {
                matrix[4 + i] = self.snap(from[i] + matrix[4 + i] - followed[i]) + self.snap(followed[i]) - self.snap(base[i]);
            }
        } else {
            for i in 0..2 {
                matrix[4 + i] += from[i] - base[i];
            }
        }
        let place = slot.layout.as_deref().map_or(from, |s| [from[0] + s.layout.location.x, from[1] + s.layout.location.y]);
        let size = self.snapped_size(place, size);
        let is_root = node == self.root;
        let is_input = self.control_overflow(node).is_some();
        // The chosen option must not cover the arrow, which is a background in the padding.
        let is_select = !is_input && self.is_select(node);
        ItemState {
            parent,
            index,
            matrix,
            opacity: slot.style.opacity,
            clip: u32::from(self.clips(node)),
            clip_rect: if is_root {
                [0.0, 0.0, self.env.width, self.env.height]
            } else if is_input && !self.is_multiline(node) {
                self.content_box(node)
            } else if is_select {
                let [x, _, width, _] = self.content_box(node);
                [x, top, width, (size[1] - top - bottom).max(0.0)]
            } else {
                [left, top, (size[0] - left - right).max(0.0), (size[1] - top - bottom).max(0.0)]
            },
            masked: u32::from(slot.style.mask.as_deref().is_some_and(Layers::masks) && !self.is_silhouette(node)),
            scroll: scroll.map(|v| self.snap(v)),
        }
    }

    fn clips(&self, node: NodeId) -> bool {
        self.nodes[node as usize].style.clips || node == self.root || self.control_overflow(node).is_some() || self.is_select(node)
    }

    /// A box with nothing but a background colour and a mask, such as an icon or a loading sign: the mask in that colour
    /// looks the same and costs much less.
    fn is_silhouette(&self, node: NodeId) -> bool {
        let slot = &self.nodes[node as usize];
        let style = &slot.style;
        let bare = slot.layout.as_deref().is_some_and(|l| l.boxes.is_empty() && l.hoisted.is_empty() && l.ifc.is_none());
        let plain = style.layers.is_none() && style.polygon.is_none() && style.shadows.is_empty() && !style.outline_on && borders(style) == [0.0; 4];
        let shape = match style.mask.as_deref().and_then(Layers::single) {
            Some(background::Image::Gradient(_)) => true,
            Some(background::Image::Svg(_)) => radii(style, [1.0; 2]) == [[0.0; 2]; 4],
            None => false,
        };
        bare && plain && shape && node != self.root && slot.hosted & hosted::PICTURE == 0 && !self.is_drawing(node) && slot.flags & flag::REPLACED == 0
    }

    /// Draws layers in their own colours, or their alpha in one colour.
    #[allow(clippy::too_many_arguments)]
    fn draw_layers(&mut self, node: NodeId, item: u32, layers: &Layers, style: &Style, at: [f32; 2], size: [f32; 2], border: [f32; 4], tone: Option<Rgba>) {
        let radius = radii(style, size);
        for piece in background::draw(layers, size, &radius, border, 1.0 / self.pixel_ratio) {
            match piece {
                Piece::Mesh(mut mesh) => {
                    for point in &mut mesh.points {
                        *point = [point[0] + at[0], point[1] + at[1]];
                    }
                    if let Some(tone) = tone {
                        for color in &mut mesh.colors {
                            *color = Rgba { a: color.a * tone.a, ..tone };
                        }
                    }
                    self.host.draw_mesh(item, &mesh.points, &mesh.colors);
                }
                Piece::Picture(picture) => {
                    let moves = picture.svg.moves;
                    let markup = picture.svg.markup(picture.size, picture.part, picture.texels, self.input.now / 1000.0);
                    let [x, y, w, h] = picture.rect;
                    self.host.draw_vector(item, &markup, [at[0] + x, at[1] + y, w, h], tone, moves);
                    if moves && !self.moving_pictures.contains(&node) {
                        self.moving_pictures.push(node);
                    }
                }
            }
        }
    }

    /// SVG documents that move by themselves are drawn again, about thirty times in a second.
    pub fn advance_pictures(&mut self, now: f64) {
        const PAUSE_MS: f64 = 30.0;
        if self.moving_pictures.is_empty() || (0.0..PAUSE_MS).contains(&(now - self.pictures_at)) {
            return;
        }
        self.pictures_at = now;
        // The paint puts those back that still show one.
        for node in std::mem::take(&mut self.moving_pictures) {
            self.redraw(node);
        }
    }

    /// The canvas item of a box, or 0.
    pub fn item_of(&self, node: NodeId) -> u32 {
        self.nodes.get(node as usize).and_then(|n| n.layout.as_deref()).map_or(0, |l| l.item)
    }

    /// Sends a new position to the host without a walk over the tree.
    pub fn refresh_item(&mut self, node: NodeId) {
        if !self.is_left_out(node) {
            self.refresh_painted(node);
        }
    }

    /// The same for a box that the last paint did not leave out.
    pub fn refresh_painted(&mut self, node: NodeId) {
        let Some((item, old)) = self.nodes[node as usize].layout.as_deref().and_then(|l| Some((l.item, l.painted.as_ref()?.state))) else {
            return;
        };
        let parent = self.paint_parent(node);
        let from = if parent == NONE { [0.0; 2] } else { self.place_of(parent) };
        let holder = self.stack_parent(node);
        let base = if holder == NONE { [0.0; 2] } else { self.place_of(holder) };
        let mut next = self.item_state(node, old.parent, old.index, from, base);
        // Only a paint decides about round corners.
        next.clip = next.clip.max(old.clip.min(next.clip * 2));
        if next != old {
            if next.matrix != old.matrix {
                self.show_row_of(node);
            }
            self.host.update_item(item, &next);
            if let Some(painted) = self.nodes[node as usize].layout.as_deref_mut().and_then(|l| l.painted.as_mut()) {
                painted.state = next;
            }
        }
    }

    /// `from` and `base` are places in the document, without transforms and scroll positions, see `item_state`.
    ///
    /// Returns what the box covers with all that is in its item, in the item around it: left, top, right and bottom.
    fn paint_box(&mut self, node: NodeId, parent_item: u32, index: i32, Place { from, base, cut, masked, port }: Place, lifts: &Lifts) -> [f32; 4] {
        let style = self.nodes[node as usize].style.clone();
        let anonymous = self.nodes[node as usize].kind == Kind::Anonymous;
        let pinned = style.layout.position == Position::Sticky || self.is_fixed_to_page(node);
        if pinned {
            self.scroll.pinned.push(node);
        }
        let mut next = self.item_state(node, parent_item, index, from, base);
        let around = self.birth_of(parent_item);
        let Some(layout) = self.nodes[node as usize].layout.as_deref().map(|s| s.layout) else { return NOWHERE };
        let place = [from[0] + layout.location.x, from[1] + layout.location.y];
        let nudge = self.snap(place[1]) - place[1];
        let size = if node == self.root {
            [self.env.width, self.env.height]
        } else {
            self.snapped_size(place, [layout.size.width, layout.size.height])
        };
        let inner = self.inner_corners(node, &style, size, cut);
        if next.clip == 1 && !masked && next.masked == 0 && self.needs_cut(node, size, &inner) && !self.holds_mask(node) {
            next.clip = 2;
        }
        let order = self.paint_order(node, lifts);
        let behind = order.iter().filter(|(rank, _)| *rank < 0).count();
        let marker = self.marker_place(node);
        if self.item_of(node) == 0 {
            let item = self.new_item();
            if let Some(state) = self.nodes[node as usize].layout.as_deref_mut() {
                (state.item, state.hidden) = (item, false);
            }
        }
        let Some(state) = self.nodes[node as usize].layout.as_deref_mut() else { return NOWHERE };
        let split = behind > 0 && (state.ifc.is_some() || state.parts != 0);
        let had_front = state.front != 0;
        let holds_text = state.ifc.is_some();
        let version = state.version;
        let item = state.item;
        state.late = false;
        let old = state.painted.take();
        let moved = old.as_deref().is_none_or(|p| p.state != next || p.around != around);
        let same = |p: &Painted| {
            let still = p.size.iter().zip(size).all(|(a, b)| (a - b).abs() < 0.01) && (!holds_text || (p.nudge - nudge).abs() < 0.01);
            p.version == version && p.marker == marker && p.cut == cut && still && Rc::ptr_eq(&p.style, &style)
        };
        let redraw = !old.as_deref().is_some_and(|p| same(p) && p.state.masked == next.masked && p.state.clip == next.clip) || had_front != split;
        if moved {
            self.host.update_item(item, &next);
        }
        let mut front = self.nodes[node as usize].layout.as_deref().map_or(0, |l| l.front);
        if split {
            if front == 0 {
                front = self.new_item();
            }
            let state = ItemState { parent: item, index: behind as i32, matrix: IDENTITY, opacity: 1.0, clip: 0, clip_rect: [0.0; 4], masked: 0, scroll: [0.0; 2] };
            self.host.update_item(front, &state);
        } else if front != 0 {
            self.host.free_item(std::mem::take(&mut front));
        }
        if let Some(layout) = self.nodes[node as usize].layout.as_deref_mut() {
            layout.front = front;
        }
        // Always look: the first paint has to remember the colours.
        let recoloured = self.inline_colors_changed(node);
        if redraw || recoloured {
            self.stats.painted += 1;
            self.host.clear_item(item);
            if split {
                self.host.clear_item(front);
            }
            if next.clip == 2 {
                let [x, y, w, h] = next.clip_rect;
                self.host.mask(item, mask::CONTENT);
                self.host.draw_box(item, &BoxPaint { x, y, radius: inner, fill: Rgba::WHITE, ..BoxPaint::plain([w, h]) });
                self.host.mask(item, mask::END);
            }
            let style = cut_style(&style, size, cut);
            if !anonymous && style.text.visible {
                let cover = style.mask.clone().filter(|m| m.masks());
                match cover {
                    Some(cover) if next.masked == 0 => {
                        self.draw_layers(node, item, &cover, &style, [0.0; 2], size, [0.0; 4], Some(style.background.clamped()));
                    }
                    cover => {
                        if let Some(cover) = cover {
                            self.host.mask(item, mask::ITEM);
                            self.draw_layers(node, item, &cover, &style, [0.0; 2], size, [0.0; 4], Some(Rgba::WHITE));
                            self.host.mask(item, mask::END);
                        }
                        if self.is_blurred(node) {
                            self.draw_decoration(node, item, &shadows_only(&style), [0.0; 2], size);
                        } else {
                            self.draw_decoration(node, item, &style, [0.0; 2], size);
                        }
                    }
                }
                if self.nodes[node as usize].hosted & hosted::PICTURE != 0 {
                    self.draw_picture(node, item, &style, size);
                }
                if self.is_drawing(node) {
                    if let Some(drawing) = self.drawing(node, self.content_rect(node, size)) {
                        self.host.draw_vector(item, &drawing.markup, drawing.rect, drawing.tone.map(Rgba::clamped), false);
                    }
                }
            }
            let over = if split { front } else { item };
            if let Some(baseline) = marker {
                self.draw_marker(node, over, baseline);
            }
            self.draw_parts(node, over, size);
            self.draw_lines(node, over, place);
            self.draw_control(node, over);
        }
        if let Some(state) = self.nodes[node as usize].layout.as_deref_mut() {
            state.painted = Some(Box::new(Painted { style: style.clone(), size, cut, version, state: next, around, nudge, marker }));
        }
        let port = if self.is_scroller(node) && self.scroll_range(node) != [0.0; 2] {
            Some((node, place))
        } else {
            port.filter(|_| !pinned && style.transforms == 0)
        };
        /// Shorter lists are not worth the work.
        const LIST: usize = 8;
        let list = port.filter(|_| order.len() >= LIST).map(|(scroller, origin)| {
            let at = [place[0] - origin[0], place[1] - origin[1]];
            (scroller, at, self.near(scroller, at))
        });
        let mut rows = Vec::with_capacity(if list.is_some() { order.len() } else { 0 });
        let (own, spill) = (self.shaded(node, size), &layout.scrollable_overflow_rect);
        let mut covers = join(own, [spill.left(), spill.top(), spill.right(), spill.bottom()]);
        let inside = Place { from: place, base: place, cut: [[0.0; 2]; 4], masked: masked || next.masked != 0 || next.clip == 2, port };
        for (index, (_, child)) in order.into_iter().enumerate() {
            let index = (index + usize::from(split && index >= behind)) as i32;
            if lifts.all.contains(&child) {
                let from = self.place_of(self.paint_parent(child));
                let sleeve = self.wear_sleeve(child, node, item, index, &inner, inside.masked);
                let place = Place { from, port: None, ..inside };
                let part = match sleeve {
                    Some((sleeve, cuts)) => self.paint_box(child, sleeve, 0, Place { masked: inside.masked || cuts, ..place }, lifts),
                    None => self.paint_child(child, item, index, place, lifts),
                };
                covers = join(covers, part);
                if list.is_some() && sleeve.is_none() && part != EVERYWHERE {
                    rows.push(Row { node: child, item: self.item_of(child), covers: part, index, cut: inside.cut, outside: None });
                }
                continue;
            }
            let cut = self.shared_corners(node, child, &style, size, &inner, cut);
            let part = match list.as_ref().and_then(|(.., near)| self.far_row(child, near)) {
                Some(part) => {
                    if let Some(state) = self.nodes[child as usize].layout.as_deref_mut() {
                        state.late = true;
                    }
                    part
                }
                None => self.paint_child(child, item, index, Place { cut, ..inside }, lifts),
            };
            covers = join(covers, part);
            if list.is_some() && part != EVERYWHERE {
                rows.push(Row { node: child, item: self.item_of(child), covers: part, index, cut, outside: None });
            }
        }
        if let Some((scroller, at, _)) = list.filter(|_| !rows.is_empty()) {
            self.add_rows(Rows { scroller, at, item, place: inside, boxes: rows });
        }
        // What scrolls or sticks in the box stays in the clip.
        if next.clip != 0 {
            covers = own;
        }
        if pinned || covers == EVERYWHERE { EVERYWHERE } else { mapped(covers, &next.matrix) }
    }

    /// What a row covers if it is far outside of what shows, so that nobody has to draw it.
    fn far_row(&self, node: NodeId, near: &[[f32; 2]; 2]) -> Option<[f32; 4]> {
        // A sleeve is of no use to it any more, and only a paint takes it away.
        let state = self.nodes[node as usize].layout.as_deref().filter(|l| l.sleeve.is_none())?;
        let own = [0.0, 0.0, state.layout.size.width, state.layout.size.height];
        // Most rows that are near need no look at what is in them.
        if !is_outside(mapped(own, &self.local_matrix(node)), near) {
            return None;
        }
        self.covers_of(node).filter(|part| is_outside(*part, near))
    }

    /// What `paint_box` would return, give or take a pixel, or more than that, without drawing anything. Nothing for a box
    /// that has to be drawn wherever it is: a control of Godot stands in the item of its box, and an item that is still in
    /// the one of another box would not hide with this one.
    fn covers_of(&self, node: NodeId) -> Option<[f32; 4]> {
        let slot = &self.nodes[node as usize];
        let Some(state) = slot.layout.as_deref() else { return Some(NOWHERE) };
        if slot.hosted & hosted::CONTROL != 0 || slot.style.layout.position == Position::Sticky || self.is_fixed_to_page(node) {
            return None;
        }
        let mut covers = self.shaded(node, [state.layout.size.width, state.layout.size.height]);
        let clips = self.clips(node);
        if !clips {
            let spill = &state.layout.scrollable_overflow_rect;
            covers = join(covers, [spill.left(), spill.top(), spill.right(), spill.bottom()]);
        }
        for child in self.painted_children(node) {
            if self.stands_elsewhere(child) {
                return None;
            }
            let part = self.covers_of(child)?;
            if !clips {
                covers = join(covers, part);
            }
        }
        Some(mapped(covers, &self.local_matrix(node)))
    }

    pub fn new_item(&mut self) -> u32 {
        let item = self.host.new_item();
        let births = &mut self.births;
        births.resize(births.len().max(item as usize + 1), 0);
        // The first number, which is no item, counts them.
        births[0] = births[0].wrapping_add(1);
        births[item as usize] = births[0];
        item
    }

    fn birth_of(&self, item: u32) -> u32 {
        if item == 0 { 0 } else { self.births.get(item as usize).copied().unwrap_or(0) }
    }

    /// Whether the item of a box is not where the next paint puts it.
    fn stands_elsewhere(&self, node: NodeId) -> bool {
        let Some(state) = self.nodes[node as usize].layout.as_deref() else { return false };
        let Some(painted) = &state.painted else { return false };
        let holder = state.sleeve.as_ref().map_or((painted.state.parent, painted.around), |s| (s.state.parent, s.around));
        let next = self.item_of(self.stack_parent(node));
        holder != (next, self.birth_of(next))
    }

    /// Whether the last paint left this box out, with a row far from the screen. Its item, if there is one, shows something
    /// old and can stand in an item that somebody else has now, so nobody may touch it before the next paint of the row.
    pub fn is_left_out(&self, node: NodeId) -> bool {
        let mut up = node;
        while up != NONE {
            if self.nodes[up as usize].layout.as_deref().is_some_and(|s| s.late) {
                return true;
            }
            up = self.stack_parent(up);
        }
        false
    }

    /// The box itself with its shadows.
    fn shaded(&self, node: NodeId, size: [f32; 2]) -> [f32; 4] {
        let mut out = [0.0, 0.0, size[0], size[1]];
        for s in self.nodes[node as usize].style.shadows.iter().filter(|s| !s.inset) {
            let more = s.blur + s.spread;
            out = join(out, [s.x - more, s.y - more, size[0] + s.x + more, size[1] + s.y + more]);
        }
        if self.is_blurred(node) { EVERYWHERE } else { out }
    }

    // -------------------------------------------------------------- sleeves

    /// The boxes from `holder`, without it, down to the paint parent of `node`.
    fn way_to(&self, holder: NodeId, node: NodeId) -> Vec<NodeId> {
        let mut way = Vec::new();
        let mut up = self.paint_parent(node);
        while up != NONE && up != holder {
            way.push(up);
            up = self.paint_parent(up);
        }
        way.reverse();
        way
    }

    /// The clips and the scroll positions of the boxes on the way, in the content of `holder`. Then the rectangle of
    /// `round`, a box on the way.
    fn sleeve_state(&self, holder: NodeId, way: &[NodeId], parent: u32, index: i32, round: Option<NodeId>) -> (ItemState, [f32; 4]) {
        let base = self.place_of(holder);
        let mut scroll = [0.0f32; 2];
        let (mut from, mut to) = ([f32::NEG_INFINITY; 2], [f32::INFINITY; 2]);
        let mut hole = [0.0; 4];
        for &step in way {
            let state = self.item_state(step, 0, 0, self.place_of(self.paint_parent(step)), base);
            if state.clip != 0 {
                let [x, y, w, h] = state.clip_rect;
                let at = [state.matrix[4] + x - scroll[0], state.matrix[5] + y - scroll[1]];
                for (i, size) in [w, h].into_iter().enumerate() {
                    from[i] = from[i].max(at[i]);
                    to[i] = to[i].min(at[i] + size);
                }
                if round == Some(step) {
                    hole = [at[0], at[1], w, h];
                }
            }
            scroll = [scroll[0] + state.scroll[0], scroll[1] + state.scroll[1]];
        }
        if round == Some(holder) {
            hole = self.item_state(holder, 0, 0, base, base).clip_rect;
        }
        let clip_rect = [from[0], from[1], (to[0] - from[0]).max(0.0), (to[1] - from[1]).max(0.0)];
        let clip = 1 + u32::from(round.is_some());
        (ItemState { parent, index, matrix: IDENTITY, opacity: 1.0, clip, clip_rect, masked: 0, scroll }, hole)
    }

    /// The round corners that a box with a sleeve passes. The corners of `holder` count too: they did not look at boxes in
    /// another one that clips.
    fn sleeve_corners(&self, node: NodeId, holder: NodeId, way: &[NodeId], inner: &Corners) -> Option<(NodeId, Corners)> {
        let none = [[0.0; 2]; 4];
        let place = self.place_of(self.paint_parent(node));
        for at in (0..=way.len()).rev() {
            let step = if at == 0 { holder } else { way[at - 1] };
            let slot = &self.nodes[step as usize];
            let Some(layout) = slot.layout.as_deref().map(|l| l.layout) else { continue };
            let size = [layout.size.width, layout.size.height];
            let radius = if at == 0 { *inner } else { self.inner_corners(step, &slot.style, size, none) };
            if radius == none {
                continue;
            }
            let [top, right, bottom, left] = borders(&slot.style);
            let mut moves = [false; 2];
            for &scroller in std::iter::once(&step).chain(&way[at..]) {
                let range = self.scroll_range(scroller);
                moves = [moves[0] || range[0] > 0.5, moves[1] || range[1] > 0.5];
            }
            let hole = Hole { rect: [left, top, size[0] - right, size[1] - bottom], radius, moves };
            let base = self.place_of(step);
            if self.leaves(node, [place[0] - base[0], place[1] - base[1]], &hole, none) {
                return Some((step, radius));
            }
        }
        None
    }

    /// Gives a lifted box the sleeve that it needs. Returns its item, and whether it cuts round corners.
    fn wear_sleeve(&mut self, node: NodeId, holder: NodeId, parent: u32, index: i32, inner: &Corners, masked: bool) -> Option<(u32, bool)> {
        let way = self.way_to(holder, node);
        if !way.iter().any(|n| self.nodes[*n as usize].style.clips) {
            return None;
        }
        // A mask in a mask is not possible.
        let own_mask = self.nodes[node as usize].style.mask.as_deref().is_some_and(Layers::masks) && !self.is_silhouette(node);
        let round = if masked || own_mask || self.holds_mask(node) { None } else { self.sleeve_corners(node, holder, &way, inner) };
        let (state, hole) = self.sleeve_state(holder, &way, parent, index, round.map(|r| r.0));
        let item = match self.nodes[node as usize].layout.as_deref().and_then(|l| l.sleeve.as_ref()) {
            Some(old) => old.item,
            None => self.new_item(),
        };
        self.scroll.sleeved.push(node);
        self.put_sleeve(node, Sleeve { item, state, around: self.birth_of(parent), round }, hole);
        Some((item, round.is_some()))
    }

    fn put_sleeve(&mut self, node: NodeId, next: Sleeve, hole: [f32; 4]) {
        let Some(layout) = self.nodes[node as usize].layout.as_deref_mut() else { return };
        if layout.sleeve.as_deref().is_some_and(|old| old.state == next.state && old.around == next.around && old.round.is_none() && next.round.is_none()) {
            return;
        }
        self.host.update_item(next.item, &next.state);
        self.host.clear_item(next.item);
        if let Some((_, radius)) = next.round {
            let [x, y, w, h] = hole;
            self.host.mask(next.item, mask::CONTENT);
            self.host.draw_box(next.item, &BoxPaint { x, y, radius, fill: Rgba::WHITE, ..BoxPaint::plain([w, h]) });
            self.host.mask(next.item, mask::END);
        }
        layout.sleeve = Some(Box::new(next));
    }

    /// Moves the content of a sleeve after a scroll.
    pub fn refresh_sleeve(&mut self, node: NodeId) {
        let Some((item, old, round)) = self.nodes[node as usize].layout.as_deref().and_then(|l| l.sleeve.as_deref()).map(|s| (s.item, s.state, s.round)) else {
            return;
        };
        let holder = self.stack_parent(node);
        if holder == NONE {
            return;
        }
        let (state, hole) = self.sleeve_state(holder, &self.way_to(holder, node), old.parent, old.index, round.map(|r| r.0));
        if state != old {
            self.put_sleeve(node, Sleeve { item, state, around: self.birth_of(state.parent), round }, hole);
        }
    }

    // -------------------------------------------------------- round corners

    /// The corners that cut the content of a box that clips: those of its padding box.
    fn inner_corners(&self, node: NodeId, style: &Style, size: [f32; 2], cut: Corners) -> Corners {
        if !style.clips || node == self.root {
            return [[0.0; 2]; 4];
        }
        let [top, right, bottom, left] = borders(style);
        let outer = widest(&radii(style, size), &cut);
        let edges = [[left, top], [right, top], [right, bottom], [left, bottom]];
        std::array::from_fn(|i| {
            let r: [f32; 2] = std::array::from_fn(|axis| (outer[i][axis] - edges[i][axis]).max(0.0));
            if r[0] > 0.0 && r[1] > 0.0 { r } else { [0.0; 2] }
        })
    }

    /// The radii for the corners of `child` that lie on round corners of its parent. A box that fills a round card then
    /// needs no mask.
    fn shared_corners(&self, node: NodeId, child: NodeId, style: &Style, size: [f32; 2], inner: &Corners, cut: Corners) -> Corners {
        let none = [[0.0; 2]; 4];
        let ([left, top, right, bottom], given) = if style.clips {
            let [t, r, b, l] = borders(style);
            ([l, t, size[0] - r, size[1] - b], *inner)
        } else {
            ([0.0, 0.0, size[0], size[1]], cut)
        };
        if given == none || self.scroll_of(node) != [0.0; 2] {
            return none;
        }
        // A blur goes over the edges of its box, and a control draws itself, so only a mask can cut them.
        if self.is_blurred(child) || self.nodes[child as usize].hosted & hosted::CONTROL != 0 {
            return none;
        }
        let Some(layout) = self.nodes[child as usize].layout.as_deref().map(|l| l.layout) else { return none };
        let m = self.local_matrix(child);
        if m[..4] != IDENTITY[..4] {
            return none;
        }
        let near = |a: f32, b: f32| (a - b).abs() < 0.6;
        let (x0, y0, x1, y1) = (near(m[4], left), near(m[5], top), near(m[4] + layout.size.width, right), near(m[5] + layout.size.height, bottom));
        let on = [x0 && y0, x1 && y0, x1 && y1, x0 && y1];
        std::array::from_fn(|i| if on[i] { given[i] } else { [0.0; 2] })
    }

    /// Whether something inside would show outside of the round corners, so that only a mask can cut it.
    fn needs_cut(&self, node: NodeId, size: [f32; 2], inner: &Corners) -> bool {
        if *inner == [[0.0; 2]; 4] {
            return false;
        }
        let style = &self.nodes[node as usize].style;
        let [top, right, bottom, left] = borders(style);
        let range = self.scroll_range(node);
        let hole = Hole {
            rect: [left, top, size[0] - right, size[1] - bottom],
            radius: *inner,
            // What scrolls passes the corners at some time.
            moves: [range[0] > 0.5, range[1] > 0.5],
        };
        let still = !hole.moves[0] && !hole.moves[1];
        self.painted_children(node).any(|child| {
            let shared = if still { self.shared_corners(node, child, style, size, inner, [[0.0; 2]; 4]) } else { [[0.0; 2]; 4] };
            self.leaves(child, [0.0; 2], &hole, shared)
        })
    }

    /// Whether a box inside has a mask of its own, which is more important than the corners.
    fn holds_mask(&self, node: NodeId) -> bool {
        self.painted_children(node).any(|child| {
            self.nodes[child as usize].style.mask.as_deref().is_some_and(Layers::masks) && !self.is_silhouette(child) || self.cuts_parts(child) || self.holds_mask(child)
        })
    }

    fn leaves(&self, node: NodeId, from: [f32; 2], hole: &Hole, shared: Corners) -> bool {
        let slot = &self.nodes[node as usize];
        let Some(layout) = slot.layout.as_deref().map(|l| l.layout) else { return false };
        let style = &slot.style;
        let m = self.local_matrix(node);
        let size = [layout.size.width, layout.size.height];
        let turned = m[..4] != IDENTITY[..4];
        let over = if self.is_blurred(node) { 3.0 * style.blur } else { 0.0 };
        let [x, y, w, h] = bounds(&[m[0], m[1], m[2], m[3], m[4] + from[0], m[5] + from[1]], [-over, -over, size[0] + 2.0 * over, size[1] + 2.0 * over]);
        let out = hole.passes([x, y, x + w, y + h], &shared);
        let shows = style.background.a > 0.0 || style.layers.is_some() || borders(style) != [0.0; 4] || !style.shadows.is_empty();
        let shows = slot.kind != Kind::Anonymous && style.text.visible && (shows || slot.hosted != 0 || slot.flags & flag::REPLACED != 0);
        if out && (shows || turned) {
            return true;
        }
        if style.clips && !out {
            // The box cuts what is inside, with the shared corners too.
            return false;
        }
        let at = [x, y];
        self.painted_children(node).any(|child| {
            let next = self.shared_corners(node, child, style, size, &shared, shared);
            self.leaves(child, at, hole, next)
        })
    }

    /// The `z-index` of a box that is not 0 or `auto`. It counts for positioned boxes and for flex and grid items.
    fn depth_of(&self, node: NodeId) -> Option<i32> {
        let slot = &self.nodes[node as usize];
        let z = slot.style.z_index.filter(|z| *z != 0)?;
        let is_item = || slot.box_parent != NONE && matches!(self.nodes[slot.box_parent as usize].style.layout.display, Display::Flex | Display::Grid);
        (slot.style.layout.position.is_positioned() || is_item()).then_some(z)
    }

    /// Whether boxes inside with a `z-index` sort with the boxes outside.
    fn lets_through(&self, node: NodeId) -> bool {
        let slot = &self.nodes[node as usize];
        node != self.root && slot.flags & flag::TOP == 0 && slot.style.lets_through() && self.depth_of(node).is_none()
    }

    /// The box whose item holds the item of `node`: the paint parent, or for a `z-index` the one that sorts it.
    pub fn stack_parent(&self, node: NodeId) -> NodeId {
        let mut up = self.paint_parent(node);
        if self.nodes[node as usize].flags & flag::TOP == 0 && self.depth_of(node).is_some() {
            while up != NONE && self.lets_through(up) {
                up = self.paint_parent(up);
            }
        }
        up
    }

    /// Finds the boxes with a `z-index` that sort further out than in their own parent.
    pub fn lifts(&self) -> Lifts {
        let mut out = Lifts::default();
        // Of the children of each box on a way, once: a list can hold many of these boxes.
        let mut places: HashMap<NodeId, HashMap<NodeId, u32>> = HashMap::new();
        for node in 0..self.nodes.len() as NodeId {
            let slot = &self.nodes[node as usize];
            if slot.style.z_index.is_none_or(|z| z == 0) || slot.layout.is_none() || slot.flags & flag::TOP != 0 || self.depth_of(node).is_none() {
                continue;
            }
            let mut way = vec![node];
            let mut up = self.paint_parent(node);
            while up != NONE && self.lets_through(up) {
                way.push(up);
                up = self.paint_parent(up);
            }
            if way.len() > 1 && up != NONE {
                // The position of each step in its parent gives the order of the tree.
                let mut place = Vec::with_capacity(way.len());
                let mut above = up;
                for step in way.iter().rev() {
                    let children = places.entry(above).or_insert_with(|| self.painted_children(above).zip(0..).collect());
                    let Some(index) = children.get(step) else { break };
                    place.push(*index);
                    above = *step;
                }
                if place.len() == way.len() {
                    out.all.insert(node);
                    out.by.entry(up).or_default().push((place, node));
                }
            }
        }
        out
    }

    /// The boxes that this box paints: those in flow, then those that it is the containing block of.
    fn painted_children(&self, node: NodeId) -> impl Iterator<Item = NodeId> + '_ {
        let state = self.nodes[node as usize].layout.as_deref();
        let (boxes, hoisted) = state.map_or((&[][..], &[][..]), |s| (&s.boxes[..], &s.hoisted[..]));
        let in_flow = boxes.iter().copied().filter(|n| !self.nodes[*n as usize].style.layout.position.is_out_of_flow());
        in_flow.chain(hoisted.iter().map(|n| usize::from(*n) as NodeId))
    }

    /// Children in CSS paint order: negative z, in flow, positioned, positive z.
    pub fn paint_order(&self, node: NodeId, lifts: &Lifts) -> Vec<(i32, NodeId)> {
        let from_below = lifts.by.get(&node).map_or(&[][..], |list| &list[..]);
        let mut order: Vec<(i32, u32, &[u32], NodeId)> = Vec::new();
        for (index, child) in self.painted_children(node).enumerate() {
            if lifts.all.contains(&child) {
                continue;
            }
            let slot = &self.nodes[child as usize];
            let rank = match self.depth_of(child) {
                _ if slot.flags & flag::TOP != 0 => i32::MAX,
                Some(z) => z.saturating_mul(2),
                None => i32::from(slot.style.layout.position.is_positioned() || slot.style.z_index.is_some()),
            };
            order.push((rank, index as u32, &[], child));
        }
        for (place, child) in from_below {
            order.push((self.depth_of(*child).unwrap_or(0).saturating_mul(2), place[0], &place[1..], *child));
        }
        if order.iter().any(|(rank, ..)| *rank != 0) {
            order.sort_unstable();
        }
        order.into_iter().map(|(rank, .., child)| (rank, child)).collect()
    }

    /// The background, the borders and the shadows of a box that starts at `at`.
    pub fn draw_decoration(&mut self, node: NodeId, item: u32, style: &Style, at: [f32; 2], size: [f32; 2]) {
        let radius = radii(style, size);
        let plain = BoxPaint { x: at[0], y: at[1], radius, ..BoxPaint::plain(size) };
        let canvas = if self.canvas[0].a > 0.0 { self.canvas[0] } else { self.canvas[1] };
        if node == self.root && canvas.a > 0.0 {
            self.host.draw_box(item, &BoxPaint { fill: canvas.clamped(), radius: [[0.0; 2]; 4], ..plain });
        }
        // Below an opaque background nobody sees the difference.
        let hollow = style.background.a < 1.0 && !self.is_blurred(node);
        for shadow in style.shadows.iter().rev().filter(|s| !s.inset && s.is_visible()) {
            self.host.draw_box(
                item,
                &BoxPaint { x: at[0] + shadow.x, y: at[1] + shadow.y, fill: shadow.color.clamped(), blur: shadow.blur, spread: shadow.spread, shadow: true, hollow, from: at, ..plain },
            );
        }
        if let Some(polygon) = &style.polygon {
            let corners: Vec<[f32; 2]> = polygon.iter().map(|(x, y)| [at[0] + x.at(size[0]), at[1] + y.at(size[1])]).collect();
            if style.background.a > 0.0 {
                self.host.draw_polygon(item, &corners, style.background.clamped());
            }
            return;
        }
        let border = borders(style);
        let mut border_color = style.border_color.map(Rgba::clamped);
        let mut patterns = Vec::new();
        if style.border_look.iter().any(|l| matches!(l, LineLook::Dashed | LineLook::Dotted)) {
            patterns = take_dashes(style, size, &mut border_color);
        }
        let has_border = border.iter().zip(&border_color).any(|(w, c)| *w > 0.0 && c.a > 0.0);
        let layers = style.layers.as_deref();
        // The background shows only through the letters, which is not possible here: leave it out.
        let fill = if layers.is_some_and(|l| l.text_only) { Rgba::TRANSPARENT } else { style.background.clamped() };
        if let Some(layers) = layers.filter(|l| l.shows() && !l.text_only) {
            if fill.a > 0.0 {
                self.host.draw_box(item, &BoxPaint { fill, ..plain });
            }
            self.draw_layers(node, item, layers, style, at, size, border, None);
            if has_border {
                self.host.draw_box(item, &BoxPaint { border, border_color, ..plain });
            }
        } else if fill.a > 0.0 || has_border {
            self.host.draw_box(item, &BoxPaint { fill, border, border_color, ..plain });
        }
        // The background reaches below the border, so the marks come after it.
        for pattern in patterns {
            self.draw_dashes(item, at, pattern);
        }
        // An inset shadow without blur is a ring inside the box.
        for shadow in style.shadows.iter().rev().filter(|s| s.inset && s.spread > 0.0 && s.is_visible()) {
            self.host.draw_box(
                item,
                &BoxPaint { border: [shadow.spread; 4], border_color: [shadow.color.clamped(); 4], ..plain },
            );
        }
        if style.outline_on && style.outline_width > 0.0 {
            let grow = ((style.outline_offset * self.pixel_ratio + 0.001).floor() / self.pixel_ratio) + style.outline_width;
            self.host.draw_box(
                item,
                &BoxPaint {
                    x: at[0] - grow,
                    y: at[1] - grow,
                    w: size[0] + 2.0 * grow,
                    h: size[1] + 2.0 * grow,
                    radius: radius.map(|corner| corner.map(|r| if r > 0.0 { r + grow } else { 0.0 })),
                    border: [style.outline_width; 4],
                    border_color: [style.outline_color.clamped(); 4],
                    ..plain
                },
            );
        }
    }

    fn draw_dashes(&mut self, item: u32, at: [f32; 2], Pattern { marks, width, color }: Pattern) {
        for mark in marks {
            match mark {
                Mark::Rect([x, y, w, h]) => self.host.draw_box(item, &BoxPaint { x: at[0] + x, y: at[1] + y, fill: color, ..BoxPaint::plain([w, h]) }),
                Mark::Dot([x, y], width) => {
                    let half = width / 2.0;
                    let dot = BoxPaint { x: at[0] + x - half, y: at[1] + y - half, radius: [[half; 2]; 4], fill: color, ..BoxPaint::plain([width; 2]) };
                    self.host.draw_box(item, &dot);
                }
                Mark::Strip(line) => {
                    let (points, tones): (Vec<_>, Vec<_>) = dashes::strip(&line, width, 1.0 / self.pixel_ratio)
                        .into_iter()
                        .map(|(p, alpha)| ([at[0] + p[0], at[1] + p[1]], Rgba { a: color.a * alpha, ..color }))
                        .unzip();
                    self.host.draw_mesh(item, &points, &tones);
                }
            }
        }
    }

    /// Whether the host draws the box and its picture blurred.
    fn is_blurred(&self, node: NodeId) -> bool {
        let slot = &self.nodes[node as usize];
        slot.style.blur > 0.0 && slot.hosted & hosted::PICTURE != 0
    }

    fn draw_picture(&mut self, node: NodeId, item: u32, style: &Style, size: [f32; 2]) {
        let id = self.nodes[node as usize].public;
        let place = self.picture_place(node, style, size);
        if style.blur > 0.0 {
            let plain = BoxPaint {
                radius: radii(style, size),
                fill: style.background.clamped(),
                border: borders(style),
                border_color: style.border_color.map(Rgba::clamped),
                ..BoxPaint::plain(size)
            };
            let (rect, part, radius) = place.unwrap_or_default();
            self.host.draw_blurred(item, id, style.blur, &plain, rect, part, &radius);
        } else if let Some((rect, part, radius)) = place {
            self.host.draw_picture(item, id, rect, part, &radius);
        }
    }

    /// Where the picture is, which part of it shows, and the corners that cut it.
    fn picture_place(&self, node: NodeId, style: &Style, size: [f32; 2]) -> Option<([f32; 4], [f32; 4], Corners)> {
        let [x, y, w, h] = self.content_rect(node, size);
        let natural = self.nodes[node as usize].natural.map_or([0.0; 2], |n| [n.width, n.height]);
        if w <= 0.0 || h <= 0.0 || natural[0] <= 0.0 || natural[1] <= 0.0 {
            return None;
        }
        let (across, down) = (w / natural[0], h / natural[1]);
        let whole = match style.fit {
            Fit::Fill => [w, h],
            Fit::Contain => natural.map(|v| v * across.min(down)),
            Fit::Cover => natural.map(|v| v * across.max(down)),
            Fit::None => natural,
            Fit::ScaleDown => natural.map(|v| v * across.min(down).min(1.0)),
        };
        let from = [style.fit_at.0.at(w - whole[0]), style.fit_at.1.at(h - whole[1])];
        // The part of the picture that the content box shows.
        let (left, top) = (from[0].max(0.0), from[1].max(0.0));
        let (right, bottom) = ((from[0] + whole[0]).min(w), (from[1] + whole[1]).min(h));
        if right <= left || bottom <= top {
            return None;
        }
        let part = [(left - from[0]) / whole[0], (top - from[1]) / whole[1], (right - left) / whole[0], (bottom - top) / whole[1]];
        // The corners of the content box are inside the border and the padding.
        let inner = [x, y, size[0] - x - w, size[1] - y - h];
        let edges = [[inner[0], inner[1]], [inner[2], inner[1]], [inner[2], inner[3]], [inner[0], inner[3]]];
        let mut radius = radii(style, size);
        for (corner, edge) in radius.iter_mut().zip(edges) {
            *corner = [(corner[0] - edge[0]).max(0.0), (corner[1] - edge[1]).max(0.0)];
        }
        if right - left < w - 0.01 || bottom - top < h - 0.01 {
            radius = [[0.0; 2]; 4];
        }
        Some(([x + left, y + top, right - left, bottom - top], part, radius))
    }

    /// An inline element can change colour without a layout of its block.
    fn inline_colors_changed(&mut self, node: NodeId) -> bool {
        let Some(ifc) = self.nodes[node as usize].layout.as_ref().and_then(|l| l.ifc.as_ref()) else { return false };
        let hash = ifc.items.iter().fold(0u64, |h, item| match item {
            Item::Text(text) => {
                let style = &self.text_style(*text).text;
                let mix = |h: u64, v: f32| h.wrapping_mul(0x100_0000_01b3) ^ u64::from(v.to_bits());
                let color = |h: u64, c: Rgba| [c.r, c.g, c.b, c.a].into_iter().fold(h, mix);
                style.lines.iter().flat_map(|l| l.iter()).fold(color(h, style.color), |h, l| {
                    [f32::from(l.lines), l.thickness, l.offset].into_iter().fold(color(h, l.color), mix)
                })
            }
            _ => h,
        });
        let mut changed = ifc.color_key != hash;
        if ifc.color_key == hash && ifc.inlines.iter().all(|i| i.shown.as_ref().is_some_and(|s| Rc::ptr_eq(s, &self.nodes[i.node as usize].style))) {
            return false;
        }
        let styles: Vec<Rc<Style>> = ifc.inlines.iter().map(|i| self.nodes[i.node as usize].style.clone()).collect();
        if let Some(ifc) = self.nodes[node as usize].layout.as_mut().and_then(|l| l.ifc.as_mut()) {
            ifc.color_key = hash;
            for (inline, style) in ifc.inlines.iter_mut().zip(styles) {
                changed |= style.is_decorated() || inline.shown.as_ref().is_some_and(|s| s.is_decorated());
                inline.shown = Some(style);
            }
        }
        changed
    }

    /// The backgrounds, borders and shadows of the inline elements in one line, which starts at the part `line`.
    fn draw_slices(&mut self, slices: &[Slice], line: u32, node: NodeId, item: u32, place: [f32; 2]) {
        for slice in slices.iter().filter(|s| s.before == line) {
            let Some(ifc) = self.nodes[node as usize].layout.as_ref().and_then(|l| l.ifc.as_ref()) else { return };
            let inline = ifc.inlines[slice.inline as usize].node;
            let style = self.nodes[inline as usize].style.clone();
            if !style.text.visible || !style.is_decorated() {
                continue;
            }
            let [x, y, w, h] = slice.rect();
            let at = [x, y];
            let from: [f32; 2] = std::array::from_fn(|i| self.snap(place[i] + at[i]) - self.snap(place[i]));
            let size = self.snapped_size([place[0] + x, place[1] + y], [w, h]);
            if slice.ends == [true; 2] {
                self.draw_decoration(inline, item, &style, from, size);
                continue;
            }
            // The box is cut at the end of the line, and has no side there.
            let mut style = (*style).clone();
            for (ends, side, corners) in [(slice.ends[0], 3, [0, 3]), (slice.ends[1], 1, [1, 2])] {
                if !ends {
                    style.border_look[side] = LineLook::None;
                    for corner in corners {
                        style.radius[corner] = Default::default();
                    }
                }
            }
            self.draw_decoration(inline, item, &style, from, size);
        }
    }

    fn draw_lines(&mut self, node: NodeId, item: u32, place: [f32; 2]) {
        let top = place[1];
        let (ratio, from) = (self.pixel_ratio, self.snap(top));
        let level = |y: f32| ((top + y) * ratio + 0.501).floor() / ratio - from;
        let Some(ifc) = self.nodes[node as usize].layout.as_ref().and_then(|l| l.ifc.as_ref()) else { return };
        // Most texts have none, and then nothing has to change between the parts.
        let shown = |s: &Slice| self.nodes[ifc.inlines[s.inline as usize].node as usize].style.is_decorated();
        let slices = if ifc.slices.iter().any(shown) { ifc.slices.clone() } else { Vec::new() };
        let count = ifc.placed.len();
        for index in 0..=count {
            if slices.iter().any(|s| s.before == index as u32) {
                self.host.mask(item, mask::INSIDE);
                self.draw_slices(&slices, index as u32, node, item, place);
                self.host.mask(item, mask::END);
            }
            let Some(ifc) = self.nodes[node as usize].layout.as_ref().and_then(|l| l.ifc.as_ref()) else { return };
            let Some(placed) = ifc.placed.get(index) else { return };
            let owner = match ifc.items.get(placed.item as usize) {
                Some(Item::Text(text)) => *text,
                Some(&Item::Bullet(owner)) => {
                    // The bullet of a list item is in its box or in an anonymous one there.
                    let at = [placed.x, placed.baseline];
                    let style = self.marker_style(owner).clone();
                    self.draw_bullet(&style, node, item, at);
                    continue;
                }
                None if placed.item == DOTS => node,
                _ => continue,
            };
            let style = self.text_style(owner).clone();
            let text = &style.text;
            if !text.visible {
                continue;
            }
            let baseline = level(placed.baseline);
            let rect = |line: &TextLine, y: f32| {
                let thickness = (line.thickness * ratio).round().max(1.0) / ratio;
                [placed.x, ((baseline + y) * ratio).round() / ratio, placed.width, thickness]
            };
            let with = |bit: u8| text.lines.iter().flat_map(|l| l.iter()).filter(move |l| l.lines & bit != 0 && l.color.a > 0.0);
            for line in with(line::UNDER) {
                self.host.draw_rect(item, rect(line, line.offset), line.color.clamped());
            }
            for line in with(line::OVER) {
                self.host.draw_rect(item, rect(line, -placed.ascent), line.color.clamped());
            }
            if text.color.a > 0.0 {
                self.host.draw_text(item, placed.seg, placed.x, baseline, text.color.clamped());
            }
            for line in with(line::THROUGH) {
                self.host.draw_rect(item, rect(line, -placed.ascent / 3.0 - line.half), line.color.clamped());
            }
        }
    }

    /// Content box relative to the border box.
    pub fn content_box(&self, node: NodeId) -> [f32; 4] {
        let slot = &self.nodes[node as usize];
        let Some(l) = slot.layout.as_deref().map(|s| &s.layout) else { return [0.0; 4] };
        self.content_rect(node, [l.size.width, l.size.height])
    }

    /// Content box for a border box of another size, such as the one that fits the pixels of the screen.
    pub fn content_rect(&self, node: NodeId, size: [f32; 2]) -> [f32; 4] {
        let slot = &self.nodes[node as usize];
        let padding = slot.layout.as_deref().map(|s| s.layout.padding).unwrap_or(taffy::geometry::Rect::ZERO);
        let [top, right, bottom, left] = borders(&slot.style);
        let (x, y) = (left + padding.left, top + padding.top);
        [x, y, (size[0] - x - right - padding.right).max(0.0), (size[1] - y - bottom - padding.bottom).max(0.0)]
    }

    /// Bounding rectangle in the viewport: x, y, width, height.
    pub fn rect(&self, node: NodeId) -> Option<[f32; 4]> {
        let slot = self.nodes.get(node as usize)?;
        if let Some(state) = &slot.layout {
            return Some(bounds(&self.to_viewport(node), [0.0, 0.0, state.layout.size.width, state.layout.size.height]));
        }
        self.line_rects(node).into_iter().reduce(|a, b| {
            let (x, y) = (a[0].min(b[0]), a[1].min(b[1]));
            [x, y, (a[0] + a[2]).max(b[0] + b[2]) - x, (a[1] + a[3]).max(b[1] + b[3]) - y]
        })
    }

    /// The rectangles of inline content in the viewport, one for each line. Any other box has one.
    pub fn line_rects(&self, node: NodeId) -> Vec<[f32; 4]> {
        let slot = &self.nodes[node as usize];
        if slot.layout.is_some() {
            return self.rect(node).into_iter().collect();
        }
        let owner = self.nodes.get(slot.box_parent as usize).and_then(|n| n.layout.as_ref());
        let Some(ifc) = owner.and_then(|l| l.ifc.as_ref()) else { return Vec::new() };
        if let Some(inline) = ifc.inlines.iter().position(|i| i.node == node) {
            let matrix = self.to_viewport(slot.box_parent);
            let corners = |[x, y, w, h]: [f32; 4]| [x, y, x + w, y + h];
            return ifc.slices.iter().filter(|s| s.inline as usize == inline).map(|s| bounds(&matrix, corners(s.rect()))).collect();
        }
        // Left, top, right, bottom, and the baseline that tells the lines apart.
        let mut lines: Vec<([f32; 4], f32)> = Vec::new();
        for placed in &ifc.placed {
            // The dots of a cut text belong to no item.
            let Some(&Item::Text(text)) = ifc.items.get(placed.item as usize) else { continue };
            let mut up = text;
            while up != node && up != NONE {
                up = self.nodes[up as usize].parent;
            }
            if up == NONE {
                continue;
            }
            let (x0, y0) = (placed.x, placed.baseline - placed.ascent);
            let (x1, y1) = (x0 + placed.width, placed.baseline + placed.descent);
            match lines.last_mut() {
                Some((r, baseline)) if *baseline == placed.baseline => *r = [r[0].min(x0), r[1].min(y0), r[2].max(x1), r[3].max(y1)],
                _ => lines.push(([x0, y0, x1, y1], placed.baseline)),
            }
        }
        let matrix = self.to_viewport(slot.box_parent);
        lines.into_iter().map(|(r, _)| bounds(&matrix, r)).collect()
    }
}

/// Where a box is painted: the places of its paint parent and of the box that holds its item, and the corners that it shares
/// with a round box further out.
#[derive(Clone, Copy)]
pub struct Place {
    /// The nearest box that scrolls, without a transform on the way, and its place.
    port: Option<(NodeId, [f32; 2])>,
    from: [f32; 2],
    base: [f32; 2],
    cut: Corners,
    /// Inside a mask. Godot cannot draw a mask in a mask, so round corners in there cut nothing.
    masked: bool,
}

const NOWHERE: [f32; 4] = [f32::INFINITY, f32::INFINITY, f32::NEG_INFINITY, f32::NEG_INFINITY];
const EVERYWHERE: [f32; 4] = [f32::NEG_INFINITY, f32::NEG_INFINITY, f32::INFINITY, f32::INFINITY];

fn join(a: [f32; 4], b: [f32; 4]) -> [f32; 4] {
    [a[0].min(b[0]), a[1].min(b[1]), a[2].max(b[2]), a[3].max(b[3])]
}

/// The rectangle around a rectangle in the item around it. A number that is none covers everything.
fn mapped(r: [f32; 4], m: &[f32; 6]) -> [f32; 4] {
    if m[..4] == IDENTITY[..4] {
        // Nearly every box.
        let out = [r[0] + m[4], r[1] + m[5], r[2] + m[4], r[3] + m[5]];
        return if out.iter().all(|v| v.is_finite()) { out } else { EVERYWHERE };
    }
    let corners = [[r[0], r[1]], [r[2], r[1]], [r[0], r[3]], [r[2], r[3]]];
    let points = corners.map(|[x, y]| [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
    if points.iter().flatten().any(|v| !v.is_finite()) {
        return EVERYWHERE;
    }
    points.iter().fold(NOWHERE, |all, [x, y]| join(all, [*x, *y, *x, *y]))
}

/// The part of a round box that shows its content.
struct Hole {
    /// Left, top, right and bottom.
    rect: [f32; 4],
    radius: Corners,
    moves: [bool; 2],
}

impl Hole {
    /// Whether a rectangle covers a part of a corner that is cut off, other than the corners that it shares.
    fn passes(&self, [x0, y0, x1, y1]: [f32; 4], shared: &Corners) -> bool {
        let [left, top, right, bottom] = self.rect;
        // Distances of the four sides, inwards.
        let mut near = [x0 - left, y0 - top, right - x1, bottom - y1];
        if x1 <= left || x0 >= right || y1 <= top || y0 >= bottom || x1 <= x0 || y1 <= y0 {
            return false;
        }
        for axis in 0..2 {
            if self.moves[axis] {
                (near[axis], near[axis + 2]) = (0.0, 0.0);
            }
        }
        [(0, 1), (2, 1), (2, 3), (0, 3)].iter().enumerate().any(|(i, &(side, end))| {
            let r = self.radius[i];
            if r[0] <= 0.0 || r[1] <= 0.0 || shared[i][0] > 0.0 {
                return false;
            }
            let (dx, dy) = (r[0] - near[side].max(0.0), r[1] - near[end].max(0.0));
            // Less than a quarter of a pixel is nothing that one can see.
            dx > 0.0 && dy > 0.0 && (dx / r[0]).hypot(dy / r[1]) > 1.0 + 0.25 / r[0].min(r[1])
        })
    }
}

fn widest(a: &Corners, b: &Corners) -> Corners {
    std::array::from_fn(|i| [a[i][0].max(b[i][0]), a[i][1].max(b[i][1])])
}

/// The style with the corners of a round box further out.
fn cut_style(style: &Rc<Style>, size: [f32; 2], cut: Corners) -> Rc<Style> {
    if cut == [[0.0; 2]; 4] {
        return style.clone();
    }
    let mut next = (**style).clone();
    next.radius = widest(&radii(style, size), &cut).map(|corner| corner.map(|px| Lp { px, pct: 0.0 }));
    Rc::new(next)
}

/// What is left to draw of a box when the host draws its background, its border and its picture in one blur.
fn shadows_only(style: &Style) -> Style {
    let mut next = style.clone();
    next.background = Rgba::TRANSPARENT;
    next.border_color = [Rgba::TRANSPARENT; 4];
    next.layers = None;
    next.outline_on = false;
    // The radius of a shadow is twice its standard deviation.
    next.shadows = style.shadows.iter().filter(|s| !s.inset).map(|s| Shadow { blur: s.blur.hypot(2.0 * style.blur), ..*s }).collect();
    next
}

pub const IDENTITY: [f32; 6] = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];

pub fn multiply(m: &[f32; 6], n: &[f32; 6]) -> [f32; 6] {
    [
        m[0] * n[0] + m[2] * n[1],
        m[1] * n[0] + m[3] * n[1],
        m[0] * n[2] + m[2] * n[3],
        m[1] * n[2] + m[3] * n[3],
        m[0] * n[4] + m[2] * n[5] + m[4],
        m[1] * n[4] + m[3] * n[5] + m[5],
    ]
}

/// Bounding x, y, width, height of the corners `x0, y0, x1, y1` after a transform.
/// Rectangle around `r`, which is left, top, right, bottom, after the matrix: x, y, width, height.
pub fn bounds(m: &[f32; 6], r: [f32; 4]) -> [f32; 4] {
    let corners = [(r[0], r[1]), (r[2], r[1]), (r[0], r[3]), (r[2], r[3])];
    let points = corners.map(|(x, y)| (m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]));
    let low = points.iter().fold((f32::MAX, f32::MAX), |a, p| (a.0.min(p.0), a.1.min(p.1)));
    let high = points.iter().fold((f32::MIN, f32::MIN), |a, p| (a.0.max(p.0), a.1.max(p.1)));
    [low.0, low.1, high.0 - low.0, high.1 - low.1]
}

/// The marks of one side, or of a whole border that looks the same all around.
struct Pattern {
    marks: Vec<Mark>,
    width: f32,
    color: Rgba,
}

/// The dashes and dots of a border. Takes the colour of their sides out of the solid border.
fn take_dashes(style: &Style, size: [f32; 2], colors: &mut [Rgba; 4]) -> Vec<Pattern> {
    let (border, looks) = (borders(style), style.border_look);
    let radius = radii(style, size);
    let even = (1..4).all(|i| border[i] == border[0] && looks[i] == looks[0] && colors[i] == colors[0]);
    let mut out = Vec::new();
    for side in if even { 0..1 } else { 0..4 } {
        let color = colors[side];
        if !matches!(looks[side], LineLook::Dashed | LineLook::Dotted) || border[side] <= 0.0 || color.a <= 0.0 {
            continue;
        }
        let marks = if even { dashes::ring(size, &radius, border[0], looks[0]) } else { dashes::edge(size, border, side, looks[side]) };
        let Some(marks) = marks else { continue };
        out.push(Pattern { marks, width: border[side], color });
        if even {
            *colors = [Rgba::TRANSPARENT; 4];
        } else {
            colors[side] = Rgba::TRANSPARENT;
        }
    }
    out
}

/// Border widths: top, right, bottom, left.
pub fn borders(style: &Style) -> [f32; 4] {
    std::array::from_fn(|i| if style.border_look[i].shows() { style.border_width[i] } else { 0.0 })
}

/// Horizontal and vertical radius of each corner, clockwise from the top left one.
pub fn radii(style: &Style, size: [f32; 2]) -> [[f32; 2]; 4] {
    let r = style.radius.map(|corner| std::array::from_fn(|i| corner[i].at(size[i]).max(0.0)));
    // Corners share the sides: scale all of them down together until they fit.
    let fit = |a: usize, b: usize, i: usize| {
        let sum: f32 = r[a][i] + r[b][i];
        if sum > size[i] { size[i] / sum } else { 1.0 }
    };
    let k = fit(0, 1, 0).min(fit(3, 2, 0)).min(fit(0, 3, 1)).min(fit(1, 2, 1));
    r.map(|corner| corner.map(|v| v * k))
}

/// Local matrix with the transform origin at the centre of the box.
pub fn matrix(style: &Style, x: f32, y: f32, size: [f32; 2]) -> [f32; 6] {
    let t = &style.transform;
    let dx = style.translate.0.at(size[0]) + t.tx.at(size[0]);
    let dy = style.translate.1.at(size[1]) + t.ty.at(size[1]);
    let (sx, sy) = (style.scale.0 * t.sx, style.scale.1 * t.sy);
    let turn = style.rotate + t.rotate;
    let (sin, cos) = if turn == 0.0 { (0.0, 1.0) } else { turn.to_radians().sin_cos() };
    let (a, b, c, d) = (cos * sx, sin * sx, -sin * sy, cos * sy);
    let (ox, oy) = (size[0] / 2.0, size[1] / 2.0);
    [a, b, c, d, x + dx + ox - a * ox - c * oy, y + dy + oy - b * ox - d * oy]
}
