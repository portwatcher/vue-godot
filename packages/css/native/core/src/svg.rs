//! SVG documents in `url("data:image/svg+xml,…")`: a small reader, the sizes for CSS, and the SMIL animations that loading
//! signs use. The host turns the text for one moment into a picture.

use crate::motion::Easing;
use std::cell::RefCell;
use std::collections::HashMap;
use std::fmt::Write;
use std::rc::Rc;

#[derive(Debug, Clone, PartialEq, Default)]
struct Tag {
    name: String,
    attributes: Vec<(String, String)>,
    children: Vec<Child>,
}

#[derive(Debug, Clone, PartialEq)]
enum Child {
    Tag(Tag),
    /// Still escaped, as it was read.
    Text(String),
    Animation(Animation),
}

#[derive(Debug, Clone, PartialEq)]
struct Animation {
    attribute: String,
    /// `rotate`, `scale` and so on for `animateTransform`.
    transform: Option<String>,
    values: Vec<String>,
    times: Vec<f32>,
    curves: Vec<Easing>,
    discrete: bool,
    /// In seconds.
    begin: f32,
    duration: f32,
    count: f32,
    freeze: bool,
}

#[derive(Debug)]
pub struct Svg {
    /// The address that it came from.
    source: Box<str>,
    root: Tag,
    /// `width` and `height` in pixels.
    pub size: [Option<f32>; 2],
    view: Option<[f32; 4]>,
    pub moves: bool,
}

impl PartialEq for Svg {
    fn eq(&self, other: &Svg) -> bool {
        std::ptr::eq(self, other) || self.source == other.source
    }
}

thread_local! {
    /// Documents by address: every element with the same rule asks again.
    static KNOWN: RefCell<HashMap<Rc<str>, Option<Rc<Svg>>>> = RefCell::default();
}
const MOST_KNOWN: usize = 256;

/// The document of an address, read once. Nothing for an address that is not an SVG document inside of the text.
pub fn from_address(url: &Rc<str>) -> Option<Rc<Svg>> {
    KNOWN.with_borrow_mut(|known| {
        if let Some(found) = known.get(url) {
            return found.clone();
        }
        if known.len() >= MOST_KNOWN {
            known.clear();
        }
        let svg = Svg::from_url(url).map(Rc::new);
        known.insert(url.clone(), svg.clone());
        svg
    })
}

/// Deeper documents are cut off.
const DEEPEST: usize = 64;

impl Tag {
    fn get(&self, name: &str) -> Option<&str> {
        self.attributes.iter().find(|(n, _)| n == name).map(|(_, v)| v.as_str())
    }
}

/// Numbers with anything between them, as in `viewBox`, `values` and `points`.
pub fn numbers(text: &str) -> Vec<f32> {
    text.split([' ', ',', '\n', '\t']).filter(|v| !v.is_empty()).filter_map(|v| v.parse().ok()).filter(|v: &f32| v.is_finite()).collect()
}

/// How a view box lies in a box of `size`: the scale of each axis and the offset.
pub fn fit(view: [f32; 4], aspect: &str, size: [f32; 2]) -> ([f32; 2], [f32; 2]) {
    let (mut across, mut down) = (size[0] / view[2], size[1] / view[3]);
    if !aspect.contains("none") {
        across = if aspect.contains("slice") { across.max(down) } else { across.min(down) };
        down = across;
    }
    let part = |low: &str, high: &str| if aspect.contains(low) { 0.0 } else if aspect.contains(high) { 1.0 } else { 0.5 };
    let offset = [(size[0] - view[2] * across) * part("xMin", "xMax"), (size[1] - view[3] * down) * part("YMin", "YMax")];
    ([across, down], offset)
}

struct Reader<'a> {
    text: &'a str,
}

