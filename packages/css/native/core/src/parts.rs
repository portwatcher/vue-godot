//! Controls with inner parts: slider, progress bar, colour swatch and file button. A style sheet reaches the parts with the
//! pseudo elements of WebKit. They have no boxes of their own: their places follow from the control.

use crate::dom::{state, NodeId, Tree, NONE};
use crate::edit::run_of;
use crate::engine::Engine;
use crate::host::{mask, wrap, BoxPaint, ItemState, Run};
use crate::input::{Act, Gesture};
use crate::looks::ACCENT;
use crate::paint::{radii, IDENTITY};
use crate::style::{self, LineLook, Lp, Outer, Shadow, Style};
use crate::value::Rgba;
use std::rc::Rc;
use taffy::geometry::Rect;
use taffy::style::Direction;
use taffy::MaybeResolve;

/// Numbers of the pseudo elements in the table. Keep in step with `compiler/selectors.ts`.
const TRACK: u8 = 5;
const THUMB: u8 = 6;
const BAR: u8 = 7;
const VALUE: u8 = 8;
const WRAPPER: u8 = 9;
const SWATCH: u8 = 10;
const BUTTON: u8 = 11;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Parts { Range, Progress, Color, File }

/// The numbers of a slider.
struct Scale {
    min: f64,
    max: f64,
    /// 0 for `step="any"`.
    step: f64,
    /// Digits after the point that a value can have.
    digits: usize,
}

fn digits(text: &str) -> usize {
    text.trim().split_once('.').map_or(0, |(_, rest)| rest.len().min(12))
}

impl Scale {
    fn near(&self, value: f64) -> f64 {
        // A maximum below the minimum counts as the minimum.
        let max = self.max.max(self.min);
        let value = value.clamp(self.min, max);
        if self.step <= 0.0 {
            return value;
        }
        let steps = ((value - self.min) / self.step).round().min(((max - self.min) / self.step + 1.0e-9).floor());
        self.min + steps * self.step
    }

    fn share(&self, value: f64) -> f32 {
        if self.max > self.min { ((value - self.min) / (self.max - self.min)).clamp(0.0, 1.0) as f32 } else { 0.0 }
    }

    fn text(&self, value: f64) -> String {
        if self.step <= 0.0 {
            return value.to_string();
        }
        let text = format!("{value:.*}", self.digits);
        let short = if text.contains('.') { text.trim_end_matches('0').trim_end_matches('.') } else { &text };
        if short == "-0" { "0".into() } else { short.into() }
    }
}

/// The words of a file button and of a field without a file.
fn file_words(language: &str) -> (&'static str, &'static str) {
    let language = language.to_ascii_lowercase();
    match language.split('-').next() {
        Some("zh") if ["hant", "tw", "hk"].iter().any(|p| language.contains(p)) => ("選擇檔案", "未選擇任何檔案"),
        Some("zh") => ("选择文件", "未选择任何文件"),
        Some("ja") => ("ファイルを選択", "選択されていません"),
        Some("ko") => ("파일 선택", "선택된 파일 없음"),
        _ => ("Choose File", "No file chosen"),
    }
}

impl Engine {
    pub fn parts_of(&self, node: NodeId) -> Option<Parts> {
        let element = self.element(node)?;
        if element.tag == self.names.progress {
            return Some(Parts::Progress);
        }
        if element.tag != self.names.input {
            return None;
        }
        let (_, kind) = element.attrs.iter().find(|(name, _)| *name == self.names.kind)?;
        [("range", Parts::Range), ("color", Parts::Color), ("file", Parts::File)].into_iter().find(|(name, _)| kind.eq_ignore_ascii_case(name)).map(|p| p.1)
    }

    fn is_slider(&self, node: NodeId) -> bool {
        node != NONE && self.parts_of(node) == Some(Parts::Range)
    }

    // ------------------------------------------------------------- values

    fn scale(&self, node: NodeId) -> Scale {
        let texts = ["min", "max", "step"].map(|name| self.attribute(node, name).unwrap_or_default());
        let number = |text: &str| text.trim().parse::<f64>().ok().filter(|v| v.is_finite());
        let step = if texts[2].trim().eq_ignore_ascii_case("any") { 0.0 } else { number(&texts[2]).filter(|v| *v > 0.0).unwrap_or(1.0) };
        Scale {
            min: number(&texts[0]).unwrap_or(0.0),
            max: number(&texts[1]).unwrap_or(100.0),
            step,
            digits: digits(&texts[0]).max(digits(&texts[2])),
        }
    }

