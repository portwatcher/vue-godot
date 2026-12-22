//! Inline `<svg>`: writes the subtree with its computed paint as one document that the host turns into a picture.

use crate::dom::{NodeId, NONE};
use crate::engine::{flag, Engine};
use crate::style::Outer;
use crate::value::{color, tokenize, Rgba, Tok, Units};
use std::fmt::Write;
use std::rc::Rc;

/// What CSS says about the paint of a shape. Attributes count where CSS is silent.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Ink {
    pub fill: Option<Paint>,
    pub stroke: Option<Paint>,
    pub stroke_width: Option<f32>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Paint {
    None,
    Color(Rgba),
    /// `url(#id)`.
    Server(Rc<str>),
}

impl Paint {
    pub fn parse(toks: &[Tok], current: Rgba, u: &Units) -> Option<Paint> {
        match toks.first()? {
            Tok::Ident(name) if &**name == "none" => Some(Paint::None),
            Tok::Func(name, args) if &**name == "url" => match args.first()? {
                Tok::Str(text) => Some(Paint::Server(text.clone())),
                _ => None,
            },
            tok => color(tok, current, u).map(Paint::Color),
        }
    }
}

/// The largest side of a picture in texels.
const MOST_TEXELS: f32 = 2048.0;

/// Attributes of `<svg>` that the box has already used.
const OF_THE_BOX: [&str; 7] = ["width", "height", "viewBox", "preserveAspectRatio", "xmlns", "x", "y"];

pub struct Drawing {
    pub markup: String,
    pub rect: [f32; 4],
    /// The only colour of the drawing, which is white in the markup.
    pub tone: Option<Rgba>,
}

struct Writer {
    out: String,
    colors: Vec<Rgba>,
    /// Something has a colour that is not known here.
    foreign: bool,
    white: bool,
}

impl Writer {
    fn paint(&mut self, name: &str, paint: &Paint, sees_alpha: bool) {
        match paint {
            Paint::None => _ = write!(self.out, " {name}=\"none\""),
            Paint::Server(address) => {
                self.foreign = true;
                self.out.push(' ');
                self.out.push_str(name);
                self.out.push_str("=\"url(");
                escape(&mut self.out, address);
                self.out.push_str(")\"");
            }
            Paint::Color(color) => {
                if !self.colors.contains(color) {
                    self.colors.push(*color);
                }
                let c = if self.white { Rgba::WHITE } else { color.clamped() };
                let [r, g, b] = [c.r, c.g, c.b].map(|v| (v * 255.0).round() as u8);
                _ = write!(self.out, " {name}=\"#{r:02x}{g:02x}{b:02x}\"");
                if c.a < 1.0 && sees_alpha {
                    _ = write!(self.out, " {}-opacity=\"{}\"", name.trim_end_matches("-color"), c.a);
                }
            }
        }
    }
}

fn escape(out: &mut String, text: &str) {
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '"' => out.push_str("&quot;"),
            c => out.push(c),
        }
    }
}

fn numbers(text: &str) -> Vec<f32> {
    text.split([' ', ',', '\n', '\t']).filter(|v| !v.is_empty()).filter_map(|v| v.parse().ok()).collect()
}

impl Engine {
    pub fn is_drawing(&self, node: NodeId) -> bool {
        self.nodes[node as usize].element.as_ref().is_some_and(|e| e.tag == self.names.svg)
    }

    /// The outermost `<svg>` that a shape is a part of.
    fn drawing_of(&self, node: NodeId) -> NodeId {
        let (mut up, mut found) = (node, NONE);
        while up != NONE {
            if self.is_drawing(up) {
                found = up;
            }
            up = self.nodes[up as usize].parent;
        }
        found
    }

    /// A node changed that can be a part of a drawing.
    pub fn redraw_drawing(&mut self, node: NodeId) {
        if self.nodes[node as usize].layout.is_none() || self.nodes[node as usize].flags & flag::REPLACED != 0 {
            let drawing = self.drawing_of(node);
            if drawing != NONE {
                self.redraw(drawing);
            }
        }
    }

    /// x, y, width and height of the `viewBox`.
    pub fn view_box(&self, node: NodeId) -> Option<[f32; 4]> {
        let list = numbers(&self.attribute(node, "viewBox")?);
        <[f32; 4]>::try_from(list).ok().filter(|b| b[2] > 0.0 && b[3] > 0.0)
    }