impl<'a> Reader<'a> {
    fn until(&mut self, end: &str) -> &'a str {
        let (part, rest) = self.text.split_once(end).unwrap_or((self.text, ""));
        self.text = rest;
        part
    }

    fn name(&mut self) -> &'a str {
        let end = self.text.find(|c: char| c.is_whitespace() || matches!(c, '>' | '/' | '=')).unwrap_or(self.text.len());
        let (name, rest) = self.text.split_at(end);
        self.text = rest;
        name
    }

    /// Reads an element. The text starts after its `<`.
    fn tag(&mut self, depth: usize) -> Option<Tag> {
        let mut tag = Tag { name: self.name().into(), ..Tag::default() };
        loop {
            self.text = self.text.trim_start();
            if let Some(rest) = self.text.strip_prefix("/>") {
                self.text = rest;
                return Some(tag);
            }
            if let Some(rest) = self.text.strip_prefix('>') {
                self.text = rest;
                break;
            }
            let name = self.name();
            if name.is_empty() {
                return None;
            }
            self.text = self.text.trim_start();
            let value = if let Some(rest) = self.text.strip_prefix('=') {
                let rest = rest.trim_start();
                let quote = rest.chars().next().filter(|c| matches!(c, '"' | '\''))?;
                self.text = &rest[1..];
                self.until(if quote == '"' { "\"" } else { "'" })
            } else {
                ""
            };
            tag.attributes.push((name.into(), value.into()));
        }
        loop {
            let text = self.until("<");
            if !text.trim().is_empty() {
                tag.children.push(Child::Text(text.into()));
            }
            if self.text.is_empty() {
                return Some(tag);
            }
            if self.text.starts_with('/') {
                self.until(">");
                return Some(tag);
            }
            if self.text.starts_with("!--") {
                self.until("-->");
            } else if self.text.starts_with(['!', '?']) {
                self.until(">");
            } else if depth >= DEEPEST {
                return None;
            } else {
                let child = self.tag(depth + 1)?;
                tag.children.push(match Animation::read(&child) {
                    Some(animation) => Child::Animation(animation),
                    None if child.name.starts_with("animate") || child.name == "set" => continue,
                    None => Child::Tag(child),
                });
            }
        }
    }
}

fn seconds(text: &str) -> Option<f32> {
    let text = text.trim();
    let (number, unit) = match text.strip_suffix("ms") {
        Some(number) => (number, 0.001),
        None => (text.strip_suffix('s').unwrap_or(text), 1.0),
    };
    number.parse::<f32>().ok().filter(|v| v.is_finite()).map(|v| v * unit)
}

impl Animation {
    fn read(tag: &Tag) -> Option<Animation> {
        if !matches!(tag.name.as_str(), "animate" | "animateTransform") {
            return None;
        }
        let duration = seconds(tag.get("dur")?).filter(|v| *v > 0.0)?;
        let values: Vec<String> = match tag.get("values") {
            Some(list) => list.split(';').map(|v| v.trim().to_string()).filter(|v| !v.is_empty()).collect(),
            None => vec![tag.get("from")?.into(), tag.get("to")?.into()],
        };
        let last = values.len().checked_sub(1)?;
        let discrete = tag.get("calcMode") == Some("discrete");
        let parts = if discrete { values.len() } else { last.max(1) };
        let list = |name: &str| -> Vec<f32> { tag.get(name).map(|v| v.split(';').filter_map(|n| n.trim().parse().ok()).collect()).unwrap_or_default() };
        let mut times = list("keyTimes");
        if times.len() != values.len() || times.windows(2).any(|t| t[0] > t[1]) {
            times = (0..values.len()).map(|i| i as f32 / parts as f32).collect();
        }
        let curves = if tag.get("calcMode") == Some("spline") {
            let one = |v: &str| <[f32; 4]>::try_from(numbers(v)).ok().map(|[a, b, c, d]| Easing::Bezier([a, b, c, d]));
            tag.get("keySplines").and_then(|v| v.split(';').filter(|v| !v.trim().is_empty()).map(one).collect()).unwrap_or_default()
        } else {
            Vec::new()
        };
        Some(Animation {
            attribute: tag.get("attributeName").unwrap_or("transform").into(),
            transform: (tag.name == "animateTransform").then(|| tag.get("type").unwrap_or("translate").into()),
            values,
            times,
            curves,
            discrete,
            // A begin that waits for another animation counts as the start of the document.
            begin: tag.get("begin").and_then(|v| seconds(v.split(';').next()?)).unwrap_or(0.0),
            duration,
            count: match tag.get("repeatCount") {
                Some("indefinite") => f32::INFINITY,
                Some(n) => n.parse().unwrap_or(1.0),
                None => 1.0,
            },
            freeze: tag.get("fill") == Some("freeze"),
        })
    }

