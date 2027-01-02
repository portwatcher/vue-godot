//! `getComputedStyle()`: resolved values as text, in the form that Chrome gives.

use crate::dom::{Kind, NONE};
use crate::engine::Engine;
use crate::lists::Look;
use crate::motion::{Easing, Motion, Way};
use crate::style::{LineLook, line, Align, Case, Fit, LineHeight, Lp, Outer, Prop, Scheme, Style, VAlign};
use crate::value::{Calc, Rgba, Tok, Unit};
use taffy::geometry::Rect;
use taffy::style::{AlignContent, AlignItems, BoxSizing, CompactLength, Display, FlexDirection, FlexWrap, Overflow, Position};

fn num(v: f32) -> String {
    let text = format!("{:.4}", v);
    let text = text.trim_end_matches('0').trim_end_matches('.');
    if text == "-0" { "0".into() } else { text.into() }
}

fn px(v: f32) -> String {
    format!("{}px", num(v))
}

fn rgb(c: Rgba) -> String {
    let c = c.clamped();
    let [r, g, b] = [c.r, c.g, c.b].map(|v| (v * 255.0).round() as u8);
    if c.a >= 1.0 { format!("rgb({r}, {g}, {b})") } else { format!("rgba({r}, {g}, {b}, {})", num((c.a * 1000.0).round() / 1000.0)) }
}

fn lp(v: Lp) -> String {
    match (v.px, v.pct) {
        (px_, 0.0) => px(px_),
        (0.0, pct) => format!("{}%", num(pct)),
        (px_, pct) => format!("calc({}% {} {})", num(pct), if px_ < 0.0 { "-" } else { "+" }, px(px_.abs())),
    }
}

/// Four sides or corners in the shortest form.
fn four(list: [String; 4]) -> String {
    let [t, r, b, l] = list;
    if l != r {
        format!("{t} {r} {b} {l}")
    } else if b != t {
        format!("{t} {r} {b}")
    } else if r != t {
        format!("{t} {r}")
    } else {
        t
    }
}

fn two(a: String, b: String) -> String {
    if a == b { a } else { format!("{a} {b}") }
}

fn overflow(v: Overflow) -> &'static str {
    match v {
        Overflow::Visible => "visible",
        Overflow::Clip => "clip",
        Overflow::Hidden => "hidden",
        Overflow::Scroll => "auto",
    }
}

fn items(v: AlignItems) -> &'static str {
    [
        (AlignItems::NORMAL, "normal"), (AlignItems::START, "start"), (AlignItems::END, "end"), (AlignItems::SELF_START, "self-start"),
        (AlignItems::SELF_END, "self-end"), (AlignItems::FLEX_START, "flex-start"), (AlignItems::FLEX_END, "flex-end"),
        (AlignItems::CENTER, "center"), (AlignItems::BASELINE, "baseline"), (AlignItems::STRETCH, "stretch"),
    ].iter().find(|(k, _)| *k == v).map_or("normal", |(_, name)| name)
}

fn content(v: AlignContent) -> &'static str {
    [
        (AlignContent::NORMAL, "normal"), (AlignContent::START, "start"), (AlignContent::END, "end"), (AlignContent::FLEX_START, "flex-start"),
        (AlignContent::FLEX_END, "flex-end"), (AlignContent::CENTER, "center"), (AlignContent::STRETCH, "stretch"),
        (AlignContent::SPACE_BETWEEN, "space-between"), (AlignContent::SPACE_AROUND, "space-around"), (AlignContent::SPACE_EVENLY, "space-evenly"),
    ].iter().find(|(k, _)| *k == v).map_or("normal", |(_, name)| name)
}

fn display(s: &Style) -> &'static str {
    let inline = s.outer == Outer::Inline;
    match (s.outer, s.layout.display) {
        (Outer::None, _) => "none",
        (Outer::Contents, _) => "contents",
        (_, Display::Flex) => if inline { "inline-flex" } else { "flex" },
        (_, Display::Grid) => if inline { "inline-grid" } else { "grid" },
        (_, Display::FlowRoot) => if inline { "inline-block" } else { "flow-root" },
        _ if s.list_item => "list-item",
        _ => if inline { "inline" } else { "block" },
    }
}