    pub fn drawing(&self, node: NodeId, [x, y, w, h]: [f32; 4]) -> Option<Drawing> {
        if w <= 0.0 || h <= 0.0 || self.nodes[node as usize].children.is_empty() {
            return None;
        }
        let ratio = self.pixel_ratio;
        let view = self.view_box(node).unwrap_or([0.0, 0.0, w, h]);
        let fit = self.attribute(node, "preserveAspectRatio").unwrap_or_else(|| "xMidYMid".into());
        let (mut across, mut down) = (w / view[2], h / view[3]);
        if !fit.contains("none") {
            across = across.min(down);
            down = across;
        }
        let free = [w - view[2] * across, h - view[3] * down];
        let part = |low: &str, high: &str| if fit.contains(low) { 0.0 } else if fit.contains(high) { 1.0 } else { 0.5 };
        let left = self.snap(x + free[0] * part("xMin", "xMax"));
        let top = self.snap(y + free[1] * part("YMin", "YMax"));
        // Whole texels: the picture can show up to one more on the right and at the bottom.
        let shrink = (MOST_TEXELS / (view[2] * across * ratio).max(view[3] * down * ratio)).min(1.0);
        let scale = [across * ratio * shrink, down * ratio * shrink];
        let texels = [(view[2] * scale[0] - 0.01).ceil().max(1.0), (view[3] * scale[1] - 0.01).ceil().max(1.0)];

        let mut writer = Writer { out: String::new(), colors: Vec::new(), foreign: false, white: false };
        self.write_drawing(&mut writer, node, view, texels, scale);
        let tone = (writer.colors.len() == 1 && !writer.foreign).then(|| writer.colors[0]);
        if tone.is_some() {
            writer.out.clear();
            writer.white = true;
            self.write_drawing(&mut writer, node, view, texels, scale);
        }
        let unit = 1.0 / (ratio * shrink);
        Some(Drawing { markup: writer.out, rect: [left, top, texels[0] * unit, texels[1] * unit], tone })
    }

    fn write_drawing(&self, writer: &mut Writer, node: NodeId, view: [f32; 4], texels: [f32; 2], scale: [f32; 2]) {
        writer.out.push_str("<svg xmlns=\"http://www.w3.org/2000/svg\" xmlns:xlink=\"http://www.w3.org/1999/xlink\"");
        _ = write!(writer.out, " width=\"{}\" height=\"{}\" viewBox=\"0 0 {0} {1}\"><g", texels[0], texels[1]);
        _ = write!(writer.out, " transform=\"matrix({} 0 0 {} {} {})\"", scale[0], scale[1], -view[0] * scale[0], -view[1] * scale[1]);
        let style = &self.nodes[node as usize].style;
        let said = style.ink.as_deref().is_some_and(|i| i.fill.is_some()) || self.attribute(node, "fill").is_some();
        if !said {
            writer.paint("fill", &Paint::Color(Rgba::BLACK), true);
        }
        self.write_attributes(writer, node, true);
        writer.out.push('>');
        for child in &self.nodes[node as usize].children {
            self.write_shape(writer, *child);
        }
        writer.out.push_str("</g></svg>");
    }

    fn write_shape(&self, writer: &mut Writer, node: NodeId) {
        let slot = &self.nodes[node as usize];
        let Some(element) = slot.element.as_deref().filter(|_| slot.style.outer != Outer::None) else { return };
        let tag = self.atoms.name(element.tag);
        if matches!(&**tag, "title" | "desc" | "text" | "style" | "script" | "foreignObject" | "image") || !tag.bytes().all(|b| b.is_ascii_alphanumeric()) {
            return;
        }
        writer.out.push('<');
        writer.out.push_str(tag);
        self.write_attributes(writer, node, false);
        writer.out.push('>');
        for child in &slot.children {
            self.write_shape(writer, *child);
        }
        writer.out.push_str("</");
        writer.out.push_str(tag);
        writer.out.push('>');
    }

    fn write_attributes(&self, writer: &mut Writer, node: NodeId, is_root: bool) {
        let slot = &self.nodes[node as usize];
        let Some(element) = slot.element.as_deref() else { return };
        let style = &slot.style;
        let units = Units { em: style.text.size, rem: self.rem, lh: style.text.size * 1.2, vw: self.env.width, vh: self.env.height };
        let ink = style.ink.as_deref().cloned().unwrap_or_default();
        for (name, value) in &element.attrs {
            let name = self.atoms.name(*name);
            let from_css = match &**name {
                "fill" => ink.fill.is_some(),
                "stroke" => ink.stroke.is_some(),
                "stroke-width" => ink.stroke_width.is_some(),
                "opacity" => style.opacity != 1.0,
                "class" | "style" | "role" | "tabindex" | "focusable" | "lang" => true,
                name => name.starts_with("aria-") || name.starts_with("data-") || name.starts_with("on"),
            };
            let known = name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b':' | b'_'));
            if from_css || !known || (is_root && OF_THE_BOX.contains(&&**name)) {
                continue;
            }
            if matches!(&**name, "fill" | "stroke" | "stop-color") {
                if &**value == "inherit" {
                    continue;
                }
                if let Some(paint) = Paint::parse(&tokenize(value), style.text.color, &units) {
                    let has_own = self.attribute(node, &format!("{}-opacity", name.trim_end_matches("-color"))).is_some();
                    // A gradient is never one flat colour.
                    writer.foreign |= &**name == "stop-color";
                    writer.paint(name, &paint, !has_own);
                    continue;
                }
                writer.foreign = true;
            }
            writer.out.push(' ');
            writer.out.push_str(name);
            writer.out.push_str("=\"");
            escape(&mut writer.out, value);
            writer.out.push('"');
        }
        for (name, paint) in [("fill", &ink.fill), ("stroke", &ink.stroke)] {
            if let Some(paint) = paint {
                writer.paint(name, paint, true);
            }
        }
        if let Some(width) = ink.stroke_width {
            _ = write!(writer.out, " stroke-width=\"{width}\"");
        }
        if style.opacity != 1.0 && !is_root {
            _ = write!(writer.out, " opacity=\"{}\"", style.opacity);
        }
    }
}