    fn slider_value(&self, node: NodeId, scale: &Scale) -> f64 {
        let own = self.control_value(node).trim().parse::<f64>().ok().filter(|v| v.is_finite());
        scale.near(own.unwrap_or((scale.min + scale.max.max(scale.min)) / 2.0))
    }

    /// The value as script sees it: a slider has always a number, and a colour field a colour.
    pub fn clean_value(&self, node: NodeId) -> Option<String> {
        match self.parts_of(node)? {
            Parts::Range => {
                let scale = self.scale(node);
                Some(scale.text(self.slider_value(node, &scale)))
            }
            Parts::Color => {
                let value = self.control_value(node).trim().to_ascii_lowercase();
                let good = value.len() == 7 && value.starts_with('#') && value[1..].bytes().all(|b| b.is_ascii_hexdigit());
                Some(if good { value } else { "#000000".into() })
            }
            _ => None,
        }
    }

    /// Value, minimum, maximum and step of a slider.
    pub fn slider_numbers(&self, node: NodeId) -> Option<[f64; 4]> {
        self.is_slider(node).then(|| {
            let scale = self.scale(node);
            [self.slider_value(node, &scale), scale.min, scale.max.max(scale.min), scale.step]
        })
    }

    pub fn slide_to_number(&mut self, node: NodeId, value: f64) {
        if self.is_slider(node) && !self.is_disabled(node) && value.is_finite() {
            let scale = self.scale(node);
            self.user_value(node, scale.text(scale.near(value)));
            self.send_change(node);
        }
    }

    fn progress(&self, node: NodeId) -> Option<f32> {
        let number = |name: &str| self.attribute(node, name).and_then(|v| v.trim().parse::<f32>().ok()).filter(|v| v.is_finite());
        let most = number("max").filter(|v| *v > 0.0).unwrap_or(1.0);
        self.attribute(node, "value")?;
        Some((number("value").unwrap_or(0.0) / most).clamp(0.0, 1.0))
    }

    // -------------------------------------------------------------- input

    /// The slider takes a press: it follows the pointer from now on. A finger can still scroll up and down.
    pub fn start_slide(&mut self, pointer: usize, node: NodeId) -> bool {
        if !self.is_slider(node) || self.is_disabled(node) {
            return false;
        }
        self.input.pointers[pointer].gesture = Gesture::Slide { node };
        true
    }

    pub fn slide_to(&mut self, node: NodeId, at: [f32; 2]) {
        if !self.is_slider(node) || self.is_disabled(node) || self.nodes[node as usize].layout.is_none() {
            return;
        }
        let m = self.to_viewport(node);
        let det = m[0] * m[3] - m[1] * m[2];
        if det == 0.0 {
            return;
        }
        let x = (m[3] * (at[0] - m[4]) - m[2] * (at[1] - m[5])) / det;
        let [left, _, width, height] = self.content_box(node);
        let thumb = self.part(node, THUMB);
        let size = self.size_of(&thumb, [width, height]);
        let thumb = size[0].unwrap_or(height).min(width);
        let mut share = ((x - left - thumb / 2.0) / (width - thumb).max(1.0)).clamp(0.0, 1.0);
        if self.nodes[node as usize].style.layout.direction == Direction::Rtl {
            share = 1.0 - share;
        }
        let scale = self.scale(node);
        let value = scale.near(scale.min + f64::from(share) * (scale.max - scale.min).max(0.0));
        self.user_value(node, scale.text(value));
    }

    pub fn slider_key(&mut self, node: NodeId, key: &str) -> bool {
        if !self.is_slider(node) || self.is_disabled(node) {
            return false;
        }
        let scale = self.scale(node);
        let (value, whole) = (self.slider_value(node, &scale), (scale.max - scale.min).max(0.0));
        let step = if scale.step > 0.0 { scale.step } else { whole / 100.0 };
        let sideways = if self.nodes[node as usize].style.layout.direction == Direction::Rtl { -step } else { step };
        let page = (whole / 10.0).max(step);
        let next = match key {
            "ArrowUp" => value + step,
            "ArrowDown" => value - step,
            "ArrowRight" => value + sideways,
            "ArrowLeft" => value - sideways,
            "PageUp" => value + page,
            "PageDown" => value - page,
            "Home" => scale.min,
            "End" => scale.max,
            _ => return false,
        };
        self.user_value(node, scale.text(scale.near(next)));
        self.send_change(node);
        true
    }