fn easing(e: &Easing) -> String {
    match e {
        e if *e == Easing::EASE => "ease".into(),
        Easing::Bezier([0.0, 0.0, 1.0, 1.0]) => "linear".into(),
        Easing::Bezier([0.42, 0.0, 1.0, 1.0]) => "ease-in".into(),
        Easing::Bezier([0.0, 0.0, 0.58, 1.0]) => "ease-out".into(),
        Easing::Bezier([0.42, 0.0, 0.58, 1.0]) => "ease-in-out".into(),
        Easing::Bezier(p) => format!("cubic-bezier({})", p.map(num).join(", ")),
        Easing::Steps(n, false, true) => format!("steps({})", num(*n)),
        Easing::Steps(n, start, end) => {
            format!("steps({}, {})", num(*n), if *start && *end { "jump-both" } else if *start { "start" } else { "jump-none" })
        }
        Easing::Linear(points) => {
            format!("linear({})", points.iter().map(|(x, y)| format!("{} {}%", num(*y), num(x * 100.0))).collect::<Vec<_>>().join(", "))
        }
    }
}

fn list<T>(values: &[T], one: impl Fn(&T) -> String) -> String {
    values.iter().map(one).collect::<Vec<_>>().join(", ")
}

fn motion(m: &Motion, prop: Prop) -> String {
    let time = |ms: &f32| format!("{}s", num(ms / 1000.0));
    let names = |names: &[std::rc::Rc<str>]| if names.is_empty() { "none".into() } else { list(names, |n| n.to_string()) };
    match prop {
        Prop::TransitionProperty => names(&m.properties),
        Prop::TransitionDuration => list(&m.durations, time),
        Prop::TransitionDelay => list(&m.delays, time),
        Prop::TransitionTiming => list(&m.easings, easing),
        Prop::AnimationName => names(&m.names),
        Prop::AnimationDuration => list(&m.lengths, time),
        Prop::AnimationDelay => list(&m.waits, time),
        Prop::AnimationTiming => list(&m.curves, easing),
        Prop::AnimationCount => list(&m.counts, |c| if c.is_finite() { num(*c) } else { "infinite".into() }),
        Prop::AnimationDirection => list(&m.ways, |w| {
            match w {
                Way::Normal => "normal",
                Way::Reverse => "reverse",
                Way::Alternate => "alternate",
                Way::AlternateReverse => "alternate-reverse",
            }
            .into()
        }),
        Prop::AnimationFill => list(&m.fills, |f| {
            match f {
                [false, false] => "none",
                [false, true] => "forwards",
                [true, false] => "backwards",
                _ => "both",
            }
            .into()
        }),
        _ => list(&m.paused, |p| if *p { "paused".into() } else { "running".into() }),
    }
}

fn unit(unit: Unit) -> &'static str {
    match unit {
        Unit::Px => "px", Unit::Em => "em", Unit::Rem => "rem", Unit::Ex => "ex", Unit::Ch => "ch", Unit::Lh => "lh",
        Unit::Vw => "vw", Unit::Vh => "vh", Unit::Vmin => "vmin", Unit::Vmax => "vmax", Unit::Cqw => "cqw", Unit::Cqh => "cqh",
        Unit::Deg => "deg", Unit::Rad => "rad", Unit::Turn => "turn", Unit::S => "s", Unit::Ms => "ms", Unit::Fr => "fr", Unit::Unknown => "",
    }
}

/// Text of a custom property. The spaces can differ from the source.
fn text(toks: &[Tok]) -> String {
    let mut out = String::new();
    for tok in toks {
        if !out.is_empty() && *tok != Tok::Comma {
            out.push(' ');
        }
        match tok {
            Tok::Ident(w) => out.push_str(w),
            Tok::Str(s) => out.push_str(&crate::input::quoted(s)),
            Tok::Hash(h) => out.push_str(&format!("#{h}")),
            Tok::Num(n) => out.push_str(&num(*n)),
            Tok::Pct(n) => out.push_str(&format!("{}%", num(*n))),
            Tok::Dim(n, u) => out.push_str(&format!("{}{}", num(*n), unit(*u))),
            Tok::Func(name, args) => out.push_str(&format!("{name}({})", text(args))),
            Tok::Paren(args) => out.push_str(&format!("({})", text(args))),
            Tok::Comma => out.push(','),
            Tok::Slash => out.push('/'),
            Tok::Delim(c) => out.push(*c),
        }
    }
    out
}

