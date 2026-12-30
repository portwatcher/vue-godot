//! Layers of backgrounds and masks: gradients and SVG documents, where they lie, and what shows them.

use crate::style::{position, small, word, Lp};
use crate::svg::{self, Svg};
use crate::value::*;
use crate::vector::MOST_TEXELS;
use std::rc::Rc;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Direction {
    /// Degrees clockwise from "to top".
    Angle(f32),
    /// `to right top` and the like: -1, 0 or 1 for each axis.
    Corner(f32, f32),
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Extent { ClosestSide, FarthestSide, ClosestCorner, FarthestCorner }

#[derive(Debug, Clone, PartialEq)]
pub enum Shape {
    Linear(Direction),
    Radial { circle: bool, extent: Extent, size: Option<(Lp, Lp)>, at: (Lp, Lp) },
    Conic { from: f32, at: (Lp, Lp) },
}

#[derive(Debug, Clone, PartialEq)]
pub struct Stop {
    pub color: Rgba,
    /// A length along the line, or for a conic gradient a percentage of the turn.
    pub at: Option<Lp>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Gradient {
    pub shape: Shape,
    pub stops: Vec<Stop>,
    pub repeating: bool,
    /// Mix in Oklab instead of sRGB.
    pub oklab: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Image {
    Gradient(Gradient),
    Svg(Rc<Svg>),
    /// A picture that the host loads from this address.
    File(Rc<str>),
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub enum LayerSize { #[default] Auto, Cover, Contain, Sides(Option<Lp>, Option<Lp>) }

/// The lists repeat when there are more images than values.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Layers {
    /// `None` is a layer that shows nothing.
    pub images: Vec<Option<Image>>,
    pub positions: Vec<(Lp, Lp)>,
    pub sizes: Vec<LayerSize>,
    pub repeats: Vec<[bool; 2]>,
    /// `background-clip: text`.
    pub text_only: bool,
    /// `mask-composite: intersect`.
    pub intersect: bool,
}

impl Layers {
    /// The only layer, if there is one.
    pub fn single(&self) -> Option<&Image> {
        if let [Some(image)] = &self.images[..] { Some(image) } else { None }
    }

    /// Whether these layers, used as a mask, can hide something.
    pub fn masks(&self) -> bool {
        self.images.iter().any(|i| i.as_ref().is_none_or(|i| !self.skips(i)))
    }

    /// A layer that is opaque everywhere changes nothing in an intersection.
    fn skips(&self, image: &Image) -> bool {
        self.intersect && matches!(image, Image::Gradient(g) if g.stops.iter().all(|s| s.color.a >= 1.0))
    }

    pub fn shows(&self) -> bool {
        self.images.iter().any(Option::is_some)
    }

    /// The addresses of pictures that the host loads, each with its size in the box.
    pub fn files(&self) -> impl Iterator<Item = (&Rc<str>, LayerSize)> {
        self.images.iter().enumerate().filter_map(|(index, image)| match image {
            Some(Image::File(url)) => Some((url, pick(&self.sizes, index, LayerSize::Auto))),
            _ => None,
        })
    }

    /// Masks are only gradients and SVG documents.
    pub fn without_files(mut self) -> Layers {
        for image in &mut self.images {
            image.take_if(|i| matches!(i, Image::File(_)));
        }
        self
    }
}

// ---------------------------------------------------------------- values

/// The engine draws SVG documents inside of the address by itself.
fn document(args: &[Tok]) -> Option<Image> {
    let Some(Tok::Str(url)) = args.first() else { return None };
    svg::from_address(url).map(Image::Svg).or_else(|| (!url.is_empty() && !url.starts_with('#')).then(|| Image::File(url.clone())))
}

pub fn images(toks: &[Tok], current: Rgba, u: &Units) -> Option<Vec<Option<Image>>> {
    split_commas(toks)
        .map(|layer| match layer {
            [Tok::Func(name, args)] if name.contains("gradient") => gradient(name, args, current, u).map(|g| Some(Image::Gradient(g))),
            [Tok::Func(name, args)] if &**name == "url" => Some(document(args)),
            [Tok::Func(..)] => Some(None),
            [tok] if word(Some(tok)) == "none" => Some(None),
            _ => None,
        })
        .collect()
}

pub fn positions(toks: &[Tok], u: &Units) -> Option<Vec<(Lp, Lp)>> {
    split_commas(toks).map(|layer| position(layer, u)).collect()
}

pub fn sizes(toks: &[Tok], u: &Units) -> Option<Vec<LayerSize>> {
    let side = |tok: &Tok| if word(Some(tok)) == "auto" { Some(None) } else { small(tok, u).map(Some) };
    split_commas(toks)
        .map(|layer| match layer {
            [tok] if word(Some(tok)) == "cover" => Some(LayerSize::Cover),
            [tok] if word(Some(tok)) == "contain" => Some(LayerSize::Contain),
            [tok] if word(Some(tok)) == "auto" => Some(LayerSize::Auto),
            [a] => Some(LayerSize::Sides(side(a)?, None)),
            [a, b] => Some(LayerSize::Sides(side(a)?, side(b)?)),
            _ => None,
        })
        .collect()
}

pub fn repeats(toks: &[Tok]) -> Option<Vec<[bool; 2]>> {
    let one = |tok: &Tok| match word(Some(tok)) {
        "repeat" | "round" | "space" => Some(true),
        "no-repeat" => Some(false),
        _ => None,
    };
    split_commas(toks)
        .map(|layer| match layer {
            [tok] if word(Some(tok)) == "repeat-x" => Some([true, false]),
            [tok] if word(Some(tok)) == "repeat-y" => Some([false, true]),
            [a] => one(a).map(|v| [v; 2]),
            [a, b] => Some([one(a)?, one(b)?]),
            _ => None,
        })
        .collect()
}

/// `background` without its colour: image, position, `/` size and repeat of each layer.
pub fn shorthand(toks: &[Tok], current: Rgba, u: &Units) -> Layers {
    let mut out = Layers::default();
    for layer in split_commas(toks) {
        let mut image = None;
        let (mut place, mut size, mut repeat): (Vec<Tok>, Vec<Tok>, Vec<Tok>) = Default::default();
        let mut after_slash = false;
        for tok in layer {
            match tok {
                Tok::Slash => after_slash = true,
                Tok::Func(name, args) if name.contains("gradient") => image = gradient(name, args, current, u).map(Image::Gradient),
                Tok::Func(name, args) if &**name == "url" => image = document(args),
                Tok::Ident(name) if name.contains("repeat") => repeat.push(tok.clone()),
                _ if after_slash && (small(tok, u).is_some() || matches!(word(Some(tok)), "auto" | "cover" | "contain")) => size.push(tok.clone()),
                _ if small(tok, u).is_some() || matches!(word(Some(tok)), "left" | "right" | "top" | "bottom" | "center") => place.push(tok.clone()),
                _ => {}
            }
        }
        out.images.push(image);
        out.positions.push(position(&place, u).unwrap_or_default());
        out.sizes.push(sizes(&size, u).and_then(|s| s.first().copied()).unwrap_or(LayerSize::Auto));
        out.repeats.push(repeats(&repeat).and_then(|r| r.first().copied()).unwrap_or([true; 2]));
    }
    out
}

/// Colours in these forms mix in sRGB unless the gradient says something else.
fn is_legacy(tok: &Tok) -> bool {
    match tok {
        Tok::Func(name, _) => matches!(&**name, "rgb" | "rgba" | "hsl" | "hsla" | "hwb"),
        _ => true,
    }
}

fn gradient(name: &str, args: &[Tok], current: Rgba, u: &Units) -> Option<Gradient> {
    let repeating = name.starts_with("repeating-");
    let kind = name.trim_start_matches("repeating-");
    let mut parts: Vec<&[Tok]> = split_commas(args).collect();
    let mut head: &[Tok] = parts.first()?;
    let has_head = head.first().is_some_and(|t| color(t, current, u).is_none());
    if has_head {
        parts.remove(0);
    } else {
        head = &[];
    }
    // `in <space>` can stand before or after the rest.
    let mut space = None;
    let mut rest: Vec<Tok> = Vec::new();
    let mut words = head.iter();
    while let Some(tok) = words.next() {
        if word(Some(tok)) == "in" {
            space = Some(word(words.next()) != "srgb");
        } else if !matches!(word(Some(tok)), "longer" | "shorter" | "increasing" | "decreasing" | "hue") {
            rest.push(tok.clone());
        }
    }
    let at_word = rest.iter().position(|t| word(Some(t)) == "at");
    let at = match at_word {
        Some(index) => position(&rest[index + 1..], u)?,
        None => (Lp { px: 0.0, pct: 50.0 }, Lp { px: 0.0, pct: 50.0 }),
    };
    let before = &rest[..at_word.unwrap_or(rest.len())];
    let shape = match kind {
        "linear-gradient" => Shape::Linear(match before {
            [] => Direction::Angle(180.0),
            [to, sides @ ..] if word(Some(to)) == "to" => {
                let (mut x, mut y) = (0.0, 0.0);
                for side in sides {
                    match word(Some(side)) {
                        "left" => x = -1.0,
                        "right" => x = 1.0,
                        "top" => y = -1.0,
                        "bottom" => y = 1.0,
                        _ => return None,
                    }
                }
                Direction::Corner(x, y)
            }
            [angle] => Direction::Angle(number(angle, u)?),
            _ => return None,
        }),
        "radial-gradient" => {
            let (mut circle, mut extent, mut lengths) = (None, Extent::FarthestCorner, Vec::new());
            for tok in before {
                match word(Some(tok)) {
                    "circle" => circle = Some(true),
                    "ellipse" => circle = Some(false),
                    "closest-side" => extent = Extent::ClosestSide,
                    "farthest-side" => extent = Extent::FarthestSide,
                    "closest-corner" => extent = Extent::ClosestCorner,
                    "farthest-corner" => extent = Extent::FarthestCorner,
                    _ => lengths.push(small(tok, u)?),
                }
            }
            let size = lengths.first().map(|a| (*a, *lengths.get(1).unwrap_or(a)));
            Shape::Radial { circle: circle.unwrap_or(lengths.len() == 1), extent, size, at }
        }
        "conic-gradient" => {
            let from = match before {
                [] => 0.0,
                [from, angle] if word(Some(from)) == "from" => number(angle, u)?,
                _ => return None,
            };
            Shape::Conic { from, at }
        }
        _ => return None,
    };
    let place = |tok: &Tok| match (&shape, tok) {
        (Shape::Conic { .. }, Tok::Dim(..)) => number(tok, u).map(|deg| Lp { px: 0.0, pct: deg / 3.6 }),
        _ => small(tok, u),
    };
    let mut stops = Vec::with_capacity(parts.len());
    let mut legacy = true;
    for part in parts {
        // A lone length is a hint for the middle of the mix; the middle is then the default one.
        let Some(color) = color(part.first()?, current, u) else { continue };
        legacy &= is_legacy(&part[0]);
        let at = part[1..].iter().map(place).collect::<Option<Vec<Lp>>>()?;
        stops.push(Stop { color, at: at.first().copied() });
        if let Some(end) = at.get(1) {
            stops.push(Stop { color, at: Some(*end) });
        }
    }
    (!stops.is_empty()).then(|| Gradient { shape, stops, repeating, oklab: space.unwrap_or(!legacy) })
}

// ---------------------------------------------------------------- drawing

/// A corner of a shape. `cover` falls from 1 to 0 over the edge of a rounded shape.
#[derive(Clone, Copy)]
struct Point {
    x: f32,
    y: f32,
    cover: f32,
}

/// Triangles with one colour for each corner.
#[derive(Default)]
pub struct Mesh {
    pub points: Vec<[f32; 2]>,
    pub colors: Vec<Rgba>,
}

type Polygon = Vec<Point>;

/// Colours along the line of a gradient, 0 to 1.
struct Ramp {
    stops: Vec<(f32, Rgba)>,
    repeating: bool,
    oklab: bool,
}

impl Ramp {
    /// `length` is the length of the line in pixels.
    fn new(gradient: &Gradient, length: f32) -> Ramp {
        let length = length.max(1.0e-3);
        let mut at: Vec<Option<f32>> = gradient.stops.iter().map(|s| s.at.map(|lp| lp.at(length) / length)).collect();
        let last = at.len() - 1;
        at[0] = at[0].or(Some(0.0));
        at[last] = at[last].or(Some(1.0));
        let mut highest = f32::NEG_INFINITY;
        for v in at.iter_mut().flatten() {
            highest = highest.max(*v);
            *v = highest;
        }
        // Stops without a place lie evenly between their neighbours.
        let mut from = 0;
        for index in 1..at.len() {
            if let (Some(a), Some(b)) = (at[from], at[index]) {
                for between in from + 1..index {
                    at[between] = Some(a + (b - a) * (between - from) as f32 / (index - from) as f32);
                }
                from = index;
            }
        }
        let stops = at.iter().zip(&gradient.stops).map(|(at, stop)| (at.unwrap_or(1.0), stop.color)).collect();
        Ramp { stops, repeating: gradient.repeating, oklab: gradient.oklab }
    }

    fn mix(&self, a: Rgba, b: Rgba, t: f32) -> Rgba {
        if self.oklab {
            return mix_colors(a, b, t);
        }
        let alpha = a.a + (b.a - a.a) * t;
        // With premultiplied alpha a transparent stop brings no colour of its own.
        let one = |p: f32, q: f32| if alpha > 0.0 { (p * a.a * (1.0 - t) + q * b.a * t) / alpha } else { p };
        Rgba { r: one(a.r, b.r), g: one(a.g, b.g), b: one(a.b, b.b), a: alpha }
    }

    fn at(&self, t: f32) -> Rgba {
        let (first, last) = (self.stops[0], self.stops[self.stops.len() - 1]);
        let mut t = t;
        if self.repeating && last.0 > first.0 {
            t = first.0 + (t - first.0).rem_euclid(last.0 - first.0);
        }
        if t < first.0 {
            return first.1;
        }
        for pair in self.stops.windows(2) {
            if t < pair[1].0 {
                return self.mix(pair[0].1, pair[1].1, (t - pair[0].0) / (pair[1].0 - pair[0].0));
            }
        }
        last.1
    }

    /// The colour between two places, if it is only one.
    fn single(&self, low: f32, high: f32) -> Option<Rgba> {
        let (first, last) = (self.stops[0], self.stops[self.stops.len() - 1]);
        if !self.repeating && high <= first.0 {
            return Some(first.1);
        }
        (!self.repeating && low >= last.0).then_some(last.1)
    }

    /// Bands in which the colour is linear for the renderer: start, end and their colours.
    fn bands(&self, low: f32, high: f32) -> Vec<(f32, f32, Rgba, Rgba)> {
        const STEPS: usize = 8;
        const LIMIT: usize = 2000;
        let (first, last) = (self.stops[0], self.stops[self.stops.len() - 1]);
        let mut out = Vec::new();
        let period = last.0 - first.0;
        let turns = if self.repeating && period > 1.0e-4 {
            ((low - first.0) / period).floor() as i32..=((high - first.0) / period).floor() as i32
        } else {
            out.push((f32::NEG_INFINITY, first.0, first.1, first.1));
            out.push((last.0, f32::INFINITY, last.1, last.1));
            0..=0
        };
        for turn in turns {
            for pair in self.stops.windows(2) {
                let shift = turn as f32 * period;
                let ((a, from), (b, to)) = ((pair[0].0 + shift, pair[0].1), (pair[1].0 + shift, pair[1].1));
                if b - a < 1.0e-6 || b < low || a > high || out.len() > LIMIT {
                    continue;
                }
                let straight = from == to || (!self.oklab && (from.a == to.a || from.a == 0.0 || to.a == 0.0));
                if straight {
                    let from_color = if from.a == 0.0 { Rgba { a: 0.0, ..to } } else { from };
                    let to_color = if to.a == 0.0 { Rgba { a: 0.0, ..from } } else { to };
                    out.push((a, b, from_color, to_color));
                    continue;
                }
                let at = |i: usize| {
                    let t = i as f32 / STEPS as f32;
                    let color = self.mix(from, to, t);
                    // Without this the last bit of a fade to transparent turns black.
                    if color.a == 0.0 { Rgba { a: 0.0, ..if i == 0 { to } else { from } } } else { color }
                };
                for step in 0..STEPS {
                    let place = |i: usize| a + (b - a) * i as f32 / STEPS as f32;
                    out.push((place(step), place(step + 1), at(step), at(step + 1)));
                }
            }
        }
        out
    }
}

/// Keeps the part of a convex shape where `side` is not negative.
fn cut(shape: &[Point], side: impl Fn(&Point) -> f32) -> Polygon {
    let mut out = Polygon::with_capacity(shape.len() + 1);
    for (index, a) in shape.iter().enumerate() {
        let b = &shape[(index + 1) % shape.len()];
        let (p, q) = (side(a), side(b));
        if p >= 0.0 {
            out.push(*a);
        }
        if (p > 0.0 && q < 0.0) || (p < 0.0 && q > 0.0) {
            let t = p / (p - q);
            let mix = |a: f32, b: f32| a + (b - a) * t;
            out.push(Point { x: mix(a.x, b.x), y: mix(a.y, b.y), cover: mix(a.cover, b.cover) });
        }
    }
    out
}

impl Mesh {
    fn add(&mut self, shape: &[Point], color: impl Fn(&Point) -> Rgba) {
        if shape.len() < 3 {
            return;
        }
        let colors: Vec<Rgba> = shape
            .iter()
            .map(|p| {
                let c = color(p);
                Rgba { r: c.r.clamp(0.0, 1.0), g: c.g.clamp(0.0, 1.0), b: c.b.clamp(0.0, 1.0), a: (c.a * p.cover).clamp(0.0, 1.0) }
            })
            .collect();
        if colors.iter().all(|c| c.a <= 0.0) {
            return;
        }
        for i in 1..shape.len() - 1 {
            for corner in [0, i, i + 1] {
                self.points.push([shape[corner].x, shape[corner].y]);
                self.colors.push(colors[corner]);
            }
        }
    }

    fn linear(&mut self, shapes: &[Polygon], gradient: &Gradient, direction: Direction, [x, y, w, h]: [f32; 4]) {
        let (dx, dy) = match direction {
            Direction::Angle(deg) => (deg.to_radians().sin(), -deg.to_radians().cos()),
            Direction::Corner(sx, sy) if sx != 0.0 && sy != 0.0 => {
                // The line at a right angle through the middle meets the two other corners.
                let length = w.hypot(h).max(1.0e-3);
                (sx * h / length, sy * w / length)
            }
            Direction::Corner(sx, sy) => (sx, sy),
        };
        let length = (w * dx).abs() + (h * dy).abs();
        let (cx, cy) = (x + w / 2.0, y + h / 2.0);
        let ramp = Ramp::new(gradient, length);
        let along = |p: &Point| ((p.x - cx) * dx + (p.y - cy) * dy) / length.max(1.0e-3) + 0.5;
        let places = shapes.iter().flatten().map(along);
        let (low, high) = places.fold((f32::MAX, f32::MIN), |(low, high), t| (low.min(t), high.max(t)));
        for (from, to, start, end) in ramp.bands(low, high) {
            if start.a <= 0.0 && end.a <= 0.0 {
                continue;
            }
            for shape in shapes {
                let mut part = shape.clone();
                if from.is_finite() {
                    part = cut(&part, |p| along(p) - from);
                }
                if to.is_finite() {
                    part = cut(&part, |p| to - along(p));
                }
                self.add(&part, |p| {
                    let t = if start == end { 0.0 } else { ((along(p) - from) / (to - from)).clamp(0.0, 1.0) };
                    let mix = |a: f32, b: f32| a + (b - a) * t;
                    Rgba { r: mix(start.r, end.r), g: mix(start.g, end.g), b: mix(start.b, end.b), a: mix(start.a, end.a) }
                });
            }
        }
    }

    /// Small triangles, each corner in the colour of its place. `single` gives the colour of a circle (its middle and
    /// radius) that has only one: such a part stays whole.
    fn sampled(&mut self, shapes: &[Polygon], step: f32, color: &impl Fn(f32, f32) -> Rgba, single: &impl Fn(f32, f32, f32) -> Option<Rgba>) {
        let mut open: Vec<[Point; 3]> =
            shapes.iter().flat_map(|s| (1..s.len().saturating_sub(1)).map(|i| [s[0], s[i], s[i + 1]])).collect();
        while let Some([a, b, c]) = open.pop() {
            let side = |p: Point, q: Point| (p.x - q.x).hypot(p.y - q.y);
            let (ab, bc, ca) = (side(a, b), side(b, c), side(c, a));
            // A side without a length never gets short enough.
            if !(ab + bc + ca).is_finite() {
                continue;
            }
            let longest = ab.max(bc).max(ca);
            if longest <= step {
                self.add(&[a, b, c], |p| color(p.x, p.y));
                continue;
            }
            let (x, y) = ((a.x + b.x + c.x) / 3.0, (a.y + b.y + c.y) / 3.0);
            let radius = [a, b, c].iter().map(|p| (p.x - x).hypot(p.y - y)).fold(0.0, f32::max);
            if let Some(one) = single(x, y, radius) {
                self.add(&[a, b, c], |_| one);
                continue;
            }
            let (a, b, c) = if longest == ab { (a, b, c) } else if longest == bc { (b, c, a) } else { (c, a, b) };
            let middle = Point { x: (a.x + b.x) / 2.0, y: (a.y + b.y) / 2.0, cover: (a.cover + b.cover) / 2.0 };
            open.push([a, middle, c]);
            open.push([middle, b, c]);
        }
    }

    /// `area` is the box of the image, `pixel` the size of a pixel of the screen.
    fn paint(&mut self, shapes: &[Polygon], gradient: &Gradient, [x, y, w, h]: [f32; 4], pixel: f32) {
        // An image this far from the corner of the box is made in the corner and goes to its place at the end. At 20,000,000 px
        // the next number that a 32-bit float can hold is 2 px away: there a small triangle does not get smaller when it is cut
        // in two, and `sampled` had no end.
        const FAR: f32 = 10_000.0;
        let [(x, right), (y, down)] = [x, y].map(|v| if v.abs() < FAR { (v, 0.0) } else { (0.0, v) });
        let area = [x, y, w, h];
        let step = (w.max(h) / 40.0).max(2.0 * pixel);
        // In a very large box `cut` can leave a point far beside the image.
        let hold = |v: f32, from: f32, size: f32| v.clamp(from - step, from + size + step);
        let held = |p: &Point| Point { x: hold(p.x - right, x, w), y: hold(p.y - down, y, h), ..*p };
        let shapes: Vec<Polygon> = shapes.iter().map(|s| s.iter().map(held).collect()).collect();
        let (shapes, first) = (shapes.as_slice(), self.points.len());
        match &gradient.shape {
            Shape::Linear(direction) => self.linear(shapes, gradient, *direction, area),
            Shape::Radial { circle, extent, size, at } => {
                let (cx, cy) = (at.0.at(w), at.1.at(h));
                let (near, far) = ((cx.abs().min((w - cx).abs()), cy.abs().min((h - cy).abs())), (cx.abs().max((w - cx).abs()), cy.abs().max((h - cy).abs())));
                let (rx, ry) = match (size, extent, circle) {
                    (Some((a, b)), ..) => (a.at(w), b.at(h)),
                    (None, Extent::ClosestSide, true) => (near.0.min(near.1), near.0.min(near.1)),
                    (None, Extent::FarthestSide, true) => (far.0.max(far.1), far.0.max(far.1)),
                    (None, Extent::ClosestCorner, true) => (near.0.hypot(near.1), near.0.hypot(near.1)),
                    (None, Extent::FarthestCorner, true) => (far.0.hypot(far.1), far.0.hypot(far.1)),
                    (None, Extent::ClosestSide, false) => near,
                    (None, Extent::FarthestSide, false) => far,
                    // The ellipse through the corner has the ratio of the one that touches the sides.
                    (None, Extent::ClosestCorner, false) => (near.0 * std::f32::consts::SQRT_2, near.1 * std::f32::consts::SQRT_2),
                    (None, Extent::FarthestCorner, false) => (far.0 * std::f32::consts::SQRT_2, far.1 * std::f32::consts::SQRT_2),
                };
                let (rx, ry) = (rx.max(1.0e-3), ry.max(1.0e-3));
                let ramp = Ramp::new(gradient, rx);
                let along = |px: f32, py: f32| ((px - x - cx) / rx).hypot((py - y - cy) / ry);
                let single = |px: f32, py: f32, radius: f32| {
                    let (middle, reach) = (along(px, py), radius / rx.min(ry));
                    ramp.single(middle - reach, middle + reach)
                };
                self.sampled(shapes, step, &|px, py| ramp.at(along(px, py)), &single);
            }
            Shape::Conic { from, at } => {
                let (cx, cy) = (x + at.0.at(w), y + at.1.at(h));
                let ramp = Ramp::new(gradient, 100.0);
                self.sampled(shapes, step, &|px, py| ramp.at(((px - cx).atan2(cy - py).to_degrees() - from).rem_euclid(360.0) / 360.0), &|_, _, _| None);
            }
        }
        if (right, down) != (0.0, 0.0) {
            for point in &mut self.points[first..] {
                *point = [point[0] + right, point[1] + down];
            }
        }
    }
}

/// The box as convex shapes. Rounded corners have an edge that fades out over one pixel.
fn outline([w, h]: [f32; 2], radius: &[[f32; 2]; 4], pixel: f32) -> Vec<Polygon> {
    let corners = [(0.0, 0.0, 1.0, 1.0), (w, 0.0, -1.0, 1.0), (w, h, -1.0, -1.0), (0.0, h, 1.0, -1.0)];
    if radius.iter().all(|r| r[0] <= 0.0 || r[1] <= 0.0) {
        return vec![corners.iter().map(|(x, y, ..)| Point { x: *x, y: *y, cover: 1.0 }).collect()];
    }
    let (mut inside, mut outside) = (Polygon::new(), Polygon::new());
    for (index, ((x, y, sx, sy), [rx, ry])) in corners.into_iter().zip(*radius).enumerate() {
        if rx <= 0.0 || ry <= 0.0 {
            inside.push(Point { x, y, cover: 1.0 });
            outside.push(Point { x, y, cover: 1.0 });
            continue;
        }
        let steps = ((rx.max(ry) / pixel * 0.5).ceil() as usize).clamp(1, 32);
        for step in 0..=steps {
            let angle = std::f32::consts::FRAC_PI_2 * (2.0 + index as f32 + step as f32 / steps as f32);
            let (sin, cos) = angle.sin_cos();
            let edge = |grow: f32| (x + sx * rx + cos * (rx + grow), y + sy * ry + sin * (ry + grow));
            // The straight sides lie on whole pixels and need no fade.
            let (ax, ay) = edge(-0.5 * pixel);
            let (bx, by) = edge(0.5 * pixel);
            inside.push(Point { x: ax, y: ay, cover: 1.0 });
            outside.push(Point { x: bx, y: by, cover: 0.0 });
        }
    }
    let count = inside.len();
    let mut shapes: Vec<Polygon> = (0..count)
        .map(|i| (i, (i + 1) % count))
        .map(|(i, j)| vec![inside[i], outside[i], outside[j], inside[j]])
        .collect();
    shapes.push(inside);
    shapes
}

/// One tile of an SVG document, or the part of it that lies in the box.
#[derive(Debug, Clone, PartialEq)]
pub struct Picture {
    pub svg: Rc<Svg>,
    pub size: [f32; 2],
    pub part: [f32; 4],
    pub texels: f32,
    pub rect: [f32; 4],
}

/// One tile of a picture of the host.
#[derive(Debug, Clone, PartialEq)]
pub struct Tile {
    pub id: u32,
    pub rect: [f32; 4],
    /// What shows of the picture, from 0 to 1.
    pub part: [f32; 4],
    pub radius: [[f32; 2]; 4],
}

pub enum Piece {
    Tile(Tile),
    Mesh(Mesh),
    Picture(Picture),
}

/// `width` and `height` where they are `auto`: from the picture, or as large as the area allows.
fn picture_size(own: [Option<f32>; 2], ratio: Option<f32>, wanted: LayerSize, area: [f32; 2]) -> [f32; 2] {
    let inside = |cover: bool| match ratio {
        Some(ratio) if (area[0] / area[1] > ratio) != cover => [area[1] * ratio, area[1]],
        Some(ratio) => [area[0], area[0] / ratio],
        None => area,
    };
    match wanted {
        LayerSize::Cover => inside(true),
        LayerSize::Contain => inside(false),
        LayerSize::Auto | LayerSize::Sides(None, None) => match (own, ratio) {
            ([Some(w), Some(h)], _) => [w, h],
            ([Some(w), None], Some(ratio)) => [w, w / ratio],
            ([None, Some(h)], Some(ratio)) => [h * ratio, h],
            ([w, h], _) if w.is_some() || h.is_some() => [w.unwrap_or(area[0]), h.unwrap_or(area[1])],
            _ => inside(false),
        },
        LayerSize::Sides(w, h) => match (w.map(|v| v.at(area[0])), h.map(|v| v.at(area[1]))) {
            (Some(w), None) => [w, ratio.map_or(own[1].unwrap_or(area[1]), |r| w / r)],
            (None, Some(h)) => [ratio.map_or(own[0].unwrap_or(area[0]), |r| h * r), h],
            (w, h) => [w.unwrap_or(area[0]), h.unwrap_or(area[1])],
        },
    }
}

fn pick<T: Copy>(list: &[T], index: usize, default: T) -> T {
    if list.is_empty() { default } else { list[index % list.len()] }
}

/// The number and the size of a picture that the host has.
pub type Find<'a> = &'a dyn Fn(&str) -> Option<(u32, [f32; 2])>;

/// All layers of one box, the last one first. `border` holds the widths: top, right, bottom, left.
pub fn draw(layers: &Layers, size: [f32; 2], radius: &[[f32; 2]; 4], border: [f32; 4], pixel: f32, find: Find) -> Vec<Piece> {
    const TILES: f32 = 4096.0;
    let mut pieces = Vec::new();
    let mut mesh = Mesh::default();
    let shapes = outline(size, radius, pixel);
    // Images start in the padding box and show below the border too.
    let area = [border[3], border[0], size[0] - border[1] - border[3], size[1] - border[0] - border[2]];
    if area[2] <= 0.0 || area[3] <= 0.0 {
        return pieces;
    }
    for (index, image) in layers.images.iter().enumerate().rev() {
        let Some(image) = image.as_ref().filter(|i| !layers.skips(i)) else { continue };
        let file = if let Image::File(url) = image { find(url) } else { None };
        let tile = match (image, pick(&layers.sizes, index, LayerSize::Auto)) {
            (Image::Svg(svg), wanted) => picture_size(svg.size, svg.ratio(), wanted, [area[2], area[3]]),
            (Image::File(_), wanted) => match file {
                Some((_, own)) => picture_size(own.map(Some), Some(own[0] / own[1]), wanted, [area[2], area[3]]),
                None => continue,
            },
            (_, LayerSize::Sides(w, h)) => [w.map_or(area[2], |v| v.at(area[2])), h.map_or(area[3], |v| v.at(area[3]))],
            _ => [area[2], area[3]],
        };
        if !(tile[0] > 0.0 && tile[1] > 0.0 && tile[0].is_finite() && tile[1].is_finite()) {
            continue;
        }
        let at = pick(&layers.positions, index, Default::default());
        let start = [area[0] + at.0.at(area[2] - tile[0]), area[1] + at.1.at(area[3] - tile[1])];
        let repeat = pick(&layers.repeats, index, [true; 2]);
        // First tile and number of tiles on each axis.
        let row: [(f32, f32); 2] = std::array::from_fn(|i| {
            if !repeat[i] {
                return (start[i], 1.0);
            }
            let first = start[i] - (start[i] / tile[i]).ceil() * tile[i];
            (first, ((size[i] - first) / tile[i] - 1.0e-3).ceil().max(1.0))
        });
        if row[0].1 * row[1].1 > TILES {
            continue;
        }
        let gradient = match image {
            Image::Gradient(gradient) => gradient,
            Image::File(_) => {
                if !mesh.points.is_empty() {
                    pieces.push(Piece::Mesh(std::mem::take(&mut mesh)));
                }
                for (i, j) in (0..row[1].1 as u32).flat_map(|j| (0..row[0].1 as u32).map(move |i| (i, j))) {
                    let at = [row[0].0 + i as f32 * tile[0], row[1].0 + j as f32 * tile[1]];
                    let from = at.map(|v| v.max(0.0));
                    let to: [f32; 2] = std::array::from_fn(|i| (at[i] + tile[i]).min(size[i]));
                    if to[0] - from[0] < 0.01 || to[1] - from[1] < 0.01 {
                        continue;
                    }
                    let rect = [from[0], from[1], to[0] - from[0], to[1] - from[1]];
                    let part = [(from[0] - at[0]) / tile[0], (from[1] - at[1]) / tile[1], rect[2] / tile[0], rect[3] / tile[1]];
                    // Only a tile in the corner of the box is round there.
                    let (left, top) = (from[0] < 0.01, from[1] < 0.01);
                    let (right, bottom) = (size[0] - to[0] < 0.01, size[1] - to[1] < 0.01);
                    let corners = [left && top, right && top, right && bottom, left && bottom];
                    let radius = std::array::from_fn(|i| if corners[i] { [radius[i][0].min(rect[2]), radius[i][1].min(rect[3])] } else { [0.0; 2] });
                    pieces.extend(file.map(|(id, _)| Piece::Tile(Tile { id, rect, part, radius })));
                }
                continue;
            }
            Image::Svg(svg) => {
                if !mesh.points.is_empty() {
                    pieces.push(Piece::Mesh(std::mem::take(&mut mesh)));
                }
                let level = |v: f32| (v / pixel).round() * pixel;
                for (i, j) in (0..row[1].1 as u32).flat_map(|j| (0..row[0].1 as u32).map(move |i| (i, j))) {
                    let at = [level(row[0].0 + i as f32 * tile[0]), level(row[1].0 + j as f32 * tile[1])];
                    let from: [f32; 2] = std::array::from_fn(|i| (-at[i]).max(0.0));
                    let shown: [f32; 2] = std::array::from_fn(|i| (size[i] - at[i]).min(tile[i]) - from[i]);
                    if shown[0] < 0.01 || shown[1] < 0.01 {
                        continue;
                    }
                    let texels = (1.0 / pixel).min(MOST_TEXELS / shown[0].max(shown[1]));
                    let whole = shown.map(|v| (v * texels - 0.01).ceil().max(1.0) / texels);
                    let (part, rect) = ([from[0], from[1], shown[0], shown[1]], [at[0] + from[0], at[1] + from[1], whole[0], whole[1]]);
                    pieces.push(Piece::Picture(Picture { svg: svg.clone(), size: tile, part, texels, rect }));
                }
                continue;
            }
        };
        // Whole tiles in the middle of the box look the same: one is made, the others are copies.
        let corner = radius.iter().flatten().fold(0.0f32, |most, r| most.max(*r));
        let mut model: Option<(Mesh, [f32; 2])> = None;
        for (i, j) in (0..row[1].1 as u32).flat_map(|j| (0..row[0].1 as u32).map(move |i| (i, j))) {
            let (x, y) = (row[0].0 + i as f32 * tile[0], row[1].0 + j as f32 * tile[1]);
            let whole = x <= 0.0 && y <= 0.0 && x + tile[0] >= size[0] && y + tile[1] >= size[1];
            let place = [x, y, tile[0], tile[1]];
            if whole {
                mesh.paint(&shapes, gradient, place, pixel);
                continue;
            }
            let inside = x >= 0.0 && y >= 0.0 && x + tile[0] <= size[0] && y + tile[1] <= size[1];
            let clear = |at: f32, tile: f32, size: f32| at >= corner && at + tile <= size - corner;
            if inside && (corner <= 0.0 || clear(x, tile[0], size[0]) || clear(y, tile[1], size[1])) {
                let (one, from) = model.get_or_insert_with(|| {
                    let mut one = Mesh::default();
                    let corners = [(x, y), (x + tile[0], y), (x + tile[0], y + tile[1]), (x, y + tile[1])];
                    one.paint(&[corners.map(|(x, y)| Point { x, y, cover: 1.0 }).to_vec()], gradient, place, pixel);
                    (one, [x, y])
                });
                mesh.points.extend(one.points.iter().map(|p| [p[0] - from[0] + x, p[1] - from[1] + y]));
                mesh.colors.extend_from_slice(&one.colors);
                continue;
            }
            let parts: Vec<Polygon> = shapes
                .iter()
                .map(|s| cut(&cut(&cut(&cut(s, |p| p.x - x), |p| x + tile[0] - p.x), |p| p.y - y), |p| y + tile[1] - p.y))
                .filter(|s| s.len() > 2)
                .collect();
            mesh.paint(&parts, gradient, place, pixel);
        }
    }
    if !mesh.points.is_empty() {
        pieces.push(Piece::Mesh(mesh));
    }
    pieces
}

/// Changes the layers of a style and keeps none if there is nothing to keep.
pub fn change(layers: &mut Option<Rc<Layers>>, edit: impl FnOnce(&mut Layers)) {
    let mut next = layers.as_deref().cloned().unwrap_or_default();
    edit(&mut next);
    *layers = (next != Layers::default()).then(|| Rc::new(next));
}

#[cfg(test)]
mod tests {
    use super::*;

    const UNITS: Units = Units { em: 16.0, rem: 16.0, lh: 19.2, vw: 400.0, vh: 800.0, cw: 400.0, ch: 800.0 };
    const RED: Rgba = Rgba { r: 1.0, g: 0.0, b: 0.0, a: 1.0 };

    fn only(mut pieces: Vec<Piece>) -> Mesh {
        assert_eq!(pieces.len(), 1);
        match pieces.pop() {
            Some(Piece::Mesh(mesh)) => mesh,
            _ => panic!("no mesh"),
        }
    }

    fn mesh(css: &str, size: [f32; 2]) -> Mesh {
        only(draw(&shorthand(&tokenize(css), RED, &UNITS), size, &[[0.0; 2]; 4], [0.0; 4], 1.0, &|_| None))
    }

    #[test]
    fn documents_have_the_size_and_place_that_css_says() {
        let rects = |css: &str| -> Vec<[f32; 4]> {
            let css = format!("url(\"data:image/svg+xml,<svg viewBox='0 0 20 10'/>\") {css}");
            let pieces = draw(&shorthand(&tokenize(&css), RED, &UNITS), [100.0, 40.0], &[[0.0; 2]; 4], [0.0; 4], 0.5, &|_| None);
            pieces.iter().map(|p| if let Piece::Picture(p) = p { p.rect } else { panic!("no picture") }).collect()
        };
        assert_eq!(rects("center / contain no-repeat"), [[10.0, 0.0, 80.0, 40.0]]);
        assert_eq!(rects("center / 100% 100% no-repeat"), [[0.0, 0.0, 100.0, 40.0]]);
        assert_eq!(rects("center / cover no-repeat"), [[0.0, 0.0, 100.0, 40.0]]);
        assert_eq!(rects("right bottom / 20px no-repeat"), [[80.0, 30.0, 20.0, 10.0]]);
        assert_eq!(rects("0 0 / 50px 20px").len(), 4);
        assert_eq!(rects("no-repeat"), [[0.0, 0.0, 80.0, 40.0]]);
    }

    fn surface(mesh: &Mesh) -> f32 {
        mesh.points.chunks(3).map(|t| ((t[1][0] - t[0][0]) * (t[2][1] - t[0][1]) - (t[2][0] - t[0][0]) * (t[1][1] - t[0][1])).abs() / 2.0).sum()
    }

    #[test]
    fn a_fade_to_transparent_keeps_its_colour() {
        let mesh = mesh("linear-gradient(to right, red, #0000)", [100.0, 10.0]);
        assert!((surface(&mesh) - 1000.0).abs() < 0.1);
        for (point, color) in mesh.points.iter().zip(&mesh.colors) {
            assert_eq!((color.r, color.g), (1.0, 0.0));
            assert!((color.a - (1.0 - point[0] / 100.0)).abs() < 1.0e-3);
        }
    }

    #[test]
    fn hard_stops_make_half_of_a_small_square() {
        let mesh = mesh("linear-gradient(45deg, #0000 50%, currentColor 50%) calc(100% - 20px) 50% / 4px 4px no-repeat", [100.0, 20.0]);
        assert!((surface(&mesh) - 8.0).abs() < 0.01, "{}", surface(&mesh));
        assert!(mesh.points.iter().all(|p| p[0] >= 75.99 && p[0] <= 80.01 && p[1] >= 7.99 && p[1] <= 12.01));
    }

    #[test]
    fn a_dotted_background_is_cheap() {
        let start = std::time::Instant::now();
        let layers = shorthand(&tokenize("radial-gradient(#ccc 1px, transparent 1px) 0 0 / 16px 16px"), RED, &UNITS);
        let mesh = only(draw(&layers, [400.0, 800.0], &[[12.0; 2]; 4], [0.0; 4], 1.0 / 2.625, &|_| None));
        assert!(mesh.points.len() / 3 < 100 * 25 * 50, "{} triangles", mesh.points.len() / 3);
        assert!(start.elapsed().as_millis() < 500, "{:?}", start.elapsed());
        // Each dot is a circle with a radius of 1 px in the middle of its tile.
        let dots = surface(&mesh) / (25.0 * 50.0);
        assert!((2.0..5.5).contains(&dots), "{dots}");
    }

    #[test]
    fn copies_of_a_tile_cover_the_same_as_cut_ones() {
        let css = "radial-gradient(circle at 30% 60%, red, blue) 0 0 / 20px 20px";
        let round = only(draw(&shorthand(&tokenize(css), RED, &UNITS), [100.0, 60.0], &[[8.0; 2]; 4], [0.0; 4], 1.0, &|_| None));
        // The corners are cut off, and the fading edge adds a little.
        let corners = (4.0 - std::f32::consts::PI) * 64.0;
        assert!((surface(&round) - (6000.0 - corners)).abs() < 40.0, "{}", surface(&round));
    }

    #[test]
    fn tiles_and_round_shapes_cover_the_box() {
        assert!((surface(&mesh("linear-gradient(red, blue) 3px 3px / 30px 7px", [100.0, 50.0])) - 5000.0).abs() < 1.0);
        assert!((surface(&mesh("radial-gradient(circle at 35% 30%, red, blue)", [40.0, 40.0])) - 1600.0).abs() < 1.0);
        assert!((surface(&mesh("conic-gradient(from 90deg, red, blue 90deg, red)", [40.0, 40.0])) - 1600.0).abs() < 1.0);
    }

    /// The random test found a drop-down that is 52,500,000 px wide: the small image at its right had no end.
    #[test]
    fn a_small_image_far_away_is_the_same_as_a_near_one() {
        let make = |image: &str, place: &str, size: [f32; 2], radius: f32| -> Mesh {
            let layers = shorthand(&tokenize(&format!("{image} {place} / 16px 16px no-repeat")), RED, &UNITS);
            let mut pieces = draw(&layers, size, &[[radius; 2]; 4], [0.0; 4], 0.5, &|_| None);
            assert!(pieces.len() < 2);
            match pieces.pop() {
                Some(Piece::Mesh(mesh)) => mesh,
                Some(_) => panic!("no mesh"),
                None => Mesh::default(),
            }
        };
        for image in ["conic-gradient(from 90deg, red, blue, red)", "radial-gradient(red, blue)", "repeating-radial-gradient(red, blue 3px)"] {
            let near = make(image, "0 0", [100.0, 50.0], 0.0);
            assert!((surface(&near) - 256.0).abs() < 1.0, "{image}: {}", surface(&near));
            for (place, size) in [("right top", [2.0e7, 50.0]), ("center", [2.0e7, 50.0]), ("left bottom", [100.0, 2.0e7]), ("right bottom", [5.25e7, 3.0e7])] {
                let far = make(image, place, size, 0.0);
                assert_eq!(far.points.len(), near.points.len(), "{image} {place} in {size:?}");
                assert!(far.colors == near.colors, "{image} {place} in {size:?}");
            }
            // The round corner cuts these images, and further out nobody can say where 16 px are.
            for size in [2.0e7, 1.0e9, 1.0e12, 1.0e20, 3.0e38, f32::INFINITY, f32::NAN] {
                for (place, radius) in [("right top", 0.0), ("right top", 8.0), ("center", 8.0), ("left bottom", 8.0), ("right bottom", 8.0)] {
                    for size in [[size, 50.0], [50.0, size], [size; 2]] {
                        let far = make(image, place, size, radius).points.len();
                        assert!(far <= 8 * near.points.len(), "{image} {place} in {size:?}: {far} and {}", near.points.len());
                    }
                }
            }
        }
    }
}