    /// The default action of a click on a colour field: the host lets the user choose.
    pub fn click_act(&self, node: NodeId) -> Act {
        if self.parts_of(node) == Some(Parts::Color) { Act::PickColor { node: self.public(node) } } else { Act::None }
    }

    /// What the user chose, and whether the choice is over.
    pub fn picked(&mut self, id: u32, value: &str, over: bool) {
        let node = self.node_of(id);
        if node == NONE || self.parts_of(node) != Some(Parts::Color) {
            return;
        }
        if !value.is_empty() {
            self.user_value(node, value.to_ascii_lowercase());
        }
        if over {
            self.send_change(node);
        }
    }

    // -------------------------------------------------------------- paint

    /// The style of a part. Without any rule it only inherits.
    fn part(&mut self, node: NodeId, number: u8) -> Rc<Style> {
        let own = self.nodes[node as usize].style.clone();
        self.compute(node, &own, number).unwrap_or_else(|| Rc::new(style::initial(own.text.clone(), None)))
    }

    /// Border box size where the style says one.
    fn size_of(&self, style: &Style, room: [f32; 2]) -> [Option<f32>; 2] {
        let calcs = self.calcs.borrow();
        let inner = self.edges(style, room[0]);
        let add = if style.layout.box_sizing == taffy::style::BoxSizing::ContentBox { [inner.left + inner.right, inner.top + inner.bottom] } else { [0.0; 2] };
        let one = |v: taffy::style::Dimension, room: f32, add: f32| v.maybe_resolve(room, |h, b| calcs.resolve(h, b)).map(|v| (v + add).clamp(0.0, 1.0e5));
        [one(style.layout.size.width, room[0], add[0]), one(style.layout.size.height, room[1], add[1])]
    }

    /// Padding and border together.
    pub fn edges(&self, style: &Style, room: f32) -> Rect<f32> {
        let (p, b) = (self.side_widths(&style.layout.padding, room), self.side_widths(&style.layout.border, room));
        Rect { left: p.left + b.left, right: p.right + b.right, top: p.top + b.top, bottom: p.bottom + b.bottom }
    }

    /// The parts of a progress bar take over its corners. Other parts need a mask.
    pub fn cuts_parts(&self, node: NodeId) -> bool {
        self.nodes[node as usize].style.clips && self.parts_of(node).is_some_and(|p| p != Parts::Progress)
    }

