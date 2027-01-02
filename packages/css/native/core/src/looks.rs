//! The look that browsers give to check boxes, radio buttons and `<select>` until the page says `appearance: none`.

use crate::dashes;
use crate::dom::{state, NodeId, Tree};
use crate::engine::Engine;
use crate::host::BoxPaint;
use crate::paint::borders;
use crate::style::Style;
use crate::value::Rgba;
use taffy::style::Direction;

const fn grey(v: f32, a: f32) -> Rgba {
    Rgba { r: v, g: v, b: v, a }
}

pub const ACCENT: Rgba = Rgba { r: 0.0, g: 0.459, b: 1.0, a: 1.0 };
const LINE: Rgba = grey(0.463, 1.0);
/// The same controls while they are disabled.
const FAINT_LINE: Rgba = grey(0.463, 0.3);
const FAINT_FILL: Rgba = grey(0.937, 0.44);
const FAINT_SIGN: Rgba = grey(1.0, 0.57);
/// The sign on an accent colour that is too light for white.
const DARK_SIGN: Rgba = grey(0.231, 1.0);

/// Width and half of the height of the arrow of a `<select>`, and the room around it and the text.
const ARROW: [f32; 2] = [8.0, 2.0];
const ARROW_EDGE: f32 = 4.0;
const TEXT_START: f32 = 4.0;
const TEXT_END: f32 = 16.0;

/// The side of a check box or a radio button without a size of its own.
pub const TOGGLE_SIZE: f32 = 13.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Toggle { Box, Radio }

fn sign_on(fill: Rgba) -> Rgba {
    let linear = |v: f32| if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) };
    let light = 0.2126 * linear(fill.r) + 0.7152 * linear(fill.g) + 0.0722 * linear(fill.b);
    if 1.05 / (light + 0.05) < 3.0 { DARK_SIGN } else { Rgba::WHITE }
}

impl Engine {
    pub fn toggle(&self, node: NodeId) -> Option<Toggle> {
        let element = self.element(node).filter(|e| e.tag == self.names.input)?;
        let (_, kind) = element.attrs.iter().find(|(name, _)| *name == self.names.kind)?;
        [("checkbox", Toggle::Box), ("radio", Toggle::Radio)].into_iter().find(|(name, _)| kind.eq_ignore_ascii_case(name)).map(|t| t.1)
    }

    /// The look follows these states also when no rule of the page asks for them.
    pub fn follow_look(&mut self, node: NodeId, changed: u32) {
        if changed & (state::CHECKED | state::INDETERMINATE | state::DISABLED) != 0 && self.toggle(node).is_some() {
            self.redraw(node);
        }
    }

    pub fn has_arrow(&self, node: NodeId, style: &Style) -> bool {
        self.is_select(node) && !style.plain
    }

    /// Top, right, bottom and left of the text of a `<select>`, which leaves room for the arrow.
    pub fn arrow_room(&self, node: NodeId, style: &Style) -> [f32; 4] {
        if !self.has_arrow(node, style) {
            return [0.0; 4];
        }
        let edge = self.pixel_ratio.floor().max(1.0) / self.pixel_ratio;
        let [left, right] = if style.layout.direction == Direction::Rtl { [TEXT_END, TEXT_START] } else { [TEXT_START, TEXT_END] };
        [edge, right, edge, left]
    }

    /// Where the value of a control shows: the content box, or the part of it beside an arrow.
    pub fn value_box(&self, node: NodeId) -> [f32; 4] {
        let [x, y, w, h] = self.content_box(node);
        let [top, right, bottom, left] = self.arrow_room(node, &self.nodes[node as usize].style);
        [x + left, y + top, (w - left - right).max(0.0), (h - top - bottom).max(0.0)]
    }

    pub fn draw_look(&mut self, node: NodeId, item: u32, size: [f32; 2]) {
        let style = self.nodes[node as usize].style.clone();
        if style.plain || !style.text.visible {
            return;
        }
        if self.is_select(node) {
            return self.draw_arrow(item, &style, size);
        }
        let Some(toggle) = self.toggle(node) else { return };
        let [x, y, w, h] = self.content_rect(node, size);
        let side = w.min(h);
        if side <= 0.0 {
            return;
        }
        let (x, y) = (x + (w - side) / 2.0, y + (h - side) / 2.0);
        let has = |bit: u32| self.element(node).is_some_and(|e| e.state & bit != 0);
        let (off, checked) = (has(state::DISABLED), has(state::CHECKED));
        let partly = toggle == Toggle::Box && has(state::INDETERMINATE);
        let accent = if off { FAINT_LINE } else { style.text.accent.unwrap_or(ACCENT).clamped() };
        let on = checked || partly;
        let corner = if toggle == Toggle::Radio { side / 2.0 } else { 2.0f32.min(side / 2.0) };
        let whole = BoxPaint { x, y, radius: [[corner; 2]; 4], fill: if off { FAINT_FILL } else { Rgba::WHITE }, ..BoxPaint::plain([side; 2]) };
        let edge = BoxPaint { border: [1.0; 4], border_color: [if on { accent } else if off { FAINT_LINE } else { LINE }; 4], ..whole };
        if toggle == Toggle::Radio || !on {
            self.host.draw_box(item, &edge);
            if checked {
                let (inset, dot) = (side * 0.2, side * 0.6);
                self.host.draw_box(item, &BoxPaint { x: x + inset, y: y + inset, radius: [[dot / 2.0; 2]; 4], fill: accent, ..BoxPaint::plain([dot; 2]) });
            }
            return;
        }
        if off {
            self.host.draw_box(item, &whole);
        }
        self.host.draw_box(item, &BoxPaint { fill: accent, ..whole });
        let sign = if off { FAINT_SIGN } else { sign_on(accent) };
        let at = |across: f32, down: f32| [x + side * across, y + side * down];
        if partly {
            let ([x, y], height) = (at(0.2, 0.42), side * 0.16);
            self.host.draw_box(item, &BoxPaint { x, y, radius: [[height / 2.0; 2]; 4], fill: sign, ..BoxPaint::plain([side * 0.6, height]) });
        } else {
            self.draw_strip(item, &[at(0.2, 0.5), at(0.4, 0.7), at(0.8, 0.2)], side * 0.16, sign);
        }
    }

    fn draw_arrow(&mut self, item: u32, style: &Style, size: [f32; 2]) {
        // The padding moves only the text.
        let [top, right, bottom, left] = borders(style);
        let [width, rise] = ARROW;
        let x = if style.layout.direction == Direction::Rtl { left + ARROW_EDGE } else { size[0] - right - ARROW_EDGE - width };
        let middle = (top + size[1] - bottom) / 2.0 - 0.5;
        let line = [[x, middle - rise], [x + width / 2.0, middle + rise], [x + width, middle - rise]];
        // Two pixels of the screen, as thick as in Chrome.
        self.draw_strip(item, &line, 2.0 / self.pixel_ratio, style.text.color.clamped());
    }

    /// A bent line with sharp corners and flat ends.
    pub fn draw_strip(&mut self, item: u32, line: &[[f32; 2]], width: f32, color: Rgba) {
        let (points, tones): (Vec<_>, Vec<_>) =
            dashes::strip(line, width, 1.0 / self.pixel_ratio).into_iter().map(|(p, alpha)| (p, Rgba { a: color.a * alpha, ..color })).unzip();
        self.host.draw_mesh(item, &points, &tones);
    }
}