    /// The value at a time in seconds, or nothing when the attribute keeps its own.
    fn at(&self, now: f64) -> Option<String> {
        let turns = (now - f64::from(self.begin)) / f64::from(self.duration);
        if turns < 0.0 {
            return None;
        }
        let t = if turns >= f64::from(self.count) {
            if !self.freeze {
                return None;
            }
            1.0
        } else {
            turns.fract() as f32
        };
        let index = self.times.iter().rposition(|at| *at <= t).unwrap_or(0);
        let (from, to) = (&self.values[index], self.values.get(index + 1));
        let mixed = match to {
            Some(to) if !self.discrete => {
                let length = self.times[index + 1] - self.times[index];
                let part = if length > 0.0 { ((t - self.times[index]) / length).clamp(0.0, 1.0) } else { 1.0 };
                let part = self.curves.get(index).map_or(part, |c| c.at(part));
                let (a, b) = (numbers(from), numbers(to));
                if !a.is_empty() && a.len() == b.len() {
                    a.iter().zip(b).map(|(a, b)| (a + (b - a) * part).to_string()).collect::<Vec<_>>().join(" ")
                } else if part < 0.5 {
                    from.clone()
                } else {
                    to.clone()
                }
            }
            _ => from.clone(),
        };
        Some(match &self.transform {
            Some(kind) => format!("{kind}({mixed})"),
            None => mixed,
        })
    }
}