    /// Draws the parts in an item of their own, which the shape of the control cuts off if it clips.
    pub fn draw_parts(&mut self, node: NodeId, item: u32, size: [f32; 2]) {
        let Some(kind) = self.parts_of(node) else {
            if let Some(old) = self.nodes[node as usize].layout.as_deref_mut().map(|l| std::mem::take(&mut l.parts)).filter(|p| *p != 0) {
                self.host.free_item(old);
            }
            return;
        };
        let style = self.nodes[node as usize].style.clone();
        let mut parts = self.nodes[node as usize].layout.as_deref().map_or(0, |l| l.parts);
        if parts == 0 {
            parts = self.host.new_item();
            if let Some(layout) = self.nodes[node as usize].layout.as_deref_mut() {
                layout.parts = parts;
            }
        }
        let cuts = self.cuts_parts(node);
        let state = ItemState {
            parent: item,
            index: 0,
            matrix: IDENTITY,
            opacity: 1.0,
            clip: 0,
            clip_rect: [0.0; 4],
            masked: u32::from(cuts),
            scroll: [0.0; 2],
            scale: [1.0; 2],
            above: 0,
        };
        self.host.update_item(parts, &state);
        self.host.clear_item(parts);
        if !style.text.visible || size[0] <= 0.0 || size[1] <= 0.0 {
            return;
        }
        if cuts {
            self.host.mask(parts, mask::ITEM);
            self.host.draw_box(parts, &BoxPaint { fill: Rgba::WHITE, radius: radii(&style, size), ..BoxPaint::plain(size) });
            self.host.mask(parts, mask::END);
        }
        let [x, y, w, h] = self.content_rect(node, size);
        match kind {
            Parts::Range => {
                let (mut track, mut thumb) = (self.part(node, TRACK), self.part(node, THUMB));
                if let Some(accent) = style.text.accent.filter(|_| !style.plain) {
                    Rc::make_mut(&mut thumb).background = accent;
                }
                if !style.plain && track.shadows.is_empty() {
                    // The edge that browsers draw, until the page says `appearance: none`.
                    let color = Rgba { r: 0.698, g: 0.698, b: 0.698, a: 1.0 };
                    Rc::make_mut(&mut track).shadows = Rc::new([Shadow { x: 0.0, y: 0.0, blur: 0.0, spread: 1.0, color, inset: true }]);
                }
                let ([track_w, track_h], [thumb_w, thumb_h]) = (self.size_of(&track, [w, h]), self.size_of(&thumb, [w, h]));
                let (thumb_w, thumb_h) = (thumb_w.unwrap_or(h).min(w), thumb_h.unwrap_or(h));
                let (track_w, track_h) = (track_w.unwrap_or(w), track_h.unwrap_or(thumb_h));
                self.draw_part(node, parts, &track, [x, y + (h - track_h) / 2.0, track_w, track_h], size);
                let scale = self.scale(node);
                let mut share = scale.share(self.slider_value(node, &scale));
                if style.layout.direction == Direction::Rtl {
                    share = 1.0 - share;
                }
                self.draw_part(node, parts, &thumb, [x + share * (w - thumb_w), y + (h - thumb_h) / 2.0, thumb_w, thumb_h], size);
            }
            Parts::Progress => {
                let native = !style.plain;
                let [mut bar, mut value] = [BAR, VALUE].map(|number| (*self.part(node, number)).clone());
                if native {
                    // What browsers draw instead of the parts, until the page styles the element.
                    let grey = |v: f32| Rgba { r: v, g: v, b: v, a: 1.0 };
                    let px = |px: f32| Lp { px, pct: 0.0 };
                    (bar.radius, value.radius) = ([[px(4.0); 2]; 4], [[px(4.0); 2]; 4]);
                    (bar.background, value.background) = (grey(0.937), style.text.accent.unwrap_or(ACCENT));
                    bar.border_width = [1.0; 4];
                    bar.border_look = [LineLook::Solid; 4];
                    bar.border_color = [grey(0.698); 4];
                }
                let round = if style.clips { radii(&style, size) } else { [[0.0; 2]; 4] };
                let at_start = style.layout.direction != Direction::Rtl;
                let share = self.progress(node);
                for (part, full) in [(&mut bar, true), (&mut value, share.is_some_and(|s| s >= 1.0))] {
                    for (i, corner) in round.iter().enumerate() {
                        // The bar begins on the left, where the first and the last corner are.
                        if corner[0] > 0.0 && (full || at_start == (i == 0 || i == 3)) {
                            part.radius[i] = corner.map(|px| Lp { px, pct: 0.0 });
                        }
                    }
                }
                self.draw_part(node, parts, &bar, [x, y, w, h], size);
                if let Some(share) = share {
                    let left = if style.layout.direction == Direction::Rtl { x + w * (1.0 - share) } else { x };
                    self.draw_part(node, parts, &value, [left, y, w * share, h], size);
                }
            }
            Parts::Color => {
                let (wrapper, swatch) = (self.part(node, WRAPPER), self.part(node, SWATCH));
                let inner = self.edges(&wrapper, w);
                let mut swatch = (*swatch).clone();
                let hex = self.clean_value(node).and_then(|v| u32::from_str_radix(v.trim_start_matches('#'), 16).ok()).unwrap_or(0);
                let byte = |shift: u32| (hex >> shift & 255) as f32 / 255.0;
                swatch.background = Rgba { r: byte(16), g: byte(8), b: byte(0), a: 1.0 };
                let room = [x + inner.left, y + inner.top, w - inner.left - inner.right, h - inner.top - inner.bottom];
                self.draw_part(node, parts, &swatch, room, size);
            }
            Parts::File => self.draw_file(node, parts, [x, y, w, h], size),
        }
    }

