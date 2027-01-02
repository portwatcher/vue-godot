//! Transitions and animations: what the style asks for, how values mix, and the clock that runs them.

use crate::background::{LayerSize, Layers};
use crate::dom::{Kind, NodeId, NONE};
use crate::engine::{flag, Engine};
use crate::input::{quoted, Act};
use crate::style::{self, CalcPool, Cx, Ident, Lp, Outer, Prop, Shadow, Style, Transform};
use crate::value::{self, mix_colors, split_commas, Calc, Rgba, Tok, Units};
use std::rc::Rc;
use taffy::geometry::MinMax;
use taffy::prelude::FromLength;
use taffy::style::{
    CompactLength, Dimension, GridTemplateComponent, LengthPercentage, LengthPercentageAuto, MaxTrackSizingFunction, MinTrackSizingFunction,
};

// ----------------------------------------------------------------- values

#[derive(Debug, Clone, PartialEq)]
pub enum Easing {
    Bezier([f32; 4]),
    /// Number of steps; the jump at the start, and at the end.
    Steps(f32, bool, bool),
    /// Points of `linear()`: input and output.
    Linear(Rc<[(f32, f32)]>),
}

impl Easing {
    pub const EASE: Easing = Easing::Bezier([0.25, 0.1, 0.25, 1.0]);

    pub fn parse(tok: &Tok, u: &Units) -> Option<Easing> {
        Some(match tok {
            Tok::Ident(name) => match &**name {
                "ease" => Easing::EASE,
                "linear" => Easing::Bezier([0.0, 0.0, 1.0, 1.0]),
                "ease-in" => Easing::Bezier([0.42, 0.0, 1.0, 1.0]),
                "ease-out" => Easing::Bezier([0.0, 0.0, 0.58, 1.0]),
                "ease-in-out" => Easing::Bezier([0.42, 0.0, 0.58, 1.0]),
                "step-start" => Easing::Steps(1.0, true, false),
                "step-end" => Easing::Steps(1.0, false, true),
                _ => return None,
            },
            Tok::Func(name, args) => {
                let mut parts = split_commas(args);
                match &**name {
                    "cubic-bezier" => {
                        let points = parts.map(|p| value::number(p.first()?, u)).collect::<Option<Vec<f32>>>()?;
                        Easing::Bezier(points.try_into().ok()?)
                    }
                    "steps" => {
                        let count = value::number(parts.next()?.first()?, u)?.max(1.0);
                        let (start, end) = match parts.next().and_then(|p| p.first()) {
                            Some(Tok::Ident(w)) => match &**w {
                                "start" | "jump-start" => (true, false),
                                "jump-both" => (true, true),
                                "jump-none" => (false, false),
                                _ => (false, true),
                            },
                            _ => (false, true),
                        };
                        Easing::Steps(count, start, end)
                    }
                    "linear" => {
                        let mut points: Vec<(Option<f32>, f32)> = Vec::new();
                        for part in parts {
                            let mut output = None;
                            let mut inputs = Vec::new();
                            for tok in part {
                                match tok {
                                    Tok::Pct(p) => inputs.push(p * 0.01),
                                    _ => output = Some(value::number(tok, u)?),
                                }
                            }
                            if inputs.is_empty() {
                                points.push((None, output?));
                            }
                            for input in inputs {
                                points.push((Some(input), output?));
                            }
                        }
                        let last = points.len().checked_sub(1).filter(|n| *n > 0)?;
                        points[0].0.get_or_insert(0.0);
                        points[last].0.get_or_insert(1.0);
                        let mut from = 0;
                        for index in 1..=last {
                            if let Some(end) = points[index].0 {
                                let start = points[from].0.unwrap_or(0.0);
                                for (between, point) in points[from..index].iter_mut().enumerate().skip(1) {
                                    point.0 = Some(start + (end - start) * between as f32 / (index - from) as f32);
                                }
                                from = index;
                            }
                        }
                        Easing::Linear(points.into_iter().map(|(x, y)| (x.unwrap_or(0.0), y)).collect())
                    }
                    _ => return None,
                }
            }
            _ => return None,
        })
    }

