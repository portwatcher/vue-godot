//! Paint: one canvas item for each box, updated only where something changed.

use crate::background::{self, Layers, Piece};
use crate::dom::{Kind, NodeId, NONE};
use crate::engine::{flag, hosted, Engine};
use crate::host::{BoxPaint, ItemState};
use crate::layout::{Item, DOTS};
use crate::style::{line, Fit, Style, TextLine};
use crate::value::Rgba;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use taffy::style::{Display, Position};

pub struct Painted {
    style: Rc<Style>,
    size: [f32; 2],
    version: u32,
    state: ItemState,
    /// How far the box moved to reach a pixel of the screen, down. The baselines depend on it.
    nudge: f32,
}

impl Painted {
    /// The style changed in a way that needs no new drawing.
    pub fn follow(&mut self, old: &Rc<Style>, next: &Rc<Style>) {
        if Rc::ptr_eq(&self.style, old) {
            self.style = next.clone();
        }
    }
}

/// Boxes with a `z-index` that a box further out paints, because no box between them starts a stacking context.
#[derive(Default)]
pub struct Lifts {
    all: HashSet<NodeId>,
    /// By the box that paints them. The way down from it, as positions among the children, gives the order.
    by: HashMap<NodeId, Vec<(Vec<u32>, NodeId)>>,
}

impl Style {
    /// Whether the style leaves the boxes inside to the stacking context outside. A box that clips keeps them too, because
    /// the engine clips with the item of the box.
    pub fn lets_through(&self) -> bool {
        self.opacity == 1.0 && self.transforms == 0 && self.mask.is_none() && !self.clips && !matches!(self.layout.position, Position::Fixed | Position::Sticky)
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
        if let Some(painted) = self.nodes[node as usize].layout.as_deref_mut().and_then(|l| l.painted.as_mut()) {
            painted.size = [f32::NAN; 2];
        }
    }

    pub fn paint(&mut self) {
        if !self.paint_dirty || self.root == NONE || self.nodes[self.root as usize].layout.is_none() {
            return;
        }
        self.paint_dirty = false;
        self.scroll.pinned.clear();
        let lifts = self.lifts();
        self.paint_box(self.root, 0, 0, [0.0; 2], [0.0; 2], &lifts);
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
        ItemState {
            parent,
            index,
            matrix,
            opacity: slot.style.opacity,
            clip: u32::from(slot.style.clips || is_root || is_input),
            clip_rect: if is_root {
                [0.0, 0.0, self.env.width, self.env.height]
            } else if is_input {
                self.content_box(node)
            } else {
                [left, top, (size[0] - left - right).max(0.0), (size[1] - top - bottom).max(0.0)]
            },
            masked: u32::from(slot.style.mask.as_deref().is_some_and(Layers::masks) && !self.is_silhouette(node)),
            scroll: scroll.map(|v| self.snap(v)),
        }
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
        let Some((item, old)) = self.nodes[node as usize].layout.as_deref().and_then(|l| Some((l.item, l.painted.as_ref()?.state))) else {
            return;
        };
        let parent = self.paint_parent(node);
        let from = if parent == NONE { [0.0; 2] } else { self.place_of(parent) };
        let holder = self.stack_parent(node);
        let base = if holder == NONE { [0.0; 2] } else { self.place_of(holder) };
        let next = self.item_state(node, old.parent, old.index, from, base);
        if next != old {
            self.host.update_item(item, &next);
            if let Some(painted) = self.nodes[node as usize].layout.as_deref_mut().and_then(|l| l.painted.as_mut()) {
                painted.state = next;
            }
        }
    }