    fn draw_file(&mut self, node: NodeId, item: u32, [x, y, w, h]: [f32; 4], size: [f32; 2]) {
        let own = self.nodes[node as usize].style.clone();
        let button = self.part(node, BUTTON);
        let (label, empty) = file_words(&own.text.lang);
        // Browsers show the name without its folder.
        let name = self.control_value(node).rsplit(['/', '\\']).next().unwrap_or_default().to_string();
        let name = if name.is_empty() { empty.to_string() } else { name };
        self.drop_control_text(node);
        let mut texts = Vec::new();
        for (text, style) in [(label, &button), (&name, &own)] {
            let font = self.font_of(style);
            let run: Run = run_of(text, font, style);
            let (paragraph, width) = self.host.shape(&[run]);
            self.keep_control_text(node, paragraph);
            let mut out = Vec::new();
            self.host.wrap(paragraph, f32::INFINITY, wrap::COMMIT, &mut out);
            texts.push((out.first().map_or(0, |s| s.handle), width, self.text_extent(style)));
        }
        let edges = self.edges(&button, w);
        let margin = {
            let calcs = self.calcs.borrow();
            button.layout.margin.map(|v| v.resolve_to_option(w, |h, b| calcs.resolve(h, b)).unwrap_or(0.0))
        };
        let (handle, width, (above, below, ..)) = texts[0];
        let sizes = self.size_of(&button, [w, h]);
        let (button_w, button_h) = (sizes[0].unwrap_or(width + edges.left + edges.right), sizes[1].unwrap_or(above + below + edges.top + edges.bottom));
        let middle = y + h / 2.0;
        let left = x + margin.left;
        self.draw_part(node, item, &button, [left, middle - button_h / 2.0, button_w, button_h], size);
        let baseline = |e: &Self, extent: (f32, f32, f32, f32)| e.level(node, (middle - (extent.0 + extent.1) / 2.0).round() + extent.0);
        let at = baseline(self, texts[0].2);
        self.host.draw_text(item, handle, left + (button_w - width) / 2.0, at, button.text.color.clamped());
        let left = left + button_w + margin.right;
        let (handle, _, extent) = texts[1];
        if self.host.cut(handle, (x + w - left).max(0.0), false) > 0.0 {
            let at = baseline(self, extent);
            self.host.draw_text(item, handle, left, at, own.text.color.clamped());
        }
    }

    fn draw_part(&mut self, node: NodeId, item: u32, style: &Style, [x, y, w, h]: [f32; 4], room: [f32; 2]) {
        if style.outer == Outer::None || w <= 0.0 || h <= 0.0 {
            return;
        }
        let at = [self.snap(x), self.snap(y)];
        let size = [self.snap(x + w) - at[0], self.snap(y + h) - at[1]];
        // Style sheets fill the left of a slider with the shadow of its thumb, larger than the slider itself. Its corners
        // are far outside, so that a plain rectangle does.
        let is_fill = |s: &crate::style::Shadow| !s.inset && s.blur == 0.0 && s.spread >= room[0].max(room[1]) / 2.0;
        let mut style = std::borrow::Cow::Borrowed(style);
        if style.shadows.iter().any(is_fill) {
            for s in style.shadows.iter().filter(|s| is_fill(s) && s.color.a > 0.0) {
                let from = [at[0] + s.x - s.spread, at[1] + s.y - s.spread].map(|v| v.max(0.0));
                let to: [f32; 2] = std::array::from_fn(|i| (at[i] + size[i] + [s.x, s.y][i] + s.spread).min(room[i]));
                if to[0] > from[0] && to[1] > from[1] {
                    let fill = BoxPaint { x: from[0], y: from[1], fill: s.color.clamped(), ..BoxPaint::plain([to[0] - from[0], to[1] - from[1]]) };
                    self.host.draw_box(item, &fill);
                }
            }
            let rest = style.shadows.iter().filter(|s| !is_fill(s)).cloned().collect();
            style.to_mut().shadows = rest;
        }
        self.draw_decoration(node, item, &style, at, size);
    }

    /// `:indeterminate` of a progress bar without a value.
    pub fn follow_progress(&mut self, node: NodeId) {
        if self.parts_of(node) == Some(Parts::Progress) {
            let on = self.attribute(node, "value").is_none();
            self.set_state_of(node, state::INDETERMINATE, on);
        }
    }
}