impl Engine {
    fn length_text(&self, v: CompactLength) -> String {
        match v.tag() {
            CompactLength::LENGTH_TAG => px(v.value()),
            CompactLength::PERCENT_TAG => format!("{}%", num(v.value() * 100.0)),
            CompactLength::FR_TAG => format!("{}fr", num(v.value())),
            CompactLength::MIN_CONTENT_TAG => "min-content".into(),
            CompactLength::MAX_CONTENT_TAG => "max-content".into(),
            CompactLength::FIT_CONTENT_KEYWORD_TAG => "fit-content".into(),
            CompactLength::STRETCH_TAG => "stretch".into(),
            CompactLength::CONTENT_TAG => "content".into(),
            _ if v.is_plain_calc() => match self.calcs.borrow().get(v.calc_value()) {
                Calc::Lin { px, pct } => lp(Lp { px, pct }),
                // Two sizes of the parent give the straight part of the function.
                calc => lp(Lp { px: calc.resolve(0.0), pct: calc.resolve(100.0) - calc.resolve(0.0) }),
            },
            _ => "auto".into(),
        }
    }

    /// The value of a property after layout. Empty for a property that the engine does not know.
    pub fn computed(&mut self, id: u32, name: &str, pseudo: u8) -> String {
        self.update();
        let mut node = self.node_of(id);
        if node == NONE || self.nodes[node as usize].kind != Kind::Element {
            return String::new();
        }
        if pseudo != 0 {
            node = self.nodes[node as usize].pseudos[usize::from(pseudo) - 1];
            if node == NONE {
                return String::new();
            }
        }
        let style = self.nodes[node as usize].style.clone();
        let s = &*style;
        if name.starts_with("--") {
            let value = self.atoms.get(name).and_then(|atom| self.lookup(node, s.vars.as_deref(), true, "var", self.atoms.name(atom)));
            return value.map(|v| text(&v)).unwrap_or_default();
        }
        let l = &s.layout;
        let used = self.nodes[node as usize].layout.as_deref().map(|b| b.layout);
        let edge = |r: Rect<f32>| [r.top, r.right, r.bottom, r.left].map(px);
        let padding = used.map_or_else(|| [l.padding.top, l.padding.right, l.padding.bottom, l.padding.left].map(|v| self.length_text(v.into_raw())), |u| edge(u.padding));
        let margin = used.map_or_else(|| [l.margin.top, l.margin.right, l.margin.bottom, l.margin.left].map(|v| self.length_text(v.into_raw())), |u| edge(u.margin));
        let inset = [l.inset.top, l.inset.right, l.inset.bottom, l.inset.left].map(|v| self.length_text(v.into_raw()));
        let border = crate::paint::borders(s).map(px);
        let lines = s.border_look.map(|look| match look {
            LineLook::None => "none".to_string(),
            LineLook::Solid => "solid".into(),
            LineLook::Dashed => "dashed".into(),
            LineLook::Dotted => "dotted".into(),
        });
        let radius = |i: usize| two(lp(s.radius[i][0]), lp(s.radius[i][1]));
        let side = |value: f32, padding: f32, border: f32| if l.box_sizing == BoxSizing::BorderBox { px(value) } else { px((value - padding - border).max(0.0)) };
        let limit = |v: CompactLength, none: &str| if v.is_auto() { none.to_string() } else { self.length_text(v) };
        let none = Motion::default();
        let pick = |list: &[String; 4], i: usize| list[i].clone();
        match Prop::parse(name) {
            Prop::Display => display(s).into(),
            Prop::Position => match l.position {
                Position::Static => "static",
                Position::Relative => "relative",
                Position::Absolute => "absolute",
                Position::Fixed => "fixed",
                Position::Sticky => "sticky",
            }
            .into(),
            Prop::BoxSizing => if l.box_sizing == BoxSizing::BorderBox { "border-box".into() } else { "content-box".into() },
            Prop::Visibility => if s.text.visible { "visible".into() } else { "hidden".into() },
            Prop::Opacity => num(s.opacity),
            Prop::Filter => if s.blur > 0.0 { format!("blur({})", px(s.blur)) } else { "none".into() },
            Prop::ZIndex => s.z_index.map_or("auto".into(), |z| z.to_string()),
            Prop::Order => s.order.to_string(),
            Prop::Direction => if l.direction == taffy::style::Direction::Rtl { "rtl".into() } else { "ltr".into() },
            Prop::Width => used.map_or_else(|| self.length_text(l.size.width.into_raw()), |u| side(u.size.width, u.padding.left + u.padding.right, u.border.left + u.border.right)),
            Prop::Height => used.map_or_else(|| self.length_text(l.size.height.into_raw()), |u| side(u.size.height, u.padding.top + u.padding.bottom, u.border.top + u.border.bottom)),
            Prop::MinWidth => limit(l.min_size.width.into_raw(), "auto"),
            Prop::MinHeight => limit(l.min_size.height.into_raw(), "auto"),
            Prop::MaxWidth => limit(l.max_size.width.into_raw(), "none"),
            Prop::MaxHeight => limit(l.max_size.height.into_raw(), "none"),
            Prop::AspectRatio => l.aspect_ratio.map_or("auto".into(), |r| format!("{} / 1", num(r))),
            Prop::Inset => four(inset),
            Prop::Top => pick(&inset, 0),
            Prop::Right | Prop::InsetInlineEnd => pick(&inset, 1),
            Prop::Bottom => pick(&inset, 2),
            Prop::Left | Prop::InsetInlineStart => pick(&inset, 3),
            Prop::Margin => four(margin),
            Prop::MarginTop => pick(&margin, 0),
            Prop::MarginRight | Prop::MarginInlineEnd => pick(&margin, 1),
            Prop::MarginBottom => pick(&margin, 2),
            Prop::MarginLeft | Prop::MarginInlineStart => pick(&margin, 3),
            Prop::Padding => four(padding),
            Prop::PaddingTop => pick(&padding, 0),
            Prop::PaddingRight | Prop::PaddingInlineEnd => pick(&padding, 1),
            Prop::PaddingBottom => pick(&padding, 2),
            Prop::PaddingLeft | Prop::PaddingInlineStart => pick(&padding, 3),
            Prop::BorderWidth => four(border),
            Prop::BorderTopWidth => pick(&border, 0),
            Prop::BorderRightWidth => pick(&border, 1),
            Prop::BorderBottomWidth => pick(&border, 2),
            Prop::BorderLeftWidth => pick(&border, 3),
            Prop::BorderStyle => four(lines),
            Prop::BorderTopStyle => pick(&lines, 0),
            Prop::BorderRightStyle => pick(&lines, 1),
            Prop::BorderBottomStyle => pick(&lines, 2),
            Prop::BorderLeftStyle => pick(&lines, 3),
            Prop::BorderColor => four(s.border_color.map(rgb)),
            Prop::BorderTopColor => rgb(s.border_color[0]),
            Prop::BorderRightColor => rgb(s.border_color[1]),
            Prop::BorderBottomColor => rgb(s.border_color[2]),
            Prop::BorderLeftColor => rgb(s.border_color[3]),
            Prop::BorderRadius => {
                let (across, down) = (four(s.radius.map(|c| lp(c[0]))), four(s.radius.map(|c| lp(c[1]))));
                if across == down { across } else { format!("{across} / {down}") }
            }
            Prop::BorderTopLeftRadius => radius(0),
            Prop::BorderTopRightRadius => radius(1),
            Prop::BorderBottomRightRadius => radius(2),
            Prop::BorderBottomLeftRadius => radius(3),
            Prop::Overflow => two(overflow(l.overflow.x).into(), overflow(l.overflow.y).into()),
            Prop::OverflowX => overflow(l.overflow.x).into(),
            Prop::OverflowY => overflow(l.overflow.y).into(),
            Prop::FlexDirection => match l.flex_direction {
                FlexDirection::Row => "row",
                FlexDirection::RowReverse => "row-reverse",
                FlexDirection::Column => "column",
                FlexDirection::ColumnReverse => "column-reverse",
            }
            .into(),
            Prop::FlexWrap => match l.flex_wrap {
                FlexWrap::NoWrap => "nowrap",
                FlexWrap::Wrap => "wrap",
                FlexWrap::WrapReverse => "wrap-reverse",
            }
            .into(),
            Prop::FlexGrow => num(l.flex_grow),
            Prop::FlexShrink => num(l.flex_shrink),
            Prop::FlexBasis => self.length_text(l.flex_basis.into_raw()),
            Prop::Gap => two(self.length_text(l.gap.height.into_raw()), self.length_text(l.gap.width.into_raw())),
            Prop::RowGap => self.length_text(l.gap.height.into_raw()),
            Prop::ColumnGap => self.length_text(l.gap.width.into_raw()),
            Prop::AlignItems => items(l.align_items).into(),
            Prop::JustifyItems => items(l.justify_items).into(),
            Prop::AlignSelf => l.align_self.map_or("auto", items).into(),
            Prop::JustifySelf => l.justify_self.map_or("auto", items).into(),
            Prop::AlignContent => content(l.align_content).into(),
            Prop::JustifyContent => content(l.justify_content).into(),
            Prop::Color => rgb(s.text.color),
            Prop::FontSize => px(s.text.size),
            Prop::FontFamily => s.text.family.split(',').map(|f| if f.contains(' ') { format!("\"{f}\"") } else { f.into() }).collect::<Vec<_>>().join(", "),
            Prop::FontWeight => s.text.weight.to_string(),
            Prop::FontStyle => if s.text.italic { "italic".into() } else { "normal".into() },
            Prop::LineHeight => match s.text.line_height {
                LineHeight::Normal => "normal".into(),
                LineHeight::Factor(f) => px(f * s.text.size),
                LineHeight::Px(v) => px(v),
            },
            Prop::LetterSpacing => if s.text.letter_spacing == 0.0 { "normal".into() } else { px(s.text.letter_spacing) },
            Prop::TextAlign => match s.text.align {
                Align::Start => "start",
                Align::End => "end",
                Align::Center => "center",
                Align::Left => "left",
                Align::Right => "right",
                Align::Justify => "justify",
            }
            .into(),
            Prop::TextTransform => match s.text.case {
                Case::None => "none",
                Case::Upper => "uppercase",
                Case::Lower => "lowercase",
                Case::Capitalize => "capitalize",
            }
            .into(),
            Prop::WhiteSpace => match (s.text.nowrap, s.text.preserve) {
                (false, false) => "normal",
                (true, false) => "nowrap",
                (true, true) => "pre",
                (false, true) => "pre-wrap",
            }
            .into(),
            Prop::TextOverflow => if s.ellipsis { "ellipsis".into() } else { "clip".into() },
            Prop::TextDecorationLine => {
                let names = [(line::UNDER, "underline"), (line::OVER, "overline"), (line::THROUGH, "line-through")];
                let on: Vec<&str> = names.iter().filter(|(bit, _)| s.decoration.lines & bit != 0).map(|(_, name)| *name).collect();
                if on.is_empty() { "none".into() } else { on.join(" ") }
            }
            Prop::TextDecorationColor => rgb(s.decoration.color.unwrap_or(s.text.color)),
            Prop::ListStyleType => match s.text.list.as_deref().map_or(&Look::Disc, |l| &l.look) {
                Look::None => "none".into(),
                Look::Disc => "disc".into(),
                Look::Circle => "circle".into(),
                Look::Square => "square".into(),
                Look::Disclosure { open } => if *open { "disclosure-open".into() } else { "disclosure-closed".into() },
                Look::Number(name) => name.to_string(),
                Look::Text(text) => crate::input::quoted(text),
            },
            Prop::ListStylePosition => if s.text.list.as_deref().is_some_and(|l| l.inside) { "inside".into() } else { "outside".into() },
            Prop::VerticalAlign => match s.vertical_align {
                VAlign::Baseline => "baseline".into(),
                VAlign::Top => "top".into(),
                VAlign::Middle => "middle".into(),
                VAlign::Bottom => "bottom".into(),
                VAlign::Shift(v) => px(v),
            },
            Prop::Content => s.content.as_deref().map_or("normal".into(), crate::input::quoted),
            Prop::BackgroundColor => rgb(s.background),
            Prop::BoxShadow => {
                let one = |v: &crate::style::Shadow| {
                    format!("{} {} {} {} {}{}", rgb(v.color), px(v.x), px(v.y), px(v.blur), px(v.spread), if v.inset { " inset" } else { "" })
                };
                if s.shadows.is_empty() { "none".into() } else { list(&s.shadows, one) }
            }
            Prop::TextShadow => s.text.shadows.as_deref().map_or("none".into(), |all| {
                list(all, |v: &crate::style::Shadow| format!("{} {} {} {}", rgb(v.color), px(v.x), px(v.y), px(v.blur)))
            }),
            Prop::OutlineWidth => px(if s.outline_on { s.outline_width } else { 0.0 }),
            Prop::OutlineStyle => if s.outline_on { "solid".into() } else { "none".into() },
            Prop::OutlineColor => rgb(s.outline_color),
            Prop::OutlineOffset => px(s.outline_offset),
            Prop::Transform if s.transforms & 1 == 0 => "none".into(),
            Prop::Transform => {
                let size = used.map_or([0.0; 2], |u| [u.size.width, u.size.height]);
                let at = |v: Lp, side: f32| v.px + v.pct * 0.01 * side;
                let t = &s.transform;
                let (sin, cos) = t.rotate.to_radians().sin_cos();
                let m = [cos * t.sx, sin * t.sx, -sin * t.sy, cos * t.sy, at(t.tx, size[0]), at(t.ty, size[1])];
                format!("matrix({})", m.map(num).join(", "))
            }
            Prop::TransformOrigin => match used {
                Some(u) => format!("{} {}", px(s.origin.0.at(u.size.width)), px(s.origin.1.at(u.size.height))),
                None => format!("{} {}", lp(s.origin.0), lp(s.origin.1)),
            },
            Prop::Translate if s.transforms & 2 == 0 => "none".into(),
            Prop::Translate => if s.translate.1 == Lp::default() { lp(s.translate.0) } else { format!("{} {}", lp(s.translate.0), lp(s.translate.1)) },
            Prop::Scale if s.transforms & 4 == 0 => "none".into(),
            Prop::Scale => two(num(s.scale.0), num(s.scale.1)),
            Prop::Rotate if s.transforms & 8 == 0 => "none".into(),
            Prop::Rotate => format!("{}deg", num(s.rotate)),
            Prop::PointerEvents => if s.text.pointer_events { "auto".into() } else { "none".into() },
            Prop::UserSelect => crate::style::USER_SELECT[usize::from(s.text.select)].into(),
            Prop::Cursor => crate::style::CURSORS[usize::from(s.text.cursor)].0.into(),
            Prop::ScrollbarColor => self.bar_colors(node).map_or("auto".into(), |[thumb, track]| format!("{} {}", rgb(thumb), rgb(track))),
            Prop::ScrollbarWidth => crate::style::BAR_WIDTHS[usize::from(s.bar_width)].into(),
            Prop::ColorScheme => match s.text.scheme {
                Scheme::Normal => "normal",
                Scheme::Light => "light",
                Scheme::Dark => "dark",
                Scheme::Both => "light dark",
            }
            .into(),
            Prop::ScrollSnapType => match s.snap_type {
                [false, false] => "none",
                [true, false] => "x mandatory",
                [false, true] => "y mandatory",
                [true, true] => "both mandatory",
            }
            .into(),
            Prop::ScrollSnapAlign => {
                let name = |snap| crate::style::SNAPS.iter().find(|(_, s)| *s == snap).map_or("none", |(name, _)| name);
                let [inline, block] = s.snap_align.map(name);
                if inline == block { block.into() } else { format!("{block} {inline}") }
            }
            Prop::ScrollSnapStop => if s.snap_stop { "always".into() } else { "normal".into() },
            Prop::ScrollBehavior => if s.smooth_scroll { "smooth".into() } else { "auto".into() },
            Prop::CaretColor => rgb(s.text.caret.unwrap_or(s.text.color)),
            Prop::AccentColor => s.text.accent.map_or_else(|| "auto".into(), rgb),
            Prop::ObjectFit => match s.fit {
                Fit::Fill => "fill",
                Fit::Contain => "contain",
                Fit::Cover => "cover",
                Fit::None => "none",
                Fit::ScaleDown => "scale-down",
            }
            .into(),
            Prop::ObjectPosition => format!("{} {}", lp(s.fit_at.0), lp(s.fit_at.1)),
            prop @ (Prop::TransitionProperty | Prop::TransitionDuration | Prop::TransitionDelay | Prop::TransitionTiming
            | Prop::AnimationName | Prop::AnimationDuration | Prop::AnimationDelay | Prop::AnimationTiming | Prop::AnimationCount
            | Prop::AnimationDirection | Prop::AnimationFill | Prop::AnimationPlayState) => motion(s.motion.as_deref().unwrap_or(&none), prop),
            _ => String::new(),
        }
    }
}