    /// `from` and `base` are places in the document, without transforms and scroll positions, see `item_state`.
    fn paint_box(&mut self, node: NodeId, parent_item: u32, index: i32, from: [f32; 2], base: [f32; 2], lifts: &Lifts) {
        let style = self.nodes[node as usize].style.clone();
        let anonymous = self.nodes[node as usize].kind == Kind::Anonymous;
        if style.layout.position == Position::Sticky || self.is_fixed_to_page(node) {
            self.scroll.pinned.push(node);
        }
        let next = self.item_state(node, parent_item, index, from, base);
        let Some(layout) = self.nodes[node as usize].layout.as_deref().map(|s| s.layout) else { return };
        let place = [from[0] + layout.location.x, from[1] + layout.location.y];
        let nudge = self.snap(place[1]) - place[1];
        let size = if node == self.root {
            [self.env.width, self.env.height]
        } else {
            self.snapped_size(place, [layout.size.width, layout.size.height])
        };
        let Some(state) = self.nodes[node as usize].layout.as_deref_mut() else { return };
        let holds_text = state.ifc.is_some();
        let version = state.version;
        let mut item = state.item;
        if item == 0 {
            item = self.host.new_item();
        }
        state.item = item;
        let old = state.painted.take();
        let moved = old.as_deref().is_none_or(|p| p.state != next);
        let same = |p: &Painted| {
            let still = p.size.iter().zip(size).all(|(a, b)| (a - b).abs() < 0.01) && (!holds_text || (p.nudge - nudge).abs() < 0.01);
            p.version == version && still && Rc::ptr_eq(&p.style, &style)
        };
        let redraw = !old.as_deref().is_some_and(|p| same(p) && p.state.masked == next.masked);
        if moved {
            self.host.update_item(item, &next);
        }
        // Always look: the first paint has to remember the colours.
        let recoloured = self.inline_colors_changed(node);
        if redraw || recoloured {
            self.stats.painted += 1;
            self.host.clear_item(item);
            if !anonymous && style.text.visible {
                let mask = style.mask.clone().filter(|m| m.masks());
                match mask {
                    Some(mask) if next.masked == 0 => {
                        self.draw_layers(node, item, &mask, &style, [0.0; 2], size, [0.0; 4], Some(style.background.clamped()));
                    }
                    mask => {
                        if let Some(mask) = mask {
                            self.host.mask(item, true);
                            self.draw_layers(node, item, &mask, &style, [0.0; 2], size, [0.0; 4], Some(Rgba::WHITE));
                            self.host.mask(item, false);
                        }
                        self.draw_decoration(node, item, &style, [0.0; 2], size);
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
            self.draw_parts(node, item, size);
            self.draw_lines(node, item, place[1]);
            self.draw_control(node, item);
        }
        if let Some(state) = self.nodes[node as usize].layout.as_deref_mut() {
            state.painted = Some(Box::new(Painted { style, size, version, state: next, nudge }));
        }
        for (index, child) in self.paint_order(node, lifts).into_iter().enumerate() {
            let from = if lifts.all.contains(&child) { self.place_of(self.paint_parent(child)) } else { place };
            self.paint_box(child, item, index as i32, from, place, lifts);
        }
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
    fn stack_parent(&self, node: NodeId) -> NodeId {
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
                    let Some(index) = self.painted_children(above).position(|child| child == *step) else { break };
                    place.push(index as u32);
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
    pub fn paint_order(&self, node: NodeId, lifts: &Lifts) -> Vec<NodeId> {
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
        order.into_iter().map(|(.., child)| child).collect()
    }

    /// The background, the borders and the shadows of a box that starts at `at`.
    pub fn draw_decoration(&mut self, node: NodeId, item: u32, style: &Style, at: [f32; 2], size: [f32; 2]) {
        let radius = radii(style, size);
        let plain = BoxPaint { x: at[0], y: at[1], radius, ..BoxPaint::plain(size) };
        let canvas = if self.canvas[0].a > 0.0 { self.canvas[0] } else { self.canvas[1] };
        if node == self.root && canvas.a > 0.0 {
            self.host.draw_box(item, &BoxPaint { fill: canvas.clamped(), radius: [[0.0; 2]; 4], ..plain });
        }
        for shadow in style.shadows.iter().rev().filter(|s| !s.inset && s.is_visible()) {
            self.host.draw_box(
                item,
                &BoxPaint { x: at[0] + shadow.x, y: at[1] + shadow.y, fill: shadow.color.clamped(), blur: shadow.blur, spread: shadow.spread, shadow: true, ..plain },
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
        let border_color = style.border_color.map(Rgba::clamped);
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

    fn draw_picture(&mut self, node: NodeId, item: u32, style: &Style, size: [f32; 2]) {
        let [x, y, w, h] = self.content_rect(node, size);
        let natural = self.nodes[node as usize].natural.map_or([0.0; 2], |n| [n.width, n.height]);
        if w <= 0.0 || h <= 0.0 || natural[0] <= 0.0 || natural[1] <= 0.0 {
            return;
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
            return;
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
        let id = self.nodes[node as usize].public;
        self.host.draw_picture(item, id, [x + left, y + top, right - left, bottom - top], part, &radius);
    }

    /// An inline element can change colour without a layout of its block.
    fn inline_colors_changed(&mut self, node: NodeId) -> bool {
        let Some(ifc) = self.nodes[node as usize].layout.as_ref().and_then(|l| l.ifc.as_ref()) else { return false };
        let hash = ifc.items.iter().fold(0u64, |h, item| match item {
            Item::Text(text) => {
                let style = &self.nodes[*text as usize].style.text;
                let mix = |h: u64, v: f32| h.wrapping_mul(0x100_0000_01b3) ^ u64::from(v.to_bits());
                let color = |h: u64, c: Rgba| [c.r, c.g, c.b, c.a].into_iter().fold(h, mix);
                style.lines.iter().flat_map(|l| l.iter()).fold(color(h, style.color), |h, l| {
                    [f32::from(l.lines), l.thickness, l.offset].into_iter().fold(color(h, l.color), mix)
                })
            }
            _ => h,
        });
        let changed = ifc.color_key != hash;
        if let Some(ifc) = self.nodes[node as usize].layout.as_mut().and_then(|l| l.ifc.as_mut()) {
            ifc.color_key = hash;
        }
        changed
    }

    fn draw_lines(&mut self, node: NodeId, item: u32, top: f32) {
        let (ratio, from) = (self.pixel_ratio, self.snap(top));
        let level = |y: f32| ((top + y) * ratio + 0.501).floor() / ratio - from;
        let Some(ifc) = self.nodes[node as usize].layout.as_ref().and_then(|l| l.ifc.as_ref()) else { return };
        for placed in &ifc.placed {
            let owner = match ifc.items.get(placed.item as usize) {
                Some(Item::Text(text)) => *text,
                None if placed.item == DOTS => node,
                _ => continue,
            };
            let text = &self.nodes[owner as usize].style.text;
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
                self.host.draw_rect(item, rect(line, -placed.ascent / 3.0 - line.thickness / 2.0), line.color.clamped());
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

/// Border widths: top, right, bottom, left.
pub fn borders(style: &Style) -> [f32; 4] {
    std::array::from_fn(|i| if style.border_on[i] { style.border_width[i] } else { 0.0 })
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
    let (sin, cos) = (style.rotate + t.rotate).to_radians().sin_cos();
    let (a, b, c, d) = (cos * sx, sin * sx, -sin * sy, cos * sy);
    let (ox, oy) = (size[0] / 2.0, size[1] / 2.0);
    [a, b, c, d, x + dx + ox - a * ox - c * oy, y + dy + oy - b * ox - d * oy]
}