    pub fn at(&self, t: f32) -> f32 {
        match self {
            Easing::Bezier([x1, y1, x2, y2]) => {
                if (x1, x2) == (y1, y2) || t <= 0.0 || t >= 1.0 {
                    return t.clamp(0.0, 1.0);
                }
                let curve = |a: f32, b: f32, s: f32| {
                    let r = 1.0 - s;
                    3.0 * r * r * s * a + 3.0 * r * s * s * b + s * s * s
                };
                let (mut low, mut high) = (0.0f32, 1.0f32);
                for _ in 0..22 {
                    let middle = (low + high) * 0.5;
                    if curve(*x1, *x2, middle) < t { low = middle } else { high = middle }
                }
                curve(*y1, *y2, (low + high) * 0.5)
            }
            Easing::Steps(count, start, end) => {
                let jumps = count - 1.0 + f32::from(*start) + f32::from(*end);
                let step = (t * count + 1e-4).floor() + f32::from(*start);
                (step / jumps.max(1.0)).clamp(0.0, 1.0)
            }
            Easing::Linear(points) => {
                let next = points.iter().position(|(x, _)| *x > t).unwrap_or(points.len());
                let (Some(b), Some(a)) = (points.get(next), next.checked_sub(1).and_then(|i| points.get(i))) else {
                    return if next == 0 { points[0].1 } else { points[points.len() - 1].1 };
                };
                a.1 + (b.1 - a.1) * (t - a.0) / (b.0 - a.0)
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Way { Normal, Reverse, Alternate, AlternateReverse }

/// The `transition-*` and `animation-*` lists of a style. Times are in milliseconds.
#[derive(Debug, Clone, PartialEq)]
pub struct Motion {
    pub properties: Vec<Rc<str>>,
    pub durations: Vec<f32>,
    pub delays: Vec<f32>,
    pub easings: Vec<Easing>,
    pub names: Vec<Rc<str>>,
    pub lengths: Vec<f32>,
    pub waits: Vec<f32>,
    pub curves: Vec<Easing>,
    pub counts: Vec<f32>,
    pub ways: Vec<Way>,
    /// `animation-fill-mode`: before the start, and after the end.
    pub fills: Vec<[bool; 2]>,
    pub paused: Vec<bool>,
}

impl Default for Motion {
    fn default() -> Motion {
        Motion {
            properties: vec!["all".into()],
            durations: vec![0.0],
            delays: vec![0.0],
            easings: vec![Easing::EASE],
            names: Vec::new(),
            lengths: vec![0.0],
            waits: vec![0.0],
            curves: vec![Easing::EASE],
            counts: vec![1.0],
            ways: vec![Way::Normal],
            fills: vec![[false; 2]],
            paused: vec![false],
        }
    }
}

/// One entry of the lists of `animation-*`.
#[derive(Debug, Clone, PartialEq)]
struct Plan {
    name: Rc<str>,
    length: f32,
    wait: f32,
    curve: Easing,
    count: f32,
    way: Way,
    fill: [bool; 2],
    paused: bool,
}

/// Lists that are too short start again.
fn nth<T: Clone>(list: &[T], index: usize) -> T {
    list[index % list.len()].clone()
}

impl Motion {
    fn plans(&self) -> Vec<Plan> {
        let plan = |(i, name): (usize, &Rc<str>)| Plan {
            name: name.clone(),
            length: nth(&self.lengths, i),
            wait: nth(&self.waits, i),
            curve: nth(&self.curves, i),
            count: nth(&self.counts, i),
            way: nth(&self.ways, i),
            fill: nth(&self.fills, i),
            paused: nth(&self.paused, i),
        };
        self.names.iter().enumerate().map(plan).collect()
    }

    /// Every property with a transition, with its place in the lists. The last entry for a property counts.
    fn channels(&self) -> Vec<(Channel, usize)> {
        let mut out: Vec<(Channel, usize)> = Vec::new();
        for (index, name) in self.properties.iter().enumerate() {
            let list = if &**name == "all" { Channel::ALL } else { channels_of(Prop::parse(name)) };
            for channel in list {
                match out.iter_mut().find(|(c, _)| c == channel) {
                    Some(entry) => entry.1 = index,
                    None => out.push((*channel, index)),
                }
            }
        }
        out.retain(|(_, i)| nth(&self.durations, *i).max(0.0) + nth(&self.delays, *i) > 0.0);
        out
    }
}

fn word(tok: &Tok) -> &str {
    match tok {
        Tok::Ident(w) => w,
        _ => "",
    }
}

fn way(tok: &Tok) -> Option<Way> {
    Some(match word(tok) {
        "normal" => Way::Normal,
        "reverse" => Way::Reverse,
        "alternate" => Way::Alternate,
        "alternate-reverse" => Way::AlternateReverse,
        _ => return None,
    })
}

fn fill(tok: &Tok) -> Option<[bool; 2]> {
    Some(match word(tok) {
        "none" => [false, false],
        "forwards" => [false, true],
        "backwards" => [true, false],
        "both" => [true, true],
        _ => return None,
    })
}

fn paused(tok: &Tok) -> Option<bool> {
    match word(tok) {
        "running" => Some(false),
        "paused" => Some(true),
        _ => None,
    }
}

fn count(tok: &Tok, u: &Units) -> Option<f32> {
    if word(tok) == "infinite" { Some(f32::INFINITY) } else { value::number(tok, u).filter(|n| *n >= 0.0) }
}

/// `transition`, `animation` and their long forms.
pub fn apply(slot: &mut Option<Rc<Motion>>, prop: Prop, toks: &[Tok], u: &Units) -> Option<()> {
    let time = |tok: &Tok| match tok {
        // `number` gives seconds.
        Tok::Num(_) => None,
        _ => value::number(tok, u).map(|s| s * 1000.0),
    };
    let list = |out: &mut Vec<f32>, one: &dyn Fn(&Tok) -> Option<f32>| -> Option<()> {
        *out = split_commas(toks).map(|p| one(p.first()?)).collect::<Option<_>>()?;
        Some(())
    };
    let mut next = slot.as_deref().cloned().unwrap_or_default();
    let m = &mut next;
    let names = || {
        let name = |p: &[Tok]| match p.first()? {
            Tok::Ident(w) | Tok::Str(w) => Some(w.clone()),
            _ => None,
        };
        let names = split_commas(toks).map(name).collect::<Option<Vec<Rc<str>>>>()?;
        Some(if names.len() == 1 && &*names[0] == "none" { Vec::new() } else { names })
    };
    match prop {
        Prop::Transition => {
            let fresh = Motion::default();
            (m.properties, m.durations, m.delays, m.easings) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
            for part in split_commas(toks) {
                let (mut name, mut times, mut easing) = (fresh.properties[0].clone(), Vec::new(), Easing::EASE);
                for tok in part {
                    if let Some(e) = Easing::parse(tok, u) {
                        easing = e;
                    } else if let Some(t) = time(tok) {
                        times.push(t);
                    } else if !matches!(word(tok), "" | "allow-discrete" | "normal") {
                        name = word(tok).into();
                    }
                }
                m.properties.push(name);
                m.durations.push(times.first().copied().unwrap_or(0.0));
                m.delays.push(times.get(1).copied().unwrap_or(0.0));
                m.easings.push(easing);
            }
        }
        Prop::TransitionProperty => m.properties = names()?,
        Prop::TransitionDuration => list(&mut m.durations, &time)?,
        Prop::TransitionDelay => list(&mut m.delays, &time)?,
        Prop::TransitionTiming => m.easings = split_commas(toks).map(|p| Easing::parse(p.first()?, u)).collect::<Option<_>>()?,
        Prop::Animation => {
            *m = Motion { properties: m.properties.clone(), durations: m.durations.clone(), delays: m.delays.clone(), easings: m.easings.clone(), ..Motion::default() };
            let parts: Vec<&[Tok]> = split_commas(toks).collect();
            let mut plans = Vec::new();
            for part in parts {
                let mut plan = Plan { name: "none".into(), length: 0.0, wait: 0.0, curve: Easing::EASE, count: 1.0, way: Way::Normal, fill: [false; 2], paused: false };
                let mut times = 0;
                for tok in part {
                    if let Some(e) = Easing::parse(tok, u) {
                        plan.curve = e;
                    } else if let Some(t) = time(tok) {
                        if times == 0 { plan.length = t } else { plan.wait = t }
                        times += 1;
                    } else if let Some(w) = way(tok) {
                        plan.way = w;
                    } else if let Some(c) = count(tok, u) {
                        plan.count = c;
                    } else if let Some(p) = paused(tok) {
                        plan.paused = p;
                    } else if let Some(f) = fill(tok).filter(|_| word(tok) != "none") {
                        plan.fill = f;
                    } else if let Tok::Ident(w) | Tok::Str(w) = tok {
                        plan.name = w.clone();
                    }
                }
                plans.push(plan);
            }
            if plans.iter().any(|p| &*p.name != "none") {
                m.names = plans.iter().map(|p| p.name.clone()).collect();
                m.lengths = plans.iter().map(|p| p.length).collect();
                m.waits = plans.iter().map(|p| p.wait).collect();
                m.curves = plans.iter().map(|p| p.curve.clone()).collect();
                m.counts = plans.iter().map(|p| p.count).collect();
                m.ways = plans.iter().map(|p| p.way).collect();
                m.fills = plans.iter().map(|p| p.fill).collect();
                m.paused = plans.iter().map(|p| p.paused).collect();
            }
        }
        Prop::AnimationName => m.names = names()?,
        Prop::AnimationDuration => list(&mut m.lengths, &|t| if word(t) == "auto" { Some(0.0) } else { time(t) })?,
        Prop::AnimationDelay => list(&mut m.waits, &time)?,
        Prop::AnimationTiming => m.curves = split_commas(toks).map(|p| Easing::parse(p.first()?, u)).collect::<Option<_>>()?,
        Prop::AnimationCount => list(&mut m.counts, &|t| count(t, u))?,
        Prop::AnimationDirection => m.ways = split_commas(toks).map(|p| way(p.first()?)).collect::<Option<_>>()?,
        Prop::AnimationFill => m.fills = split_commas(toks).map(|p| fill(p.first()?)).collect::<Option<_>>()?,
        Prop::AnimationPlayState => m.paused = split_commas(toks).map(|p| paused(p.first()?)).collect::<Option<_>>()?,
        _ => return None,
    }
    *slot = if next == Motion::default() { None } else { Some(Rc::new(next)) };
    Some(())
}

// ----------------------------------------------------------------- mixing

trait Mix: Sized + Clone {
    /// Whether there is anything between the two values. Without it, the change happens at once.
    fn mixes(&self, _: &Self) -> bool {
        true
    }
    fn mix(&self, to: &Self, t: f32, calcs: &mut CalcPool) -> Self;
}

impl Mix for f32 {
    fn mix(&self, to: &f32, t: f32, _: &mut CalcPool) -> f32 {
        self + (to - self) * t
    }
}
impl Mix for Rgba {
    fn mix(&self, to: &Rgba, t: f32, _: &mut CalcPool) -> Rgba {
        mix_colors(*self, *to, t)
    }
}
impl Mix for bool {
    /// `visibility`: visible all the way when one end is.
    fn mix(&self, to: &bool, t: f32, _: &mut CalcPool) -> bool {
        if t <= 0.0 { *self } else if t >= 1.0 { *to } else { *self || *to }
    }
}
impl Mix for Lp {
    fn mix(&self, to: &Lp, t: f32, c: &mut CalcPool) -> Lp {
        Lp { px: self.px.mix(&to.px, t, c), pct: self.pct.mix(&to.pct, t, c) }
    }
}
impl<T: Mix> Mix for [T; 2] {
    fn mix(&self, to: &[T; 2], t: f32, c: &mut CalcPool) -> [T; 2] {
        [self[0].mix(&to[0], t, c), self[1].mix(&to[1], t, c)]
    }
}
impl<T: Mix> Mix for (T, T) {
    fn mix(&self, to: &(T, T), t: f32, c: &mut CalcPool) -> (T, T) {
        (self.0.mix(&to.0, t, c), self.1.mix(&to.1, t, c))
    }
}
impl Mix for Transform {
    fn mix(&self, to: &Transform, t: f32, c: &mut CalcPool) -> Transform {
        Transform {
            tx: self.tx.mix(&to.tx, t, c),
            ty: self.ty.mix(&to.ty, t, c),
            sx: self.sx.mix(&to.sx, t, c),
            sy: self.sy.mix(&to.sy, t, c),
            rotate: self.rotate.mix(&to.rotate, t, c),
        }
    }
}
impl Mix for Rc<[Shadow]> {
    fn mixes(&self, to: &Self) -> bool {
        self.iter().zip(to.iter()).all(|(a, b)| a.inset == b.inset)
    }
    fn mix(&self, to: &Self, t: f32, c: &mut CalcPool) -> Self {
        let nothing = |like: &Shadow| Shadow { x: 0.0, y: 0.0, blur: 0.0, spread: 0.0, color: Rgba::TRANSPARENT, inset: like.inset };
        let one = |i: usize| {
            let (a, b) = match (self.get(i), to.get(i)) {
                (Some(a), Some(b)) => (*a, *b),
                (Some(a), None) => (*a, nothing(a)),
                (None, Some(b)) => (nothing(b), *b),
                (None, None) => return None,
            };
            Some(Shadow {
                x: a.x.mix(&b.x, t, c),
                y: a.y.mix(&b.y, t, c),
                blur: a.blur.mix(&b.blur, t, c).max(0.0),
                spread: a.spread.mix(&b.spread, t, c),
                color: mix_colors(a.color, b.color, t),
                inset: a.inset,
            })
        };
        (0..self.len().max(to.len())).filter_map(one).collect()
    }
}
impl Mix for style::LineHeight {
    fn mixes(&self, to: &Self) -> bool {
        use style::LineHeight::{Factor, Px};
        matches!((self, to), (Factor(_), Factor(_)) | (Px(_), Px(_)))
    }
    fn mix(&self, to: &Self, t: f32, c: &mut CalcPool) -> Self {
        use style::LineHeight::{Factor, Px};
        match (self, to) {
            (Factor(a), Factor(b)) => Factor(a.mix(b, t, c)),
            (Px(a), Px(b)) => Px(a.mix(b, t, c)),
            _ => flip(self, to, t),
        }
    }
}

fn flip<T: Clone>(from: &T, to: &T, t: f32) -> T {
    if t < 0.5 { from.clone() } else { to.clone() }
}

impl Mix for CompactLength {
    fn mixes(&self, to: &Self) -> bool {
        self.is_length_percentage_or_calc() && to.is_length_percentage_or_calc() || self.tag() == CompactLength::FR_TAG && to.tag() == CompactLength::FR_TAG || self == to
    }
    fn mix(&self, to: &Self, t: f32, calcs: &mut CalcPool) -> Self {
        if self == to {
            return *self;
        }
        if !self.mixes(to) {
            return flip(self, to, t);
        }
        let plain = |v: &CompactLength, tag: usize| v.tag() == tag || v.is_length_percentage_or_calc() && !v.has_calc() && v.value() == 0.0;
        for (tag, make) in [
            (CompactLength::LENGTH_TAG, CompactLength::length as fn(f32) -> CompactLength),
            (CompactLength::PERCENT_TAG, CompactLength::percent),
            (CompactLength::FR_TAG, CompactLength::fr),
        ] {
            if plain(self, tag) && plain(to, tag) {
                return make(self.value() + (to.value() - self.value()) * t);
            }
        }
        // The pool keeps every value, so there is a limited number of steps.
        let t = (t * 128.0).round() / 128.0;
        let one = |v: &CompactLength, k: f32, calcs: &CalcPool| match v.tag() {
            CompactLength::LENGTH_TAG => Calc::Lin { px: v.value() * k, pct: 0.0 },
            CompactLength::PERCENT_TAG => Calc::Lin { px: 0.0, pct: v.value() * 100.0 * k },
            _ => match calcs.get(v.calc_value()) {
                Calc::Lin { px, pct } => Calc::Lin { px: px * k, pct: pct * k },
                other => Calc::Scale(Box::new(other), k),
            },
        };
        let mixed = match (one(self, 1.0 - t, calcs), one(to, t, calcs)) {
            // A chain of interrupted transitions stays one flat value.
            (Calc::Lin { px: ax, pct: ap }, Calc::Lin { px: bx, pct: bp }) => Calc::Lin { px: ax + bx, pct: ap + bp },
            // Transitions that interrupt each other for ever would make it longer and longer.
            (a, b) if a.size() + b.size() > 64 => return *to,
            (a, b) => Calc::Sum(vec![a, b]),
        };
        CompactLength::calc(calcs.handle(mixed))
    }
}

macro_rules! lengths {
    ($($name:ident),*) => {$(
        impl Mix for $name {
            fn mixes(&self, to: &Self) -> bool {
                self.into_raw().mixes(&to.into_raw())
            }
            fn mix(&self, to: &Self, t: f32, calcs: &mut CalcPool) -> Self {
                // SAFETY: the result has the kind of one of the two values, or is a length, percentage or calc.
                unsafe { $name::from_raw(self.into_raw().mix(&to.into_raw(), t, calcs)) }
            }
        }
    )*};
}
lengths!(Dimension, LengthPercentageAuto, MinTrackSizingFunction, MaxTrackSizingFunction);

/// Paddings and gaps. A curve that goes beyond its ends does not make them negative.
impl Mix for LengthPercentage {
    fn mixes(&self, to: &Self) -> bool {
        self.into_raw().mixes(&to.into_raw())
    }
    fn mix(&self, to: &Self, t: f32, calcs: &mut CalcPool) -> Self {
        let raw = self.into_raw().mix(&to.into_raw(), t, calcs);
        match raw.tag() {
            CompactLength::LENGTH_TAG => LengthPercentage::length(raw.value().max(0.0)),
            CompactLength::PERCENT_TAG => LengthPercentage::percent(raw.value().max(0.0)),
            // SAFETY: a mix of two lengths, percentages or calcs is one of them too.
            _ => unsafe { LengthPercentage::from_raw(self.into_raw().mix(&to.into_raw(), t.clamp(0.0, 1.0), calcs)) },
        }
    }
}

type Tracks = Vec<GridTemplateComponent<Ident>>;

impl Mix for Tracks {
    fn mixes(&self, to: &Self) -> bool {
        let one = |(a, b): (&GridTemplateComponent<Ident>, &GridTemplateComponent<Ident>)| match (a, b) {
            (GridTemplateComponent::Single(a), GridTemplateComponent::Single(b)) => a.min.mixes(&b.min) && a.max.mixes(&b.max),
            _ => a == b,
        };
        !self.is_empty() && self.len() == to.len() && self.iter().zip(to).all(one)
    }
    fn mix(&self, to: &Self, t: f32, c: &mut CalcPool) -> Self {
        if !self.mixes(to) {
            return flip(self, to, t);
        }
        self.iter()
            .zip(to)
            .map(|(a, b)| match (a, b) {
                (GridTemplateComponent::Single(a), GridTemplateComponent::Single(b)) => {
                    GridTemplateComponent::Single(MinMax { min: a.min.mix(&b.min, t, c), max: a.max.mix(&b.max, t, c) })
                }
                _ => a.clone(),
            })
            .collect()
    }
}

/// Backgrounds move their places and sizes. Other images change at once.
impl Mix for Option<Rc<Layers>> {
    fn mixes(&self, to: &Self) -> bool {
        matches!((self, to), (Some(a), Some(b)) if a.images == b.images && a.repeats == b.repeats)
    }
    fn mix(&self, to: &Self, t: f32, c: &mut CalcPool) -> Self {
        let (Some(a), Some(b)) = (self, to) else { return flip(self, to, t) };
        if !self.mixes(to) {
            return flip(self, to, t);
        }
        let all = a.images.len().max(1);
        fn at<T: Clone + Default>(list: &[T], index: usize) -> T {
            if list.is_empty() { T::default() } else { list[index % list.len()].clone() }
        }
        let positions = (0..all).map(|i| at(&a.positions, i).mix(&at(&b.positions, i), t, c)).collect();
        let one = |a: LayerSize, b: LayerSize, c: &mut CalcPool| match (a, b) {
            (LayerSize::Sides(w, h), LayerSize::Sides(x, y)) => {
                let mut side = |a: Option<Lp>, b: Option<Lp>| if let (Some(a), Some(b)) = (a, b) { Some(a.mix(&b, t, c)) } else { flip(&a, &b, t) };
                LayerSize::Sides(side(w, x), side(h, y))
            }
            (a, b) => flip(&a, &b, t),
        };
        let sizes = (0..all).map(|i| one(at(&a.sizes, i), at(&b.sizes, i), c)).collect();
        Some(Rc::new(Layers { positions, sizes, ..(**a).clone() }))
    }
}

macro_rules! channels {
    ($($name:ident = $css:literal: $($part:ident).+ $([$index:literal])?),* $(,)?) => {
        /// One longhand property that can move.
        #[derive(Debug, Clone, Copy, PartialEq, Eq)]
        pub enum Channel { $($name),* }
        impl Channel {
            pub const ALL: &'static [Channel] = &[$(Channel::$name),*];
            pub fn name(self) -> &'static str {
                match self { $(Channel::$name => $css),* }
            }
            fn same(self, a: &Style, b: &Style) -> bool {
                match self { $(Channel::$name => a.$($part).+$([$index])? == b.$($part).+$([$index])?),* }
            }
            fn mixes(self, a: &Style, b: &Style) -> bool {
                match self { $(Channel::$name => a.$($part).+$([$index])?.mixes(&b.$($part).+$([$index])?)),* }
            }
            fn mix(self, out: &mut Style, a: &Style, b: &Style, t: f32, calcs: &mut CalcPool) {
                match self { $(Channel::$name => out.$($part).+$([$index])? = a.$($part).+$([$index])?.mix(&b.$($part).+$([$index])?, t, calcs)),* }
            }
        }
    };
}

channels! {
    Opacity = "opacity": opacity,
    Transform = "transform": transform,
    TransformOrigin = "transform-origin": origin,
    Translate = "translate": translate,
    Scale = "scale": scale,
    Rotate = "rotate": rotate,
    Color = "color": text.color,
    BackgroundPosition = "background-position": layers,
    Background = "background-color": background,
    BorderTopColor = "border-top-color": border_color[0],
    BorderRightColor = "border-right-color": border_color[1],
    BorderBottomColor = "border-bottom-color": border_color[2],
    BorderLeftColor = "border-left-color": border_color[3],
    OutlineColor = "outline-color": outline_color,
    OutlineOffset = "outline-offset": outline_offset,
    OutlineWidth = "outline-width": outline_width,
    BoxShadow = "box-shadow": shadows,
    TopLeft = "border-top-left-radius": radius[0],
    TopRight = "border-top-right-radius": radius[1],
    BottomRight = "border-bottom-right-radius": radius[2],
    BottomLeft = "border-bottom-left-radius": radius[3],
    Visibility = "visibility": text.visible,
    ObjectPosition = "object-position": fit_at,
    Width = "width": layout.size.width,
    Height = "height": layout.size.height,
    MinWidth = "min-width": layout.min_size.width,
    MinHeight = "min-height": layout.min_size.height,
    MaxWidth = "max-width": layout.max_size.width,
    MaxHeight = "max-height": layout.max_size.height,
    Top = "top": layout.inset.top,
    Right = "right": layout.inset.right,
    Bottom = "bottom": layout.inset.bottom,
    Left = "left": layout.inset.left,
    MarginTop = "margin-top": layout.margin.top,
    MarginRight = "margin-right": layout.margin.right,
    MarginBottom = "margin-bottom": layout.margin.bottom,
    MarginLeft = "margin-left": layout.margin.left,
    PaddingTop = "padding-top": layout.padding.top,
    PaddingRight = "padding-right": layout.padding.right,
    PaddingBottom = "padding-bottom": layout.padding.bottom,
    PaddingLeft = "padding-left": layout.padding.left,
    BorderTopWidth = "border-top-width": border_width[0],
    BorderRightWidth = "border-right-width": border_width[1],
    BorderBottomWidth = "border-bottom-width": border_width[2],
    BorderLeftWidth = "border-left-width": border_width[3],
    RowGap = "row-gap": layout.gap.height,
    ColumnGap = "column-gap": layout.gap.width,
    FlexGrow = "flex-grow": layout.flex_grow,
    FlexShrink = "flex-shrink": layout.flex_shrink,
    FlexBasis = "flex-basis": layout.flex_basis,
    Columns = "grid-template-columns": layout.grid_template_columns,
    Rows = "grid-template-rows": layout.grid_template_rows,
    FontSize = "font-size": text.size,
    LineHeight = "line-height": text.line_height,
    LetterSpacing = "letter-spacing": text.letter_spacing,
}

/// The long forms that a property sets, for `transition-property` and `@keyframes`.
fn channels_of(prop: Prop) -> &'static [Channel] {
    use Channel::*;
    macro_rules! map {
        ($($($prop:ident)|+ => [$($channel:ident),*]),* $(,)?) => {
            match prop { $($(Prop::$prop)|+ => &[$($channel),*],)* _ => &[] }
        };
    }
    map! {
        Opacity => [Opacity], Transform => [Transform], TransformOrigin => [TransformOrigin], Translate => [Translate], Scale => [Scale], Rotate => [Rotate],
        Color => [Color], Background => [Background, BackgroundPosition], BackgroundColor => [Background], BackgroundImage | BackgroundPosition | BackgroundPositionX | BackgroundPositionY | BackgroundSize => [BackgroundPosition],
        BoxShadow => [BoxShadow], Visibility => [Visibility],
        ObjectPosition => [ObjectPosition],
        BorderColor => [BorderTopColor, BorderRightColor, BorderBottomColor, BorderLeftColor],
        BorderWidth => [BorderTopWidth, BorderRightWidth, BorderBottomWidth, BorderLeftWidth],
        Border => [BorderTopColor, BorderRightColor, BorderBottomColor, BorderLeftColor, BorderTopWidth, BorderRightWidth, BorderBottomWidth, BorderLeftWidth],
        BorderTop => [BorderTopColor, BorderTopWidth], BorderBottom => [BorderBottomColor, BorderBottomWidth],
        BorderLeft | BorderInlineStart => [BorderLeftColor, BorderLeftWidth], BorderRight | BorderInlineEnd => [BorderRightColor, BorderRightWidth],
        BorderInline => [BorderLeftColor, BorderLeftWidth, BorderRightColor, BorderRightWidth],
        BorderBlock => [BorderTopColor, BorderTopWidth, BorderBottomColor, BorderBottomWidth],
        BorderInlineColor => [BorderLeftColor, BorderRightColor], BorderBlockColor => [BorderTopColor, BorderBottomColor],
        BorderInlineWidth => [BorderLeftWidth, BorderRightWidth], BorderBlockWidth => [BorderTopWidth, BorderBottomWidth],
        BorderTopColor => [BorderTopColor], BorderRightColor | BorderInlineEndColor => [BorderRightColor],
        BorderBottomColor => [BorderBottomColor], BorderLeftColor | BorderInlineStartColor => [BorderLeftColor],
        BorderTopWidth => [BorderTopWidth], BorderRightWidth | BorderInlineEndWidth => [BorderRightWidth],
        BorderBottomWidth => [BorderBottomWidth], BorderLeftWidth | BorderInlineStartWidth => [BorderLeftWidth],
        BorderRadius => [TopLeft, TopRight, BottomRight, BottomLeft],
        BorderTopLeftRadius | BorderStartStartRadius => [TopLeft], BorderTopRightRadius | BorderStartEndRadius => [TopRight],
        BorderBottomRightRadius | BorderEndEndRadius => [BottomRight], BorderBottomLeftRadius | BorderEndStartRadius => [BottomLeft],
        Outline => [OutlineColor, OutlineWidth], OutlineColor => [OutlineColor], OutlineOffset => [OutlineOffset], OutlineWidth => [OutlineWidth],
        Width => [Width], Height => [Height], MinWidth => [MinWidth], MinHeight => [MinHeight], MaxWidth => [MaxWidth], MaxHeight => [MaxHeight],
        Inset => [Top, Right, Bottom, Left], InsetInline => [Left, Right], InsetBlock => [Top, Bottom],
        Top => [Top], Right | InsetInlineEnd => [Right], Bottom => [Bottom], Left | InsetInlineStart => [Left],
        Margin => [MarginTop, MarginRight, MarginBottom, MarginLeft], MarginInline => [MarginLeft, MarginRight], MarginBlock => [MarginTop, MarginBottom],
        MarginTop => [MarginTop], MarginRight | MarginInlineEnd => [MarginRight], MarginBottom => [MarginBottom], MarginLeft | MarginInlineStart => [MarginLeft],
        Padding => [PaddingTop, PaddingRight, PaddingBottom, PaddingLeft], PaddingInline => [PaddingLeft, PaddingRight], PaddingBlock => [PaddingTop, PaddingBottom],
        PaddingTop => [PaddingTop], PaddingRight | PaddingInlineEnd => [PaddingRight], PaddingBottom => [PaddingBottom], PaddingLeft | PaddingInlineStart => [PaddingLeft],
        Gap => [RowGap, ColumnGap], RowGap => [RowGap], ColumnGap => [ColumnGap],
        Flex => [FlexGrow, FlexShrink, FlexBasis], FlexGrow => [FlexGrow], FlexShrink => [FlexShrink], FlexBasis => [FlexBasis],
        GridTemplateColumns => [Columns], GridTemplateRows => [Rows],
        Font => [FontSize, LineHeight], FontSize => [FontSize], LineHeight => [LineHeight], LetterSpacing => [LetterSpacing],
    }
}

/// Properties that change the canvas item and nothing that is drawn in it.
const LIGHT: [Channel; 6] = [Channel::Opacity, Channel::Transform, Channel::TransformOrigin, Channel::Translate, Channel::Scale, Channel::Rotate];

// ---------------------------------------------------------------- running

struct Transition {
    channel: Channel,
    from: Rc<Style>,
    to: Rc<Style>,
    /// `None` until the first frame.
    start: Option<f64>,
    delay: f64,
    duration: f64,
    easing: Easing,
    begun: bool,
    /// The value that a change back returns to, and the part of the way that this transition goes.
    back: Rc<Style>,
    part: f32,
}

impl Transition {
    fn progress(&self, now: f64) -> f32 {
        let time = now - self.start.unwrap_or(now) - self.delay;
        if time < 0.0 { 0.0 } else if self.duration <= 0.0 { 1.0 } else { self.easing.at((time / self.duration).min(1.0) as f32) }
    }
    fn is_over(&self, now: f64) -> bool {
        self.start.is_some_and(|s| now - s >= self.delay + self.duration)
    }
}

type Stops = Vec<(f32, Rc<Style>, Option<Easing>)>;

struct Animation {
    plan: Plan,
    tracks: Vec<(Channel, Stops)>,
    start: Option<f64>,
    /// How far the animation was when it stopped.
    held: Option<f64>,
    iteration: Option<f64>,
    over: bool,
}

impl Animation {
    fn elapsed(&self, now: f64) -> f64 {
        self.held.unwrap_or_else(|| now - self.start.unwrap_or(now)) - f64::from(self.plan.wait)
    }
    fn total(&self) -> f64 {
        if self.plan.length <= 0.0 { 0.0 } else { (f64::from(self.plan.length) * f64::from(self.plan.count)).max(0.0) }
    }
    /// Progress inside the current iteration, with the direction. `None` when the animation has no effect.
    fn progress(&self, now: f64) -> Option<f32> {
        let time = self.elapsed(now);
        let total = self.total();
        if time < 0.0 && !self.plan.fill[0] || time >= total && !self.plan.fill[1] {
            return None;
        }
        let overall = if self.plan.length <= 0.0 {
            if time < 0.0 { 0.0 } else { f64::from(self.plan.count) }
        } else {
            (time.clamp(0.0, total)) / f64::from(self.plan.length)
        };
        let (mut turn, mut t) = (overall.floor(), overall.fract());
        // The end of the last iteration is not the start of another one.
        if time >= total && t == 0.0 && turn > 0.0 {
            (turn, t) = (turn - 1.0, 1.0);
        }
        let odd = turn % 2.0 != 0.0;
        let back = match self.plan.way {
            Way::Normal => false,
            Way::Reverse => true,
            Way::Alternate => odd,
            Way::AlternateReverse => !odd,
        };
        Some(if back { 1.0 - t } else { t } as f32)
    }
    fn apply(&self, out: &mut Style, now: f64, calcs: &mut CalcPool) {
        let Some(t) = self.progress(now) else { return };
        for (channel, stops) in &self.tracks {
            let next = stops.iter().position(|(at, ..)| *at > t).unwrap_or(stops.len()).clamp(1, stops.len() - 1);
            let ((a, from, easing), (b, to, _)) = (&stops[next - 1], &stops[next]);
            let local = if b > a { ((t - a) / (b - a)).clamp(0.0, 1.0) } else { 1.0 };
            channel.mix(out, from, to, easing.as_ref().unwrap_or(&self.plan.curve).at(local), calcs);
            finish(out, *channel, from, to);
        }
    }
}

/// The parts of a style that follow from the property that moved.
fn finish(out: &mut Style, channel: Channel, from: &Style, to: &Style) {
    match channel {
        Channel::Transform | Channel::Translate | Channel::Scale | Channel::Rotate => out.transforms |= from.transforms | to.transforms,
        Channel::BorderTopWidth | Channel::BorderRightWidth | Channel::BorderBottomWidth | Channel::BorderLeftWidth => {
            let [top, right, bottom, left] = crate::paint::borders(out).map(LengthPercentage::from_length);
            out.layout.border = taffy::geometry::Rect { top, right, bottom, left };
        }
        Channel::Opacity => out.opacity = out.opacity.clamp(0.0, 1.0),
        _ => {}
    }
}

impl Effects {
    /// Every style that a movement goes from or to.
    pub fn styles(&self) -> impl Iterator<Item = &Rc<Style>> {
        let runs = self.transitions.iter().flat_map(|r| [&r.from, &r.to, &r.back]);
        let stops = self.animations.iter().flat_map(|a| a.tracks.iter().flat_map(|(_, stops)| stops.iter().map(|(_, style, _)| style)));
        std::iter::once(&self.base).chain(runs).chain(stops)
    }

    /// Whether it changes only what the canvas item itself holds.
    fn is_light(&self) -> bool {
        self.transitions.iter().all(|r| LIGHT.contains(&r.channel)) && self.animations.iter().all(|a| a.tracks.iter().all(|(channel, _)| LIGHT.contains(channel)))
    }
}

/// What moves on one element. `base` is its style without the movement.
pub struct Effects {
    pub base: Rc<Style>,
    transitions: Vec<Transition>,
    animations: Vec<Animation>,
}

impl Engine {
    /// Whether the last layout showed the element. Without that there is nothing to move from.
    fn was_shown(&self, node: NodeId) -> bool {
        let slot = &self.nodes[node as usize];
        slot.layout.is_some() || slot.box_parent != NONE
    }

    /// Starts and stops movements for a new computed style. Returns the style before without movements, and the one to show now.
    pub fn move_to(&mut self, node: NodeId, target: Rc<Style>) -> Rc<Style> {
        let slot = &self.nodes[node as usize];
        let shown = slot.style.clone();
        if slot.effects.is_none() && target.motion.is_none() {
            return if *shown == *target { shown } else { target };
        }
        let known = slot.effects.is_some();
        let mut effects = self.nodes[node as usize].effects.take().unwrap_or_else(|| {
            Box::new(Effects { base: shown.clone(), transitions: Vec::new(), animations: Vec::new() })
        });
        // An equal style keeps its address: nothing below it is computed or drawn again.
        let target = if *effects.base == *target { effects.base.clone() } else { target };
        let changed = !Rc::ptr_eq(&effects.base, &target);
        if changed {
            self.change_transitions(node, &mut effects, &shown, &target);
        }
        if changed || !known {
            self.change_animations(node, &mut effects, &target);
        }
        effects.base = target.clone();
        if effects.transitions.is_empty() && effects.animations.is_empty() {
            return if *shown == *target { shown } else { target };
        }
        let next = self.moved_style(&effects);
        self.nodes[node as usize].effects = Some(effects);
        self.note_moving(node);
        if *shown == *next { shown } else { next }
    }

    fn change_transitions(&mut self, node: NodeId, effects: &mut Effects, shown: &Rc<Style>, target: &Rc<Style>) {
        // A style that only follows the size of its container does not move. What moves already gets the new end.
        if self.settling {
            effects.transitions.iter_mut().for_each(|run| run.to = target.clone());
            return;
        }
        let base = effects.base.clone();
        let old = std::mem::take(&mut effects.transitions);
        let wanted = match &target.motion {
            Some(motion) if self.was_shown(node) && base.outer != Outer::None && target.outer != Outer::None => motion.channels(),
            _ => Vec::new(),
        };
        for run in &old {
            if !wanted.iter().any(|(c, _)| *c == run.channel) {
                self.send_transition(node, "transitioncancel", run);
            }
        }
        let Some(motion) = target.motion.clone() else { return };
        for (channel, index) in wanted {
            let (duration, delay) = (f64::from(nth(&motion.durations, index).max(0.0)), f64::from(nth(&motion.delays, index)));
            let running = old.iter().position(|r| r.channel == channel);
            let mut next = Transition {
                channel,
                from: base.clone(),
                to: target.clone(),
                start: None,
                delay,
                duration,
                easing: nth(&motion.easings, index),
                begun: false,
                back: base.clone(),
                part: 1.0,
            };
            if let Some(run) = running.map(|i| &old[i]) {
                if channel.same(&run.to, target) {
                    effects.transitions.push(Transition { from: run.from.clone(), to: run.to.clone(), easing: run.easing.clone(), back: run.back.clone(), ..*run });
                    continue;
                }
                next.from = shown.clone();
                next.back = shown.clone();
                if channel.same(&run.back, target) {
                    // Half of the way there takes half of the time back.
                    let part = (run.progress(self.motion_now) * run.part + 1.0 - run.part).clamp(0.0, 1.0);
                    next.duration *= f64::from(part);
                    if next.delay < 0.0 {
                        next.delay *= f64::from(part);
                    }
                    next.part = part;
                    next.back = run.to.clone();
                }
                self.send_transition(node, "transitioncancel", run);
            }
            if channel.same(&next.from, target) || !channel.mixes(&next.from, target) {
                continue;
            }
            self.send_transition(node, "transitionrun", &next);
            effects.transitions.push(next);
        }
    }

    fn change_animations(&mut self, node: NodeId, effects: &mut Effects, target: &Rc<Style>) {
        let plans = match &target.motion {
            Some(motion) if target.outer != Outer::None => motion.plans(),
            _ => Vec::new(),
        };
        let mut old = std::mem::take(&mut effects.animations);
        for plan in plans {
            let running = old.iter().position(|a| a.plan.name == plan.name).map(|i| old.remove(i));
            let Some(tracks) = self.tracks(node, target, &plan.name) else { continue };
            let mut next = running.unwrap_or(Animation { plan: plan.clone(), tracks: Vec::new(), start: None, held: None, iteration: None, over: false });
            next.tracks = tracks;
            next.over = false;
            match (plan.paused, next.held) {
                (true, None) => next.held = Some(self.motion_now - next.start.unwrap_or(self.motion_now)),
                (false, Some(held)) => (next.start, next.held) = (Some(self.motion_now - held), None),
                _ => {}
            }
            next.plan = plan;
            effects.animations.push(next);
        }
        for gone in old.iter().filter(|a| a.iteration.is_some() && !a.over) {
            self.send_animation(node, "animationcancel", gone);
        }
    }

    /// Stops of every property in a `@keyframes` rule. Where the ends are missing, the style of the element takes their place.
    fn tracks(&mut self, node: NodeId, base: &Rc<Style>, name: &str) -> Option<Vec<(Channel, Stops)>> {
        let atom = self.atoms.get(name)?;
        let frames = self.sheet.keyframes.get(&atom)?;
        let owner = self.nodes[node as usize].parent;
        let parent = if owner == NONE { base.clone() } else { self.nodes[owner as usize].style.clone() };
        let units = self.units(base.text.size, self.container_size(node, 0));
        let mut out: Vec<(Channel, Stops)> = Vec::new();
        let calcs = self.calcs.clone();
        let mut calcs = calcs.borrow_mut();
        for frame in frames {
            let mut own = (**base).clone();
            let mut easing = None;
            let mut set = Vec::new();
            for decl in frame.decls.iter().filter(|d| d.prop != Prop::Custom) {
                let resolved;
                let toks = if decl.has_var {
                    match value::substitute(&decl.value, &mut |f, name| self.lookup(node, base.vars.as_deref(), true, f, name)) {
                        Some(list) => {
                            resolved = list;
                            &resolved[..]
                        }
                        None => continue,
                    }
                } else {
                    &decl.value[..]
                };
                if decl.prop == Prop::AnimationTiming {
                    easing = toks.first().and_then(|t| Easing::parse(t, &units));
                    continue;
                }
                let mut cx = Cx { units, parent: &parent, calcs: &mut calcs, atoms: &self.atoms };
                if style::apply(&mut own, decl.prop, toks, &mut cx).is_some() {
                    set.extend_from_slice(channels_of(decl.prop));
                }
            }
            let own = Rc::new(own);
            for channel in set {
                let index = out.iter().position(|(c, _)| *c == channel).unwrap_or_else(|| {
                    out.push((channel, Vec::new()));
                    out.len() - 1
                });
                let stop = (frame.offset, own.clone(), easing.clone());
                match out[index].1.last_mut().filter(|(at, ..)| *at == frame.offset) {
                    Some(last) => *last = stop,
                    None => out[index].1.push(stop),
                }
            }
        }
        for (_, stops) in &mut out {
            if stops.first().is_none_or(|(at, ..)| *at > 0.0) {
                stops.insert(0, (0.0, base.clone(), None));
            }
            if stops.last().is_none_or(|(at, ..)| *at < 1.0) {
                stops.push((1.0, base.clone(), None));
            }
        }
        Some(out)
    }

    /// The style with every movement at the time of the current frame.
    fn moved_style(&self, effects: &Effects) -> Rc<Style> {
        let mut out = (*effects.base).clone();
        let mut calcs = self.calcs.borrow_mut();
        for animation in &effects.animations {
            animation.apply(&mut out, self.motion_now, &mut calcs);
        }
        for run in &effects.transitions {
            run.channel.mix(&mut out, &run.from, &run.to, run.progress(self.motion_now), &mut calcs);
            finish(&mut out, run.channel, &run.from, &run.to);
        }
        style::bound(&mut out);
        style::recolour_lines(&mut out);
        Rc::new(out)
    }

    /// Puts a node on the list of what moves, once.
    fn note_moving(&mut self, node: NodeId) {
        let flags = &mut self.nodes[node as usize].flags;
        if *flags & flag::MOVING == 0 {
            *flags |= flag::MOVING;
            self.moving.push(node);
        }
    }

    /// Whether a transition runs that needs only the canvas.
    pub fn slides(&self) -> bool {
        self.moving.iter().any(|node| self.nodes[*node as usize].effects.as_ref().is_some_and(|e| !e.transitions.is_empty() && e.is_light()) && self.was_shown(*node))
    }

    /// Moves everything to the time of this frame.
    pub fn advance_motions(&mut self, now: f64) {
        self.advance(now, false);
    }

    /// Moves what needs neither a style nor a layout.
    pub fn advance_light_motions(&mut self, now: f64) {
        self.advance(now, true);
    }

    fn advance(&mut self, now: f64, only_light: bool) {
        // What started since the last frame was shown at its start, so it has moved for one frame already.
        let begin = now - (now - self.motion_now).clamp(0.0, 1000.0 / 60.0);
        self.motion_now = now;
        self.input.ran = false;
        let mut inherited = false;
        let unseen = std::mem::take(&mut self.unseen);
        let moving = std::mem::take(&mut self.moving);
        for &node in &moving {
            self.nodes[node as usize].flags &= !flag::MOVING;
        }
        for node in moving {
            if self.nodes[node as usize].flags & flag::LIVE == 0 {
                continue;
            }
            let Some(mut effects) = self.nodes[node as usize].effects.take() else { continue };
            if only_light && !(effects.is_light() && self.was_shown(node)) {
                self.nodes[node as usize].effects = Some(effects);
                self.note_moving(node);
                continue;
            }
            let resting = |e: &Effects| e.transitions.is_empty() && e.animations.iter().all(|a| a.over || a.held.is_some() && a.iteration.is_some());
            if self.was_shown(node) && resting(&effects) {
                // It stays in the list, because the animation starts again when the element is hidden and shown.
                self.nodes[node as usize].effects = Some(effects);
                self.note_moving(node);
                continue;
            }
            if !self.was_shown(node) {
                for run in std::mem::take(&mut effects.transitions) {
                    self.send_transition(node, "transitioncancel", &run);
                }
                for animation in &mut effects.animations {
                    (animation.start, animation.iteration, animation.over) = (None, None, false);
                }
                if !effects.animations.is_empty() {
                    self.nodes[node as usize].effects = Some(effects);
                    self.note_moving(node);
                } else {
                    self.nodes[node as usize].style = effects.base;
                }
                continue;
            }
            self.step_animations(node, &mut effects, now, begin);
            let mut runs = std::mem::take(&mut effects.transitions);
            for run in &mut runs {
                let start = *run.start.get_or_insert(begin);
                if !run.begun && now - start >= run.delay {
                    run.begun = true;
                    self.send_transition(node, "transitionstart", run);
                }
                if run.is_over(now) {
                    self.send_transition(node, "transitionend", run);
                }
            }
            runs.retain(|r| !r.is_over(now));
            effects.transitions = runs;
            let next = self.moved_style(&effects);
            if !effects.transitions.is_empty() || !effects.animations.is_empty() {
                self.nodes[node as usize].effects = Some(effects);
                self.note_moving(node);
            }
            let count = self.unseen.len();
            inherited |= self.show(node, next);
            let seen = self.unseen.len() == count;
            self.input.ran |= seen;
            // Nobody can watch a box that the engine made.
            if seen || self.nodes[node as usize].public != 0 {
                self.sights.stir();
            }
        }
        // What stopped out of sight, or came into it, shows where it is now.
        for node in unseen {
            if !self.unseen.contains(&node) {
                self.refresh_item(node);
            }
        }
        if inherited {
            self.restyle();
        }
    }

    fn step_animations(&mut self, node: NodeId, effects: &mut Effects, now: f64, begin: f64) {
        for animation in &mut effects.animations {
            animation.start.get_or_insert(begin);
            let time = animation.elapsed(now);
            if animation.over || time < 0.0 {
                continue;
            }
            let turn = if animation.plan.length > 0.0 { (time / f64::from(animation.plan.length)).floor() } else { 0.0 };
            match animation.iteration {
                None => self.send_animation(node, "animationstart", animation),
                Some(last) if turn > last && time < animation.total() => self.send_animation(node, "animationiteration", animation),
                _ => {}
            }
            animation.iteration = Some(turn);
            if time >= animation.total() {
                animation.over = true;
                self.send_animation(node, "animationend", animation);
            }
        }
    }

    /// Whether nothing of a box without content can show, such as the shine of a placeholder in a page that is not open.
    fn is_out_of_sight(&self, node: NodeId) -> bool {
        let slot = &self.nodes[node as usize];
        if !slot.children.is_empty() || slot.pseudos.iter().any(|p| *p != NONE) {
            return false;
        }
        if !slot.style.text.visible {
            return true;
        }
        let Some([left, top, width, height]) = self.rect(node) else { return false };
        // Shadows, outlines and blurs reach out of their boxes. Pictures often wait for their load right below the window, so others
        // get no more than what rounding takes.
        let margin = if slot.style.shadows.is_empty() && !slot.style.outline_on && slot.style.blur == 0.0 { 1.0 } else { 200.0 };
        left > self.env.width + margin || top > self.env.height + margin || left + width < -margin || top + height < -margin
    }

    /// Puts a moved style on a node. Returns whether the elements below have to be computed again.
    fn show(&mut self, node: NodeId, next: Rc<Style>) -> bool {
        let old = self.nodes[node as usize].style.clone();
        if *old == *next {
            return false;
        }
        self.nodes[node as usize].style = next.clone();
        let light = {
            let mut same = (*next).clone();
            let calcs = &mut CalcPool::default();
            for channel in LIGHT {
                channel.mix(&mut same, &old, &old, 0.0, calcs);
            }
            same.transforms = old.transforms;
            same == *old && (old.transforms != 0) == (next.transforms != 0)
        };
        if light {
            // Only the canvas item changes: no layout, and nothing is drawn again.
            if let Some(painted) = self.nodes[node as usize].layout.as_deref_mut().and_then(|l| l.painted.as_deref_mut()) {
                painted.follow(&old, &next);
            }
            if old.lets_through() != next.lets_through() {
                // Boxes inside with a `z-index` can get another place in the paint order.
                self.paint_dirty = true;
            }
            if self.is_out_of_sight(node) {
                // Each new state of an item makes Godot draw the whole window again.
                self.unseen.push(node);
            } else {
                self.refresh_item(node);
            }
            return false;
        }
        self.changed(node, &old, &next);
        if old.text == next.text {
            return false;
        }
        self.restyle_anonymous(node, &old, &next);
        if self.nodes[node as usize].kind == Kind::Element {
            self.restyle_pseudos(node);
        }
        for index in 0..self.nodes[node as usize].children.len() {
            let child = self.nodes[node as usize].children[index];
            self.mark(child, flag::STYLE);
        }
        true
    }

    /// Id for events and the name of the pseudo element.
    fn motion_target(&self, node: NodeId) -> (u32, &'static str) {
        let slot = &self.nodes[node as usize];
        if slot.kind != Kind::Pseudo {
            return (slot.public, "");
        }
        let owner = &self.nodes[slot.parent as usize];
        (owner.public, if owner.pseudos[0] == node { "::before" } else if owner.pseudos[1] == node { "::after" } else { "::backdrop" })
    }

    fn send_motion(&mut self, node: NodeId, kind: &'static str, name: &str, elapsed: f64) {
        let (id, pseudo) = self.motion_target(node);
        // Animations are common and their listeners are rare, so look before the text is made.
        if id != 0 && self.wanted(self.node_of(id), kind) {
            let fields = format!("\"name\":{},\"elapsed\":{},\"pseudoElement\":\"{pseudo}\"", quoted(name), elapsed / 1000.0);
            self.push_event(kind, id, &fields, Act::None);
        }
    }

    fn send_transition(&mut self, node: NodeId, kind: &'static str, run: &Transition) {
        let elapsed = match kind {
            "transitionend" => run.duration,
            "transitioncancel" => (self.motion_now - run.start.unwrap_or(self.motion_now) - run.delay).max(0.0),
            _ => (-run.delay).clamp(0.0, run.duration),
        };
        self.send_motion(node, kind, run.channel.name(), elapsed);
    }

    fn send_animation(&mut self, node: NodeId, kind: &'static str, animation: &Animation) {
        let time = animation.elapsed(self.motion_now).max(0.0);
        let elapsed = match kind {
            "animationstart" => f64::from(-animation.plan.wait).clamp(0.0, animation.total()),
            "animationiteration" => (time / f64::from(animation.plan.length)).floor() * f64::from(animation.plan.length),
            "animationend" => animation.total(),
            _ => time,
        };
        self.send_motion(node, kind, &animation.plan.name, elapsed);
    }
}