fn percent_decoded(text: &str) -> String {
    let bytes = text.as_bytes();
    let hex = |at: usize| bytes.get(at).and_then(|b| (*b as char).to_digit(16)).map(|v| v as u8);
    let (mut out, mut at) = (Vec::with_capacity(bytes.len()), 0);
    while at < bytes.len() {
        match (bytes[at], hex(at + 1), hex(at + 2)) {
            (b'%', Some(high), Some(low)) => {
                out.push(high * 16 + low);
                at += 3;
            }
            (byte, ..) => {
                out.push(byte);
                at += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn base64_decoded(text: &str) -> String {
    let (mut out, mut held, mut bits) = (Vec::new(), 0u32, 0);
    for byte in text.bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => continue,
        };
        held = held << 6 | u32::from(value);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((held >> bits) as u8);
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

impl Svg {
    /// Reads `data:image/svg+xml…`. Nothing for any other address, and for documents with filters, which the host cannot draw.
    pub fn from_url(url: &str) -> Option<Svg> {
        let rest = url.trim().strip_prefix("data:image/svg+xml")?;
        let (kind, data) = rest.split_once(',')?;
        let data = percent_decoded(data);
        let svg = Svg::parse(&if kind.ends_with(";base64") { base64_decoded(&data) } else { data })?;
        Some(Svg { source: url.into(), ..svg })
    }

    pub fn parse(text: &str) -> Option<Svg> {
        if text.contains("<filter") {
            return None;
        }
        let mut reader = Reader { text: &text[text.find("<svg")? + 1..] };
        let root = reader.tag(0)?;
        let length = |name: &str| root.get(name).and_then(|v| v.trim_end_matches("px").parse::<f32>().ok()).filter(|v| v.is_finite() && *v > 0.0);
        let size = [length("width"), length("height")];
        let view = root.get("viewBox").and_then(|v| <[f32; 4]>::try_from(numbers(v)).ok()).filter(|b| b[2] > 0.0 && b[3] > 0.0);
        fn moves(tag: &Tag) -> bool {
            tag.children.iter().any(|c| match c {
                Child::Tag(tag) => moves(tag),
                Child::Text(_) => false,
                Child::Animation(_) => true,
            })
        }
        let moves = moves(&root);
        Some(Svg { source: Box::default(), root, size, view, moves })
    }

    /// Width divided by height.
    pub fn ratio(&self) -> Option<f32> {
        match (self.size, self.view) {
            ([Some(w), Some(h)], _) => Some(w / h),
            (_, Some(view)) => Some(view[2] / view[3]),
            _ => None,
        }
    }

    /// The document in `size` CSS pixels, at a time in seconds: only the part `[x, y, w, h]` of it, with `texels` for each pixel.
    pub fn markup(&self, size: [f32; 2], part: [f32; 4], texels: f32, now: f64) -> String {
        let whole = [part[2], part[3]].map(|v| (v * texels - 0.01).ceil().max(1.0));
        let view = self.view.unwrap_or([0.0, 0.0, self.size[0].unwrap_or(size[0]), self.size[1].unwrap_or(size[1])]);
        let aspect = if self.view.is_some() { self.root.get("preserveAspectRatio").unwrap_or("") } else { "none" };
        let (scale, offset) = fit(view, aspect, size);
        let scale = scale.map(|v| v * texels);
        let mut out = String::from("<svg xmlns=\"http://www.w3.org/2000/svg\" xmlns:xlink=\"http://www.w3.org/1999/xlink\"");
        _ = write!(out, " width=\"{}\" height=\"{}\" viewBox=\"0 0 {0} {1}\"><g", whole[0], whole[1]);
        _ = write!(out, " transform=\"matrix({} 0 0 {} {} {})\"", scale[0], scale[1], (offset[0] - part[0]) * texels - view[0] * scale[0], (offset[1] - part[1]) * texels - view[1] * scale[1]);
        const OF_THE_BOX: [&str; 8] = ["width", "height", "viewBox", "preserveAspectRatio", "x", "y", "id", "transform"];
        write_attributes(&mut out, &self.root, now, &|name| OF_THE_BOX.contains(&name) || name.starts_with("xmlns"));
        out.push('>');
        write_children(&mut out, &self.root, now);
        out.push_str("</g></svg>");
        out
    }
}

fn write_attributes(out: &mut String, tag: &Tag, now: f64, skip: &dyn Fn(&str) -> bool) {
    let mut moved: Vec<(&str, String)> = Vec::new();
    for child in &tag.children {
        if let Child::Animation(animation) = child {
            if let Some(value) = animation.at(now) {
                moved.retain(|(name, _)| *name != animation.attribute);
                moved.push((&animation.attribute, value));
            }
        }
    }
    let own = tag.attributes.iter().filter(|(name, _)| !moved.iter().any(|(n, _)| n == name)).map(|(n, v)| (n.as_str(), v.as_str()));
    for (name, value) in own.chain(moved.iter().map(|(n, v)| (*n, v.as_str()))).filter(|(name, _)| !skip(name)) {
        let quote = if value.contains('"') { '\'' } else { '"' };
        _ = write!(out, " {name}={quote}{value}{quote}");
    }
}

fn write_children(out: &mut String, tag: &Tag, now: f64) {
    for child in &tag.children {
        match child {
            Child::Tag(child) => {
                _ = write!(out, "<{}", child.name);
                write_attributes(out, child, now, &|_| false);
                out.push('>');
                write_children(out, child, now);
                _ = write!(out, "</{}>", child.name);
            }
            Child::Text(text) => out.push_str(text),
            Child::Animation(_) => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_data_address_and_writes_it_for_a_size() {
        let svg = Svg::from_url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 160 12' preserveAspectRatio='none'%3E%3C!-- a --%3E%3Cpath d='M3 8 Q40 2' fill='none'/%3E%3C/svg%3E").unwrap();
        assert_eq!((svg.size, svg.ratio(), svg.moves), ([None; 2], Some(160.0 / 12.0), false));
        let text = svg.markup([80.0, 12.0], [0.0, 0.0, 80.0, 12.0], 2.0, 0.0);
        assert!(text.contains("width=\"160\" height=\"24\"") && text.contains("matrix(1 0 0 2 0 0)"), "{text}");
        assert!(text.ends_with("<path d=\"M3 8 Q40 2\" fill=\"none\"></path></g></svg>"), "{text}");
        let base = Svg::from_url("data:image/svg+xml;base64,PHN2ZyB3aWR0aD0nMicgaGVpZ2h0PSc0Jy8+").unwrap();
        assert_eq!((base.size, base.ratio()), ([Some(2.0), Some(4.0)], Some(0.5)));
        for broken in ["", "data:image/png;base64,AAAA", "data:image/svg+xml,", "data:image/svg+xml,<svg", "data:image/svg+xml,<svg a=b", "data:image/svg+xml,<svg><filter/></svg>"] {
            assert!(Svg::from_url(broken).is_none(), "{broken}");
        }
        assert!(Svg::parse(&"<svg>".repeat(100_000)).is_none());
    }

    #[test]
    fn attributes_move_with_the_time() {
        let svg = Svg::parse(
            "<svg viewBox='0 0 24 24'><circle r='1'><animateTransform attributeName='transform' type='rotate' from='0 12 12' to='360 12 12' dur='2s' repeatCount='indefinite'/>\
             <animate attributeName='r' values='1;3;3' keyTimes='0;0.5;1' dur='1s' begin='1s'/><animate attributeName='opacity' values='a;b' dur='1s' calcMode='discrete' fill='freeze'/></circle></svg>",
        )
        .unwrap();
        assert!(svg.moves);
        let at = |now: f64| svg.markup([24.0; 2], [0.0, 0.0, 24.0, 24.0], 1.0, now);
        assert!(at(0.5).contains("transform=\"rotate(90 12 12)\"") && at(0.5).contains("r=\"1\""), "{}", at(0.5));
        assert!(at(1.25).contains("r=\"2\"") && at(1.25).contains("opacity=\"b\""), "{}", at(1.25));
        assert!(at(3.0).contains("r=\"1\"") && at(3.0).contains("rotate(180 12 12)"), "{}", at(3.0));
    }
}
