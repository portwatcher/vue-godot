//! Computed style and how declarations change it.

use crate::atoms::{Atom, Atoms};
use crate::container::Containment;
use crate::counters::{self, Counters};
use crate::background::{self, Layers};
use crate::lists::{self, List};
use crate::motion::Motion;
use crate::value::*;
use crate::vector::{Ink, Paint};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use taffy::geometry::{Line, MinMax, Rect, Size};
use taffy::prelude::{FromLength, TaffyAuto, TaffyZero};
use taffy::style::{
    AlignContent, AlignItems, BoxSizing, CalcHandle, CompactLength, Dimension, Direction, Display as TDisplay, FlexDirection,
    FlexWrap, GridAutoFlow, GridPlacement, GridTemplateArea, GridTemplateAreas, GridTemplateComponent,
    GridTemplateRepetition, LengthPercentage, LengthPercentageAuto, MaxTrackSizingFunction, MinTrackSizingFunction,
    Overflow, Position, RepetitionCount, Style as TStyle, TrackSizingFunction,
};

pub type Ident = String;

macro_rules! props {
    ($($variant:ident = $name:literal $(| $alias:literal)*),* $(,)?) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq)]
        pub enum Prop { Unknown, Custom, $($variant),* }
        impl Prop {
            pub fn parse(name: &str) -> Prop {
                match name { $($name $(| $alias)* => Prop::$variant,)* _ => Prop::Unknown }
            }
            pub fn name(self) -> &'static str {
                match self { $(Prop::$variant => $name,)* _ => "" }
            }
            /// Names of every property the engine reads.
            pub const NAMES: &'static [&'static str] = &[$($name $(, $alias)*),*];
        }
    };
}

props! {
    All = "all", Display = "display", Position = "position", BoxSizing = "box-sizing", Visibility = "visibility",
    Opacity = "opacity", Filter = "filter", ZIndex = "z-index", Order = "order", Direction = "direction",
    Width = "width" | "inline-size", Height = "height" | "block-size",
    MinWidth = "min-width" | "min-inline-size", MinHeight = "min-height" | "min-block-size",
    MaxWidth = "max-width" | "max-inline-size", MaxHeight = "max-height" | "max-block-size",
    AspectRatio = "aspect-ratio",
    Inset = "inset", InsetInline = "inset-inline", InsetBlock = "inset-block",
    Top = "top" | "inset-block-start", Bottom = "bottom" | "inset-block-end", Left = "left", Right = "right",
    InsetInlineStart = "inset-inline-start", InsetInlineEnd = "inset-inline-end",
    Margin = "margin", MarginInline = "margin-inline", MarginBlock = "margin-block",
    MarginTop = "margin-top" | "margin-block-start", MarginBottom = "margin-bottom" | "margin-block-end",
    MarginLeft = "margin-left", MarginRight = "margin-right",
    MarginInlineStart = "margin-inline-start", MarginInlineEnd = "margin-inline-end",
    Padding = "padding", PaddingInline = "padding-inline", PaddingBlock = "padding-block",
    PaddingTop = "padding-top" | "padding-block-start", PaddingBottom = "padding-bottom" | "padding-block-end",
    PaddingLeft = "padding-left", PaddingRight = "padding-right",
    PaddingInlineStart = "padding-inline-start", PaddingInlineEnd = "padding-inline-end",
    Isolation = "isolation", Appearance = "appearance", WebkitAppearance = "-webkit-appearance",
    Border = "border", BorderWidth = "border-width", BorderStyle = "border-style", BorderColor = "border-color",
    BorderInline = "border-inline", BorderBlock = "border-block",
    BorderTop = "border-top" | "border-block-start", BorderBottom = "border-bottom" | "border-block-end",
    BorderLeft = "border-left", BorderRight = "border-right",
    BorderInlineStart = "border-inline-start", BorderInlineEnd = "border-inline-end",
    BorderInlineWidth = "border-inline-width", BorderBlockWidth = "border-block-width",
    BorderInlineStyle = "border-inline-style", BorderBlockStyle = "border-block-style",
    BorderInlineColor = "border-inline-color", BorderBlockColor = "border-block-color",
    BorderTopWidth = "border-top-width" | "border-block-start-width",
    BorderBottomWidth = "border-bottom-width" | "border-block-end-width",
    BorderLeftWidth = "border-left-width", BorderRightWidth = "border-right-width",
    BorderInlineStartWidth = "border-inline-start-width", BorderInlineEndWidth = "border-inline-end-width",
    BorderTopStyle = "border-top-style" | "border-block-start-style",
    BorderBottomStyle = "border-bottom-style" | "border-block-end-style",
    BorderLeftStyle = "border-left-style", BorderRightStyle = "border-right-style",
    BorderInlineStartStyle = "border-inline-start-style", BorderInlineEndStyle = "border-inline-end-style",
    BorderTopColor = "border-top-color" | "border-block-start-color",
    BorderBottomColor = "border-bottom-color" | "border-block-end-color",
    BorderLeftColor = "border-left-color", BorderRightColor = "border-right-color",
    BorderInlineStartColor = "border-inline-start-color", BorderInlineEndColor = "border-inline-end-color",
    BorderRadius = "border-radius",
    BorderTopLeftRadius = "border-top-left-radius", BorderTopRightRadius = "border-top-right-radius",
    BorderBottomRightRadius = "border-bottom-right-radius", BorderBottomLeftRadius = "border-bottom-left-radius",
    BorderStartStartRadius = "border-start-start-radius", BorderStartEndRadius = "border-start-end-radius",
    BorderEndEndRadius = "border-end-end-radius", BorderEndStartRadius = "border-end-start-radius",
    Overflow = "overflow", OverflowX = "overflow-x", OverflowY = "overflow-y",
    Flex = "flex", FlexDirection = "flex-direction", FlexWrap = "flex-wrap", FlexFlow = "flex-flow",
    FlexGrow = "flex-grow", FlexShrink = "flex-shrink", FlexBasis = "flex-basis",
    Gap = "gap", RowGap = "row-gap", ColumnGap = "column-gap",
    AlignItems = "align-items", AlignSelf = "align-self", AlignContent = "align-content",
    JustifyItems = "justify-items", JustifySelf = "justify-self", JustifyContent = "justify-content",
    PlaceItems = "place-items", PlaceSelf = "place-self", PlaceContent = "place-content",
    GridTemplateColumns = "grid-template-columns", GridTemplateRows = "grid-template-rows",
    GridTemplateAreas = "grid-template-areas", GridAutoFlow = "grid-auto-flow",
    GridAutoColumns = "grid-auto-columns", GridAutoRows = "grid-auto-rows",
    GridColumn = "grid-column", GridRow = "grid-row", GridArea = "grid-area",
    GridColumnStart = "grid-column-start", GridColumnEnd = "grid-column-end",
    GridRowStart = "grid-row-start", GridRowEnd = "grid-row-end",
    Color = "color", Font = "font", FontSize = "font-size", FontFamily = "font-family", FontWeight = "font-weight",
    FontStyle = "font-style", FontVariantNumeric = "font-variant-numeric", LineHeight = "line-height", LetterSpacing = "letter-spacing",
    TextAlign = "text-align", TextTransform = "text-transform", WhiteSpace = "white-space", TextWrap = "text-wrap" | "text-wrap-mode", TextWrapStyle = "text-wrap-style",
    OverscrollBehavior = "overscroll-behavior", OverscrollBehaviorX = "overscroll-behavior-x" | "overscroll-behavior-inline",
    OverscrollBehaviorY = "overscroll-behavior-y" | "overscroll-behavior-block",
    ScrollSnapType = "scroll-snap-type", ScrollSnapAlign = "scroll-snap-align", ScrollSnapStop = "scroll-snap-stop",
    ClipPath = "clip-path", TouchAction = "touch-action", ScrollBehavior = "scroll-behavior", CaretColor = "caret-color", AccentColor = "accent-color",
    TextOverflow = "text-overflow", OverflowWrap = "overflow-wrap" | "word-wrap", WordBreak = "word-break", LineBreak = "line-break",
    LineClamp = "-webkit-line-clamp" | "line-clamp", TextDecoration = "text-decoration",
    TextDecorationLine = "text-decoration-line", TextDecorationColor = "text-decoration-color",
    TextDecorationThickness = "text-decoration-thickness", UnderlineOffset = "text-underline-offset", VerticalAlign = "vertical-align", Content = "content",
    CounterReset = "counter-reset", CounterIncrement = "counter-increment", CounterSet = "counter-set",
    ListStyle = "list-style", ListStyleType = "list-style-type", ListStylePosition = "list-style-position",
    Background = "background", BackgroundColor = "background-color", BackgroundImage = "background-image",
    BackgroundPosition = "background-position", BackgroundPositionX = "background-position-x", BackgroundPositionY = "background-position-y", BackgroundSize = "background-size", BackgroundRepeat = "background-repeat",
    BackgroundClip = "background-clip" | "-webkit-background-clip",
    Mask = "mask" | "-webkit-mask", MaskImage = "mask-image" | "-webkit-mask-image", MaskPosition = "mask-position" | "-webkit-mask-position",
    MaskSize = "mask-size" | "-webkit-mask-size", MaskRepeat = "mask-repeat" | "-webkit-mask-repeat", MaskComposite = "mask-composite",
    Float = "float", ContainerProp = "container", ContainerType = "container-type", ContainerName = "container-name",
    Fill = "fill", Stroke = "stroke", StrokeWidth = "stroke-width",
    BoxShadow = "box-shadow", TextShadow = "text-shadow", Outline = "outline", OutlineWidth = "outline-width", OutlineStyle = "outline-style",
    OutlineColor = "outline-color", OutlineOffset = "outline-offset",
    Transform = "transform", TransformOrigin = "transform-origin" | "-webkit-transform-origin", Translate = "translate", Scale = "scale", Rotate = "rotate",
    PointerEvents = "pointer-events", UserSelect = "user-select" | "-webkit-user-select", Cursor = "cursor",
    ScrollbarColor = "scrollbar-color", ScrollbarWidth = "scrollbar-width", ColorScheme = "color-scheme",
    ObjectFit = "object-fit", ObjectPosition = "object-position",
    Transition = "transition", TransitionProperty = "transition-property", TransitionDuration = "transition-duration",
    TransitionDelay = "transition-delay", TransitionTiming = "transition-timing-function",
    Animation = "animation", AnimationName = "animation-name", AnimationDuration = "animation-duration",
    AnimationDelay = "animation-delay", AnimationTiming = "animation-timing-function", AnimationCount = "animation-iteration-count",
    AnimationDirection = "animation-direction", AnimationFill = "animation-fill-mode", AnimationPlayState = "animation-play-state",
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outer { None, Block, Inline, Contents }

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Align { Start, End, Center, Left, Right, Justify }

impl Align {
    /// Whether a line that is not full begins somewhere else than on the left.
    pub fn moves(self) -> bool {
        matches!(self, Align::Center | Align::End | Align::Right)
    }

    /// How far a line begins from the left, with this much room left.
    pub fn shift(self, free: f32) -> f32 {
        match self {
            Align::Center => (free / 2.0).max(0.0),
            Align::End | Align::Right => free.max(0.0),
            _ => 0.0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Case { None, Upper, Lower, Capitalize }

impl Case {
    /// `text-transform`. With `keeps_count` each letter stays one letter, because the caret of a text control counts them.
    pub fn apply(self, text: String, keeps_count: bool) -> String {
        let single = |c: char, mut out: std::char::ToUppercase| out.next().filter(|_| out.next().is_none()).unwrap_or(c);
        match self {
            Case::None => text,
            Case::Upper if keeps_count => text.chars().map(|c| single(c, c.to_uppercase())).collect(),
            Case::Upper => text.to_uppercase(),
            Case::Lower if keeps_count => text.chars().map(|c| if c.to_lowercase().count() == 1 { c.to_lowercase().next().unwrap_or(c) } else { c }).collect(),
            Case::Lower => text.to_lowercase(),
            Case::Capitalize => {
                let (mut start, mut out) = (true, String::with_capacity(text.len()));
                for c in text.chars() {
                    match begins_word(c, &mut start) {
                        true if keeps_count => out.push(single(c, c.to_uppercase())),
                        true => out.extend(c.to_uppercase()),
                        false => out.push(c),
                    }
                }
                out
            }
        }
    }

    /// How many letters each letter becomes, without `keeps_count`.
    pub fn widths(self, text: impl Iterator<Item = char>) -> impl Iterator<Item = usize> {
        let mut start = true;
        text.map(move |c| match self {
            Case::None => 1,
            Case::Upper => c.to_uppercase().count(),
            Case::Lower => c.to_lowercase().count(),
            Case::Capitalize if begins_word(c, &mut start) => c.to_uppercase().count(),
            Case::Capitalize => 1,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum VAlign { Baseline, Top, Middle, Bottom, Shift(f32) }

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum LineHeight { Normal, Factor(f32), Px(f32) }

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Shadow { pub x: f32, pub y: f32, pub blur: f32, pub spread: f32, pub color: Rgba, pub inset: bool }

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fit { Fill, Contain, Cover, None, ScaleDown }

impl Shadow {
    pub fn is_visible(&self) -> bool {
        self.color.a > 0.0 && [self.x, self.y, self.blur, self.spread] != [0.0; 4]
    }
}

/// Whether `capitalize` changes the letter. `start` says it for the letter after it.
fn begins_word(c: char, start: &mut bool) -> bool {
    let upper = *start && c.is_alphabetic();
    *start = !c.is_alphanumeric() && c != '\'';
    upper
}

/// The keywords of `scrollbar-width`.
pub const BAR_WIDTHS: [&str; 3] = ["auto", "thin", "none"];

/// `color-scheme`, without `only`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scheme { Normal, Light, Dark, Both }

impl Scheme {
    pub fn is_dark(self, prefers_dark: bool) -> bool {
        self == Scheme::Dark || self == Scheme::Both && prefers_dark
    }
}

/// The keywords of `cursor`, each with the closest `Control.CursorShape` of Godot.
pub const CURSORS: [(&str, u8); 36] = [
    ("auto", 0), ("default", 0), ("none", 0), ("context-menu", 0), ("help", 16), ("pointer", 2), ("progress", 5), ("wait", 4),
    ("cell", 3), ("crosshair", 3), ("text", 1), ("vertical-text", 1), ("alias", 0), ("copy", 0), ("move", 13), ("no-drop", 8),
    ("not-allowed", 8), ("grab", 7), ("grabbing", 6), ("e-resize", 10), ("n-resize", 9), ("ne-resize", 11), ("nw-resize", 12),
    ("s-resize", 9), ("se-resize", 12), ("sw-resize", 11), ("w-resize", 10), ("ew-resize", 10), ("ns-resize", 9),
    ("nesw-resize", 11), ("nwse-resize", 12), ("col-resize", 15), ("row-resize", 14), ("all-scroll", 13), ("zoom-in", 2),
    ("zoom-out", 2),
];

/// The keywords of `user-select`. Only `none` has a meaning of its own.
pub const USER_SELECT: [&str; 5] = ["auto", "text", "all", "contain", "none"];

/// Inherited values that the element sets itself, of those that `handed` can change without a look at the rules.
pub mod own {
    pub const VISIBILITY: u8 = 1;
    pub const POINTER_EVENTS: u8 = 2;
}

/// Inherited values.
#[derive(Debug, Clone, PartialEq)]
pub struct Text {
    pub color: Rgba,
    pub family: Rc<str>,
    /// The nearest `lang` attribute. It picks the system font of Chinese, Japanese and Korean text.
    pub lang: Rc<str>,
    pub size: f32,
    pub weight: u16,
    pub italic: bool,
    pub line_height: LineHeight,
    pub letter_spacing: f32,
    /// Bits of `host::features`.
    pub features: u32,
    pub align: Align,
    pub case: Case,
    pub nowrap: bool,
    pub preserve: bool,
    pub breaks: WordBreak,
    /// Bits of `host::line_break`.
    pub line_break: u32,
    pub overflow_wrap: OverflowWrap,
    pub wrap_style: WrapStyle,
    pub visible: bool,
    pub pointer_events: bool,
    /// Index in `CURSORS`.
    pub cursor: u8,
    /// Index in `USER_SELECT`.
    pub select: u8,
    /// `None` is `auto`: the text colour.
    pub caret: Option<Rgba>,
    /// `None` is `auto`: the blue of browsers.
    pub accent: Option<Rgba>,
    /// `scrollbar-color`, the thumb and the track. As written, because `currentcolor` in it is the colour of each element that
    /// inherits it.
    pub bar_color: Option<Rc<[Tok; 2]>>,
    /// Only the scroll bars look at it.
    pub scheme: Scheme,
    /// `None` is `auto`.
    pub underline_offset: Option<f32>,
    /// The lines of this element and of those around it.
    pub lines: Option<Rc<[TextLine]>>,
    /// `text-shadow`, the one in front first.
    pub shadows: Option<Rc<[Shadow]>>,
    /// `list-style`. None is a disc outside.
    pub list: Option<Rc<List>>,
}

pub mod line {
    pub const UNDER: u8 = 1;
    pub const OVER: u8 = 2;
    pub const THROUGH: u8 = 4;
}

/// `text-decoration` of one element, without its colour when that is `currentcolor`.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Decoration {
    /// Bits of `line`.
    pub lines: u8,
    pub color: Option<Rgba>,
    pub thickness: Option<f32>,
}

/// Lines that go through the text of an element and everything in it, as the element looks that asks for them.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TextLine {
    pub lines: u8,
    pub color: Rgba,
    pub thickness: f32,
    /// From the baseline to the top of an underline.
    pub offset: f32,
    /// Half of the thickness before it became whole pixels, which places a line through the text.
    pub half: f32,
}

/// `word-break`. `BreakWord` is the old name of `overflow-wrap: anywhere`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum WordBreak { Normal, KeepAll, BreakAll, BreakWord }

/// Only `Anywhere` also makes the smallest width of a text smaller.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum OverflowWrap { Normal, BreakWord, Anywhere }

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum WrapStyle { Auto, Balance, Pretty }

impl Text {
    /// The user can mark it with the mouse and copy it.
    pub fn is_selectable(&self) -> bool {
        self.visible && USER_SELECT[usize::from(self.select)] != "none"
    }

    pub fn same_layout(&self, other: &Text) -> bool {
        self.size == other.size
            && self.weight == other.weight
            && self.italic == other.italic
            && self.line_height == other.line_height
            && self.letter_spacing == other.letter_spacing
            && self.features == other.features
            && self.align == other.align
            && self.case == other.case
            && self.nowrap == other.nowrap
            && self.preserve == other.preserve
            && self.breaks == other.breaks
            && self.line_break == other.line_break
            && self.overflow_wrap == other.overflow_wrap
            && self.wrap_style == other.wrap_style
            && self.family == other.family
            && self.lang == other.lang
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Transform { pub tx: Lp, pub ty: Lp, pub sx: f32, pub sy: f32, pub rotate: f32 }

/// How a border is drawn. The other styles of CSS count as solid.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LineLook { None, Solid, Dashed, Dotted }

impl LineLook {
    pub fn shows(self) -> bool {
        self != LineLook::None
    }
}

/// Pixels plus a percentage of the box itself.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Lp { pub px: f32, pub pct: f32 }

impl Lp {
    /// `basis` is what 100 % means.
    pub fn at(self, basis: f32) -> f32 {
        self.px + self.pct * 0.01 * basis
    }
}

impl Transform {
    pub const IDENTITY: Transform =
        Transform { tx: Lp { px: 0.0, pct: 0.0 }, ty: Lp { px: 0.0, pct: 0.0 }, sx: 1.0, sy: 1.0, rotate: 0.0 };
}

/// A value of `scroll-snap-align`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Snap {
    None,
    Start,
    Center,
    End,
}
pub const SNAPS: [(&str, Snap); 4] = [("none", Snap::None), ("start", Snap::Start), ("center", Snap::Center), ("end", Snap::End)];

#[derive(Debug, Clone, PartialEq)]
pub struct Style {
    pub text: Text,
    /// Bits of `own`.
    pub own: u8,
    pub outer: Outer,
    /// It would be inline-level without its absolute position. That decides where it stands without `top` and `left`.
    pub was_inline: bool,
    /// `display: list-item`.
    pub list_item: bool,
    pub layout: TStyle<Ident>,
    pub order: i32,
    pub z_index: Option<i32>,
    pub opacity: f32,
    pub background: Rgba,
    /// Gradients. Most elements have none.
    pub layers: Option<Rc<Layers>>,
    /// `mask`. It works when it has images, also when none of them can be drawn: the element is then invisible.
    pub mask: Option<Rc<Layers>>,
    /// `fill` and `stroke` from CSS, for `<svg>` and its shapes.
    pub ink: Option<Rc<Ink>>,
    /// Boxes do not float yet, but a floating `<legend>` is a plain child of its `<fieldset>`.
    pub floats: bool,
    pub container: Containment,
    /// Names, separated by spaces.
    pub container_name: Option<Rc<str>>,
    pub border_color: [Rgba; 4],
    pub border_width: [f32; 4],
    pub border_look: [LineLook; 4],
    /// Standard deviation of `filter: blur()`. Only pictures are drawn with it.
    pub blur: f32,
    /// `isolation: isolate`.
    pub isolates: bool,
    /// Not drawn as the system does: `appearance: none`, or a progress bar whose background or border the page sets.
    pub plain: bool,
    /// Horizontal and vertical radius of each corner, clockwise from the top left one.
    pub radius: [[Lp; 2]; 4],
    pub shadows: Rc<[Shadow]>,
    pub outline_width: f32,
    pub outline_on: bool,
    pub outline_color: Rgba,
    pub outline_offset: f32,
    pub transform: Transform,
    /// `transform-origin`, for the four properties together.
    pub origin: (Lp, Lp),
    pub translate: (Lp, Lp),
    pub scale: (f32, f32),
    pub rotate: f32,
    pub ellipsis: bool,
    pub line_clamp: u32,
    pub decoration: Decoration,
    pub vertical_align: VAlign,
    pub content: Option<Rc<str>>,
    pub counters: Option<Rc<Counters>>,
    pub clips: bool,
    /// Corners of `clip-path: polygon()`. It cuts the background only.
    pub polygon: Option<Rc<[(Lp, Lp)]>>,
    /// Axes where a scroll does not go on to the parent.
    pub contain_scroll: [bool; 2],
    /// `overscroll-behavior: none`: nothing shows at the end of the content.
    pub plain_edge: [bool; 2],
    /// Axes that a finger may scroll, each toward the start and toward the end.
    pub pan: [[bool; 2]; 2],
    /// Axes on which a swipe ends at a place that a child asks for.
    pub snap_type: [bool; 2],
    /// Where a box wants to be in the scroll port, for each axis.
    pub snap_align: [Snap; 2],
    /// No swipe goes past this box.
    pub snap_stop: bool,
    pub smooth_scroll: bool,
    /// Index in `BAR_WIDTHS`.
    pub bar_width: u8,
    /// One bit for each transform property that is not `none`: the box holds its fixed and absolute descendants.
    pub transforms: u8,
    pub fit: Fit,
    /// `object-position`.
    pub fit_at: (Lp, Lp),
    /// Transitions and animations. Most elements have none.
    pub motion: Option<Rc<Motion>>,
    pub vars: Option<Rc<Vars>>,
}

/// Calls `see` with every value of the pool that a layout style points at.
pub fn calcs_of(style: &TStyle<Ident>, see: &mut impl FnMut(CalcHandle)) {
    let mut one = |raw: CompactLength| {
        if raw.has_calc() {
            see(raw.calc_value());
        }
    };
    for size in [style.size.width, style.size.height, style.flex_basis] {
        one(size.into_raw());
    }
    for rect in [&style.inset, &style.margin] {
        [rect.top, rect.right, rect.bottom, rect.left].into_iter().for_each(|v| one(v.into_raw()));
    }
    for limit in [&style.min_size, &style.max_size] {
        [limit.width, limit.height].into_iter().for_each(|v| one(v.into_raw()));
    }
    for rect in [&style.padding, &style.border] {
        [rect.top, rect.right, rect.bottom, rect.left].into_iter().for_each(|v| one(v.into_raw()));
    }
    [style.gap.width, style.gap.height].into_iter().for_each(|v| one(v.into_raw()));
    let mut track = |t: &TrackSizingFunction| {
        one(t.min.into_raw());
        one(t.max.into_raw());
    };
    for part in style.grid_template_rows.iter().chain(&style.grid_template_columns) {
        match part {
            GridTemplateComponent::Single(t) => track(t),
            GridTemplateComponent::Repeat(repeat) => repeat.tracks.iter().for_each(&mut track),
        }
    }
    style.grid_auto_rows.iter().chain(&style.grid_auto_columns).for_each(track);
}

impl Style {
    /// Whether a box looks the same with the other style. `pointer-events` does not show.
    pub fn looks_like(&self, other: &Style) -> bool {
        if self.text.pointer_events == other.text.pointer_events && self.own == other.own {
            return self == other;
        }
        let mut same = self.clone();
        (same.text.pointer_events, same.own) = (other.text.pointer_events, other.own);
        same == *other
    }

    /// Whether the box is the containing block of the fixed and absolute boxes inside.
    pub fn holds_fixed(&self) -> bool {
        self.transforms != 0 || self.blur > 0.0
    }

    /// Whether a box with this style shows more than its content.
    pub fn is_decorated(&self) -> bool {
        self.background.a > 0.0
            || self.layers.is_some()
            || !self.shadows.is_empty()
            || self.outline_on
            || self.border_look.iter().zip(&self.border_width).any(|(look, width)| look.shows() && *width > 0.0)
    }

    /// Same boxes and same text shape: a change between the two needs paint only.
    pub fn same_layout(&self, other: &Style) -> bool {
        self.outer == other.outer
            && self.was_inline == other.was_inline
            && self.layout == other.layout
            && self.holds_fixed() == other.holds_fixed()
            && self.order == other.order
            && self.text.same_layout(&other.text)
            && self.floats == other.floats
            && self.container == other.container
            && self.ellipsis == other.ellipsis
            && self.plain == other.plain
            && self.line_clamp == other.line_clamp
            && self.vertical_align == other.vertical_align
            && self.content == other.content
            && self.counters == other.counters
    }
}

/// Custom properties. A level exists only where an element declares some.
#[derive(Debug)]
pub struct Vars {
    pub parent: Option<Rc<Vars>>,
    /// Sorted by name. `None` is the guaranteed-invalid value (`initial`).
    pub own: Vec<(Atom, Option<Toks>)>,
}

impl PartialEq for Vars {
    fn eq(&self, other: &Vars) -> bool {
        self.own == other.own && Vars::same(&self.parent, &other.parent)
    }
}

impl Vars {
    /// Levels are shared, so most comparisons end at the pointer.
    fn same(a: &Option<Rc<Vars>>, b: &Option<Rc<Vars>>) -> bool {
        match (a, b) {
            (Some(a), Some(b)) => Rc::ptr_eq(a, b) || a == b,
            (None, None) => true,
            _ => false,
        }
    }

    pub fn find(&self, name: Atom) -> Option<&Option<Toks>> {
        let mut level = Some(self);
        while let Some(vars) = level {
            if let Ok(index) = vars.own.binary_search_by_key(&name, |(n, _)| *n) {
                return Some(&vars.own[index].1);
            }
            level = vars.parent.as_deref();
        }
        None
    }
}

pub fn initial_text() -> Text {
    Text {
        color: Rgba::BLACK,
        family: "".into(),
        lang: "".into(),
        size: 16.0,
        weight: 400,
        italic: false,
        line_height: LineHeight::Normal,
        letter_spacing: 0.0,
        features: 0,
        align: Align::Start,
        case: Case::None,
        nowrap: false,
        preserve: false,
        breaks: WordBreak::Normal,
        line_break: 0,
        overflow_wrap: OverflowWrap::Normal,
        wrap_style: WrapStyle::Auto,
        visible: true,
        pointer_events: true,
        cursor: 0,
        select: 0,
        caret: None,
        accent: None,
        bar_color: None,
        scheme: Scheme::Normal,
        underline_offset: None,
        shadows: None,
        lines: None,
        list: None,
    }
}

pub fn initial(text: Text, vars: Option<Rc<Vars>>) -> Style {
    let current = text.color;
    let mut layout = TStyle::<Ident>::DEFAULT;
    layout.display = TDisplay::Block;
    layout.box_sizing = BoxSizing::ContentBox;
    layout.flex_shrink = 1.0;
    Style {
        text,
        own: 0,
        outer: Outer::Inline,
        was_inline: false,
        list_item: false,
        layout,
        order: 0,
        z_index: None,
        opacity: 1.0,
        background: Rgba::TRANSPARENT,
        border_color: [current; 4],
        border_width: [3.0; 4],
        border_look: [LineLook::None; 4],
        blur: 0.0,
        isolates: false,
        plain: false,
        radius: [[Lp::default(); 2]; 4],
        shadows: Rc::new([]),
        outline_width: 3.0,
        outline_on: false,
        outline_color: current,
        outline_offset: 0.0,
        transform: Transform::IDENTITY,
        origin: (Lp { px: 0.0, pct: 50.0 }, Lp { px: 0.0, pct: 50.0 }),
        translate: (Lp::default(), Lp::default()),
        scale: (1.0, 1.0),
        rotate: 0.0,
        ellipsis: false,
        line_clamp: 0,
        decoration: Decoration::default(),
        vertical_align: VAlign::Baseline,
        content: None,
        counters: None,
        clips: false,
        polygon: None,
        layers: None,
        mask: None,
        ink: None,
        floats: false,
        container: Containment::Normal,
        container_name: None,
        contain_scroll: [false; 2],
        plain_edge: [false; 2],
        pan: [[true; 2]; 2],
        snap_type: [false; 2],
        snap_align: [Snap::None; 2],
        snap_stop: false,
        smooth_scroll: false,
        bar_width: 0,
        transforms: 0,
        fit: Fit::Fill,
        fit_at: (Lp { px: 0.0, pct: 50.0 }, Lp { px: 0.0, pct: 50.0 }),
        motion: None,
        vars,
    }
}

/// Interned non-foldable `calc()` values, addressed by Taffy handles.
#[derive(Default)]
pub struct CalcPool {
    items: Vec<Option<Calc>>,
    free: Vec<usize>,
    /// Place of a value by its hash. Two values with one hash only cost a second place.
    places: HashMap<u64, usize>,
    /// Number of values that asks for the next `sweep`.
    limit: usize,
}

impl CalcPool {
    fn find(&self, handle: CalcHandle) -> Option<&Calc> {
        let found = self.items.get((handle.to_bits() >> 8) as usize - 1)?.as_ref();
        debug_assert!(found.is_some(), "a style outside `Engine::sweep_calcs` holds this value");
        found
    }

    pub fn get(&self, handle: CalcHandle) -> Calc {
        self.find(handle).cloned().unwrap_or(Calc::Lin { px: 0.0, pct: 0.0 })
    }

    pub fn handle(&mut self, calc: Calc) -> CalcHandle {
        let hash = calc.hash();
        let index = match self.places.get(&hash) {
            Some(&index) if self.items[index].as_ref() == Some(&calc) => index,
            _ => {
                let index = self.free.pop().unwrap_or_else(|| {
                    self.items.push(None);
                    self.items.len() - 1
                });
                self.items[index] = Some(calc);
                self.places.insert(hash, index);
                index
            }
        };
        CalcHandle::from_bits((index as u64 + 1) << 8)
    }

    pub fn resolve(&self, handle: CalcHandle, basis: f32) -> f32 {
        self.find(handle).map_or(0.0, |c| c.resolve(basis))
    }

    pub fn len(&self) -> usize {
        self.items.len() - self.free.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn is_full(&self) -> bool {
        self.len() > self.limit.max(256)
    }

    /// Forgets every value that is not in `used`.
    pub fn sweep(&mut self, used: &HashSet<CalcHandle>) {
        let mut used: Vec<usize> = used.iter().map(|h| (h.to_bits() >> 8) as usize - 1).collect();
        used.sort_unstable();
        self.free.clear();
        for index in 0..self.items.len() {
            if used.binary_search(&index).is_err() {
                self.items[index] = None;
                self.free.push(index);
            }
        }
        let items = &self.items;
        self.places.retain(|_, index| items[*index].is_some());
        self.limit = self.len() * 2;
    }
}

/// Everything a declaration needs besides the style it changes.
pub struct Cx<'a> {
    pub units: Units,
    pub parent: &'a Style,
    pub calcs: &'a mut CalcPool,
    pub atoms: &'a Atoms,
}

fn lp(cx: &mut Cx, tok: &Tok) -> Option<LengthPercentage> {
    Some(match length(tok, &cx.units)? {
        Calc::Lin { px, pct } if pct == 0.0 => LengthPercentage::length(px),
        Calc::Lin { px, pct } if px == 0.0 => LengthPercentage::percent(pct * 0.01),
        calc => LengthPercentage::calc(cx.calcs.handle(calc)),
    })
}

/// A value that cannot be negative: a negative number makes the declaration invalid, a negative result of `calc()` counts as 0.
fn at_least_zero(tok: &Tok) -> Option<&Tok> {
    match tok {
        Tok::Num(n) | Tok::Pct(n) | Tok::Dim(n, _) if *n < 0.0 => None,
        _ => Some(tok),
    }
}

/// A padding or a gap.
fn inner(cx: &mut Cx, tok: &Tok) -> Option<LengthPercentage> {
    Some(match length(at_least_zero(tok)?, &cx.units)? {
        Calc::Lin { px, pct } if pct == 0.0 => LengthPercentage::length(px.max(0.0)),
        Calc::Lin { px, pct } if px == 0.0 => LengthPercentage::percent(pct.max(0.0) * 0.01),
        calc @ Calc::Lin { px, pct } if px > 0.0 && pct > 0.0 => LengthPercentage::calc(cx.calcs.handle(calc)),
        calc => LengthPercentage::calc(cx.calcs.handle(Calc::Max(vec![Calc::Lin { px: 0.0, pct: 0.0 }, calc]))),
    })
}

fn lpa(cx: &mut Cx, tok: &Tok) -> Option<LengthPercentageAuto> {
    match tok {
        Tok::Ident(w) if &**w == "auto" => Some(LengthPercentageAuto::AUTO),
        _ => lp(cx, tok).map(Into::into),
    }
}

fn dimension(cx: &mut Cx, tok: &Tok) -> Option<Dimension> {
    Some(match tok {
        Tok::Ident(w) => match &**w {
            "auto" | "none" => Dimension::auto(),
            "min-content" => Dimension::min_content(),
            "max-content" => Dimension::max_content(),
            "fit-content" => Dimension::fit_content(),
            "stretch" | "-webkit-fill-available" => Dimension::stretch(),
            "content" => Dimension::content(),
            _ => return None,
        },
        _ => match length(at_least_zero(tok)?, &cx.units)? {
            // The layout keeps the result of a `calc()` at 0 or more.
            Calc::Lin { px, pct } if px == 0.0 || pct == 0.0 => inner(cx, tok)?.into(),
            _ => lp(cx, tok)?.into(),
        },
    })
}

/// A minimum or maximum. The layout replaces the keywords of a width by numbers. The minimum and maximum height of
/// the content are no limits.
fn limit(cx: &mut Cx, tok: &Tok, across: bool) -> Option<LengthPercentageAuto> {
    let value = match word(Some(tok)) {
        "stretch" | "-webkit-fill-available" => Dimension::percent(1.0),
        "min-content" | "max-content" | "fit-content" if !across => Dimension::auto(),
        "content" => return None,
        _ => dimension(cx, tok)?,
    };
    // SAFETY: `Dimension` and `LengthPercentageAuto` wrap the same tagged length; min/max sizes accept the keywords.
    Some(unsafe { LengthPercentageAuto::from_raw(value.into_raw()) })
}

pub fn small(tok: &Tok, u: &Units) -> Option<Lp> {
    match length(tok, u)? {
        Calc::Lin { px, pct } => Some(Lp { px, pct }),
        _ => None,
    }
}

pub fn word(tok: Option<&Tok>) -> &str {
    match tok {
        Some(Tok::Ident(w)) => w,
        _ => "",
    }
}

fn align_items(toks: &[Tok]) -> Option<AlignItems> {
    let (safe, rest) = match word(toks.first()) {
        "safe" => (true, &toks[1..]),
        "unsafe" => (false, &toks[1..]),
        _ => (false, toks),
    };
    let base = match word(rest.first()) {
        "normal" => AlignItems::NORMAL,
        "start" | "left" => AlignItems::START,
        "end" | "right" => AlignItems::END,
        "self-start" => AlignItems::SELF_START,
        "self-end" => AlignItems::SELF_END,
        "flex-start" => AlignItems::FLEX_START,
        "flex-end" => AlignItems::FLEX_END,
        "center" => AlignItems::CENTER,
        "baseline" | "first" | "last" => AlignItems::BASELINE,
        "stretch" => AlignItems::STRETCH,
        _ => return None,
    };
    Some(if safe { base.with_safety(taffy::style::AlignmentSafety::Safe) } else { base })
}

fn align_self(toks: &[Tok]) -> Option<Option<AlignItems>> {
    if word(toks.first()) == "auto" { Some(None) } else { align_items(toks).map(Some) }
}

fn align_content(toks: &[Tok]) -> Option<AlignContent> {
    let (safe, rest) = match word(toks.first()) {
        "safe" => (true, &toks[1..]),
        "unsafe" => (false, &toks[1..]),
        _ => (false, toks),
    };
    let base = match word(rest.first()) {
        "normal" => AlignContent::NORMAL,
        "start" | "left" | "baseline" => AlignContent::START,
        "end" | "right" => AlignContent::END,
        "flex-start" => AlignContent::FLEX_START,
        "flex-end" => AlignContent::FLEX_END,
        "center" => AlignContent::CENTER,
        "stretch" => AlignContent::STRETCH,
        "space-between" => AlignContent::SPACE_BETWEEN,
        "space-around" => AlignContent::SPACE_AROUND,
        "space-evenly" => AlignContent::SPACE_EVENLY,
        _ => return None,
    };
    Some(if safe { base.with_safety(taffy::style::AlignmentSafety::Safe) } else { base })
}

/// Expands one to four values to top, right, bottom, left.
fn sides<T: Clone>(toks: &[Tok], mut parse: impl FnMut(&Tok) -> Option<T>) -> Option<[T; 4]> {
    let v = toks.iter().map(&mut parse).collect::<Option<Vec<T>>>()?;
    Some(match &v[..] {
        [a] => [a.clone(), a.clone(), a.clone(), a.clone()],
        [a, b] => [a.clone(), b.clone(), a.clone(), b.clone()],
        [a, b, c] => [a.clone(), b.clone(), c.clone(), b.clone()],
        [a, b, c, d] => [a.clone(), b.clone(), c.clone(), d.clone()],
        _ => return None,
    })
}

fn pair<T: Clone>(toks: &[Tok], parse: impl FnMut(&Tok) -> Option<T>) -> Option<(T, T)> {
    let [a, b, _, _] = if toks.len() <= 2 { sides(toks, parse)? } else { return None };
    Some((a, b))
}

const T: usize = 0;
const R: usize = 1;
const B: usize = 2;
const L: usize = 3;

fn rect_mut<V>(rect: &mut Rect<V>, side: usize) -> &mut V {
    match side {
        T => &mut rect.top,
        R => &mut rect.right,
        B => &mut rect.bottom,
        _ => &mut rect.left,
    }
}

fn line_width(tok: &Tok, u: &Units) -> Option<f32> {
    match word(Some(tok)) {
        "thin" => Some(1.0),
        "medium" => Some(3.0),
        "thick" => Some(5.0),
        // Chrome snaps to whole device pixels, but never a visible line to zero.
        _ => px(at_least_zero(tok)?, u).map(|w| if w > 0.0 && w < 1.0 { 1.0 } else { w.floor().max(0.0) }),
    }
}

fn line_style(tok: &Tok) -> Option<LineLook> {
    match word(Some(tok)) {
        "none" | "hidden" => Some(LineLook::None),
        "dashed" => Some(LineLook::Dashed),
        "dotted" => Some(LineLook::Dotted),
        "solid" | "double" | "groove" | "ridge" | "inset" | "outset" | "auto" => Some(LineLook::Solid),
        _ => None,
    }
}

fn border(style: &mut Style, toks: &[Tok], which: &[usize], u: &Units) -> Option<()> {
    let (mut width, mut look, mut paint) = (3.0, LineLook::None, style.text.color);
    for tok in toks {
        if let Some(w) = line_width(tok, u) {
            width = w;
        } else if let Some(s) = line_style(tok) {
            look = s;
        } else {
            paint = color(tok, style.text.color, u)?;
        }
    }
    for &side in which {
        style.border_width[side] = width;
        style.border_look[side] = look;
        style.border_color[side] = paint;
    }
    Some(())
}

fn placement(toks: &[Tok]) -> Option<GridPlacement<Ident>> {
    let mut span = false;
    let mut count: Option<f32> = None;
    let mut name: Option<Ident> = None;
    for tok in toks {
        match tok {
            Tok::Ident(w) if &**w == "auto" => return Some(GridPlacement::Auto),
            Tok::Ident(w) if &**w == "span" => span = true,
            Tok::Ident(w) => name = Some(w.to_string()),
            Tok::Num(n) => count = Some(*n),
            _ => return None,
        }
    }
    Some(match (span, count, name) {
        (true, n, None) => GridPlacement::Span(n.unwrap_or(1.0) as u16),
        (true, n, Some(name)) => GridPlacement::NamedSpan(name, n.unwrap_or(1.0) as u16),
        (false, Some(n), None) => taffy::style_helpers::line(n as i16),
        (false, Some(n), Some(name)) if n as i16 != 0 => GridPlacement::NamedLine(name, n as i16),
        // 0 means "no number": only then does taffy look for an area of that name before a line.
        (false, None, Some(name)) => GridPlacement::NamedLine(name, 0),
        _ => return None,
    })
}

/// The end of a shorthand that leaves it out: a lone custom identifier names both edges, the rest is automatic.
fn omitted_end(start: &GridPlacement<Ident>) -> GridPlacement<Ident> {
    if matches!(start, GridPlacement::NamedLine(_, 0)) { start.clone() } else { GridPlacement::Auto }
}

fn placement_line(toks: &[Tok]) -> Option<Line<GridPlacement<Ident>>> {
    let mut parts = toks.split(|t| *t == Tok::Slash);
    let start = placement(parts.next()?)?;
    let end = match parts.next() {
        Some(part) => placement(part)?,
        None => omitted_end(&start),
    };
    Some(Line { start, end })
}

fn track(cx: &mut Cx, tok: &Tok) -> Option<TrackSizingFunction> {
    let raw = |cx: &mut Cx, tok: &Tok| -> Option<CompactLength> {
        Some(match tok {
            Tok::Dim(v, Unit::Fr) => CompactLength::fr(*v),
            _ => dimension(cx, tok)?.into_raw(),
        })
    };
    if let Tok::Func(name, args) = tok {
        if &**name == "minmax" {
            let mut parts = split_commas(args);
            let min = raw(cx, parts.next()?.first()?)?;
            let max = raw(cx, parts.next()?.first()?)?;
            // SAFETY: both wrap the same tagged length, checked by `raw`.
            return Some(MinMax { min: unsafe { min_track(min) }, max: unsafe { max_track(max) } });
        }
        if &**name == "fit-content" {
            let Calc::Lin { px, pct } = length(args.first()?, &cx.units)? else { return None };
            let max = if pct != 0.0 {
                MaxTrackSizingFunction::fit_content_percent(pct * 0.01)
            } else {
                MaxTrackSizingFunction::fit_content_px(px)
            };
            return Some(MinMax { min: MinTrackSizingFunction::AUTO, max });
        }
    }
    let value = raw(cx, tok)?;
    let min = if value.is_fr() { MinTrackSizingFunction::AUTO } else { unsafe { min_track(value) } };
    Some(MinMax { min, max: unsafe { max_track(value) } })
}

/// # Safety
/// `raw` must be a length, percentage, calc or sizing keyword.
unsafe fn min_track(raw: CompactLength) -> MinTrackSizingFunction {
    MinTrackSizingFunction::from_raw(raw)
}

/// # Safety
/// `raw` must be a length, percentage, calc, sizing keyword or flex factor.
unsafe fn max_track(raw: CompactLength) -> MaxTrackSizingFunction {
    MaxTrackSizingFunction::from_raw(raw)
}

/// Tracks and line names. `[name]` arrives as delimiters around identifiers.
#[allow(clippy::type_complexity)]
fn template(cx: &mut Cx, toks: &[Tok]) -> Option<(Vec<GridTemplateComponent<Ident>>, Vec<Vec<Ident>>)> {
    let mut tracks = Vec::new();
    let mut names: Vec<Vec<Ident>> = vec![Vec::new()];
    let mut in_name = false;
    if word(toks.first()) == "none" || word(toks.first()) == "subgrid" {
        return Some((tracks, Vec::new()));
    }
    for tok in toks {
        match tok {
            Tok::Delim('[') => in_name = true,
            Tok::Delim(']') => in_name = false,
            Tok::Ident(w) if in_name => names.last_mut()?.push(w.to_string()),
            Tok::Func(name, args) if &**name == "repeat" => {
                let mut parts = args.splitn(2, |t| *t == Tok::Comma);
                let count = match parts.next()?.first()? {
                    Tok::Num(n) => RepetitionCount::Count(*n as u16),
                    Tok::Ident(w) if &**w == "auto-fill" => RepetitionCount::AutoFill,
                    Tok::Ident(w) if &**w == "auto-fit" => RepetitionCount::AutoFit,
                    _ => return None,
                };
                let inner = parts.next()?.iter().map(|t| track(cx, t)).collect::<Option<Vec<_>>>()?;
                let line_names = vec![Vec::new(); inner.len() + 1];
                tracks.push(GridTemplateComponent::Repeat(GridTemplateRepetition { count, tracks: inner, line_names }));
                names.push(Vec::new());
            }
            _ => {
                tracks.push(GridTemplateComponent::Single(track(cx, tok)?));
                names.push(Vec::new());
            }
        }
    }
    if names.iter().all(Vec::is_empty) {
        names.clear();
    }
    Some((tracks, names))
}

fn areas(toks: &[Tok]) -> Option<GridTemplateAreas<Ident>> {
    let rows: Vec<Vec<&str>> = toks
        .iter()
        .map(|t| if let Tok::Str(s) = t { Some(s.split_whitespace().collect()) } else { None })
        .collect::<Option<_>>()?;
    let mut found: Vec<GridTemplateArea<Ident>> = Vec::new();
    for (r, row) in rows.iter().enumerate() {
        for (c, name) in row.iter().enumerate() {
            if name.starts_with('.') {
                continue;
            }
            let (row_end, column_end) = (r as u16 + 2, c as u16 + 2);
            if let Some(area) = found.iter_mut().find(|a| a.name == *name) {
                area.row_end = area.row_end.max(row_end);
                area.column_end = area.column_end.max(column_end);
            } else {
                found.push(GridTemplateArea {
                    name: name.to_string(),
                    row_start: r as u16 + 1,
                    row_end,
                    column_start: c as u16 + 1,
                    column_end,
                });
            }
        }
    }
    let column_count = rows.first()?.len() as u16;
    Some(GridTemplateAreas { areas: found.into_iter().collect(), row_count: rows.len() as u16, column_count })
}

/// The blur of a `filter`. The other functions are valid, but nothing draws them.
fn filter_blur(toks: &[Tok], u: &Units) -> Option<f32> {
    if word(toks.first()) == "none" {
        return Some(0.0);
    }
    // One blur after another is one with the sum of the variances.
    let mut variance = 0.0;
    for tok in toks {
        let Tok::Func(name, args) = tok else { return None };
        match &**name {
            "blur" => {
                let blur = args.first().map_or(Some(0.0), |t| px(t, u)).filter(|v| *v >= 0.0)?;
                variance += blur * blur;
            }
            "brightness" | "contrast" | "drop-shadow" | "grayscale" | "hue-rotate" | "invert" | "opacity" | "saturate" | "sepia" => {}
            _ => return None,
        }
    }
    Some(variance.sqrt())
}

fn shadows(toks: &[Tok], current: Rgba, u: &Units) -> Option<Rc<[Shadow]>> {
    if word(toks.first()) == "none" {
        return Some(Rc::new([]));
    }
    let mut out = Vec::new();
    for part in split_commas(toks) {
        let mut lengths = [0.0f32; 4];
        let mut count = 0;
        let mut shadow = Shadow { x: 0.0, y: 0.0, blur: 0.0, spread: 0.0, color: current, inset: false };
        for tok in part {
            if word(Some(tok)) == "inset" {
                shadow.inset = true;
            } else if let Some(v) = px(tok, u) {
                *lengths.get_mut(count)? = v;
                count += 1;
            } else {
                shadow.color = color(tok, current, u)?;
            }
        }
        [shadow.x, shadow.y, shadow.blur, shadow.spread] = lengths;
        // One that shows nothing stays too: transitions go from shadow to shadow by their place in the list.
        out.push(shadow);
    }
    Some(out.into())
}

/// One or two values of `object-position`, as a part of the free space.
pub fn position(toks: &[Tok], u: &Units) -> Option<(Lp, Lp)> {
    let one = |tok: &Tok| match word(Some(tok)) {
        "left" | "top" => Some(Lp { px: 0.0, pct: 0.0 }),
        "center" => Some(Lp { px: 0.0, pct: 50.0 }),
        "right" | "bottom" => Some(Lp { px: 0.0, pct: 100.0 }),
        _ => small(tok, u),
    };
    let vertical = |tok: &Tok| matches!(word(Some(tok)), "top" | "bottom");
    Some(match toks {
        [a] if vertical(a) => (Lp { px: 0.0, pct: 50.0 }, one(a)?),
        [a] => (one(a)?, Lp { px: 0.0, pct: 50.0 }),
        [a, b] if vertical(a) || matches!(word(Some(b)), "left" | "right") => (one(b)?, one(a)?),
        [a, b] => (one(a)?, one(b)?),
        _ => return None,
    })
}

fn angle(tok: &Tok, u: &Units) -> Option<f32> {
    number(tok, u)
}

fn transform(toks: &[Tok], u: &Units) -> Option<Transform> {
    let mut out = Transform::IDENTITY;
    if word(toks.first()) == "none" {
        return Some(out);
    }
    for tok in toks {
        let Tok::Func(name, args) = tok else { return None };
        let mut parts = split_commas(args).filter_map(|p| p.first());
        let first = parts.next()?;
        let second = parts.next();
        match &**name {
            "translate" | "translate3d" => {
                out.tx = small(first, u)?;
                if let Some(y) = second {
                    out.ty = small(y, u)?;
                }
            }
            "translatex" => out.tx = small(first, u)?,
            "translatey" => out.ty = small(first, u)?,
            "scale" | "scale3d" => {
                out.sx *= fraction(first, u)?;
                out.sy *= second.map_or_else(|| fraction(first, u), |t| fraction(t, u))?;
            }
            "scalex" => out.sx *= fraction(first, u)?,
            "scaley" => out.sy *= fraction(first, u)?,
            "rotate" | "rotatez" => out.rotate += angle(first, u)?,
            _ => {}
        }
    }
    Some(out)
}

/// `transform-origin`. A third value is a depth. It is read and has no effect, because a page is flat.
fn origin(toks: &[Tok], u: &Units) -> Option<(Lp, Lp)> {
    let (place, depth) = toks.split_at(toks.len().min(2));
    match depth {
        [] => {}
        [z] if small(z, u)?.pct == 0.0 => {}
        _ => return None,
    }
    let across = |t: &Tok| matches!(word(Some(t)), "left" | "right");
    let down = |t: &Tok| matches!(word(Some(t)), "top" | "bottom");
    if let [a, b] = place {
        // Two words can stand in any order. With a length the first value is across.
        let words = matches!((a, b), (Tok::Ident(_), Tok::Ident(_)));
        if across(a) && across(b) || down(a) && down(b) || !words && (down(a) || across(b)) {
            return None;
        }
    }
    position(place, u)
}

fn family(toks: &[Tok]) -> Rc<str> {
    let mut out = String::new();
    for part in split_commas(toks) {
        if !out.is_empty() {
            out.push(',');
        }
        for (index, tok) in part.iter().enumerate() {
            if index > 0 {
                out.push(' ');
            }
            if let Tok::Ident(w) | Tok::Str(w) = tok {
                out.push_str(w);
            }
        }
    }
    out.into()
}

fn line_height(tok: &Tok, u: &Units) -> Option<LineHeight> {
    if word(Some(tok)) == "normal" {
        return Some(LineHeight::Normal);
    }
    Some(match term(at_least_zero(tok)?, u)? {
        Term::Num(n) => LineHeight::Factor(n.max(0.0)),
        Term::Len(calc) => LineHeight::Px(calc.resolve(u.em).max(0.0)),
    })
}

fn weight(tok: &Tok, parent: u16, u: &Units) -> Option<u16> {
    Some(match word(Some(tok)) {
        "normal" => 400,
        "bold" => 700,
        "bolder" => if parent < 350 { 400 } else if parent < 550 { 700 } else { 900 },
        "lighter" => if parent < 550 { 100 } else if parent < 750 { 400 } else { 700 },
        _ => number(tok, u)?.clamp(1.0, 1000.0) as u16,
    })
}

pub fn font_size(tok: &Tok, parent: f32, u: &Units) -> Option<f32> {
    let keyword = match word(Some(tok)) {
        "xx-small" => 9.0,
        "x-small" => 10.0,
        "small" => 13.0,
        "medium" => 16.0,
        "large" => 18.0,
        "x-large" => 24.0,
        "xx-large" => 32.0,
        "smaller" => parent / 1.2,
        "larger" => parent * 1.2,
        _ => return Some(length(at_least_zero(tok)?, &Units { em: parent, ..*u })?.resolve(parent).max(0.0)),
    };
    Some(keyword)
}

fn containment(tok: &Tok) -> Option<Containment> {
    Some(match word(Some(tok)) {
        "normal" => Containment::Normal,
        "inline-size" => Containment::InlineSize,
        "size" => Containment::Size,
        _ => return None,
    })
}

fn container_name(toks: &[Tok]) -> Option<Rc<str>> {
    let names: Vec<&str> = toks.iter().map(|t| word(Some(t))).filter(|w| !matches!(*w, "" | "none")).collect();
    (!names.is_empty()).then(|| names.join(" ").into())
}

fn wrap_style(value: &str) -> WrapStyle {
    match value {
        "balance" => WrapStyle::Balance,
        "pretty" => WrapStyle::Pretty,
        _ => WrapStyle::Auto,
    }
}

fn set_white_space(text: &mut Text, value: &str) -> Option<()> {
    (text.nowrap, text.preserve) = match value {
        "normal" => (false, false),
        "nowrap" => (true, false),
        "pre" => (true, true),
        "pre-wrap" | "pre-line" | "break-spaces" => (false, true),
        _ => return None,
    };
    Some(())
}

fn own_bit(prop: Prop) -> u8 {
    match prop {
        Prop::Visibility => own::VISIBILITY,
        Prop::PointerEvents => own::POINTER_EVENTS,
        _ => 0,
    }
}

/// Copies one property from another style: `inherit`, `initial` and `unset`.
fn copy(s: &mut Style, from: &Style, prop: Prop) {
    macro_rules! fields { ($($($part:ident).+),*) => {{ $(s.$($part).+ = from.$($part).+.clone();)* }}; }
    s.own &= !own_bit(prop);
    match prop {
        Prop::Display => fields!(outer, list_item, layout.display),
        Prop::Position => fields!(layout.position),
        Prop::BoxSizing => fields!(layout.box_sizing),
        Prop::Visibility => fields!(text.visible),
        Prop::Opacity => fields!(opacity),
        Prop::Filter => fields!(blur),
        Prop::ZIndex => fields!(z_index),
        Prop::Isolation => fields!(isolates),
        Prop::Appearance | Prop::WebkitAppearance => fields!(plain),
        Prop::Width => fields!(layout.size.width),
        Prop::Height => fields!(layout.size.height),
        Prop::MinWidth => fields!(layout.min_size.width),
        Prop::MinHeight => fields!(layout.min_size.height),
        Prop::MaxWidth => fields!(layout.max_size.width),
        Prop::MaxHeight => fields!(layout.max_size.height),
        Prop::Inset => fields!(layout.inset),
        Prop::Margin => fields!(layout.margin),
        Prop::Padding => fields!(layout.padding),
        Prop::Border => fields!(border_width, border_look, border_color),
        Prop::BorderColor => fields!(border_color),
        Prop::BorderWidth => fields!(border_width),
        Prop::BorderStyle => fields!(border_look),
        Prop::BorderRadius => fields!(radius),
        Prop::Color => fields!(text.color),
        Prop::Font => fields!(text.size, text.family, text.weight, text.italic, text.line_height, text.features),
        Prop::FontSize => fields!(text.size),
        Prop::FontFamily => fields!(text.family),
        Prop::FontWeight => fields!(text.weight),
        Prop::FontStyle => fields!(text.italic),
        Prop::FontVariantNumeric => fields!(text.features),
        Prop::LineHeight => fields!(text.line_height),
        Prop::LetterSpacing => fields!(text.letter_spacing),
        Prop::TextAlign => fields!(text.align),
        Prop::TextTransform => fields!(text.case),
        Prop::WhiteSpace => fields!(text.nowrap, text.preserve),
        Prop::TextDecoration => fields!(decoration),
        Prop::TextDecorationLine => fields!(decoration.lines),
        Prop::TextDecorationColor => fields!(decoration.color),
        Prop::TextDecorationThickness => fields!(decoration.thickness),
        Prop::UnderlineOffset => fields!(text.underline_offset),
        Prop::VerticalAlign => fields!(vertical_align),
        Prop::Content => {
            fields!(content);
            let parts = from.counters.as_deref().map(|c| c.content.clone()).unwrap_or_default();
            counters::change(&mut s.counters, |c| c.content = parts);
        }
        Prop::CounterReset | Prop::CounterIncrement | Prop::CounterSet => {
            let from = from.counters.as_deref().cloned().unwrap_or_default();
            counters::change(&mut s.counters, |c| match prop {
                Prop::CounterReset => c.reset = from.reset,
                Prop::CounterIncrement => c.increment = from.increment,
                _ => c.set = from.set,
            });
        }
        Prop::ListStyle => fields!(text.list),
        Prop::ListStyleType | Prop::ListStylePosition => {
            let from = from.text.list.as_deref().cloned().unwrap_or_default();
            lists::change(&mut s.text.list, |l| if prop == Prop::ListStyleType { l.look = from.look } else { l.inside = from.inside });
        }
        Prop::Background => fields!(background, layers),
        Prop::BackgroundColor => fields!(background),
        Prop::BackgroundImage | Prop::BackgroundPosition | Prop::BackgroundPositionX | Prop::BackgroundPositionY | Prop::BackgroundSize | Prop::BackgroundRepeat | Prop::BackgroundClip => fields!(layers),
        Prop::Mask | Prop::MaskImage | Prop::MaskPosition | Prop::MaskSize | Prop::MaskRepeat | Prop::MaskComposite => fields!(mask),
        Prop::Fill | Prop::Stroke | Prop::StrokeWidth => fields!(ink),
        Prop::TextWrap => fields!(text.nowrap),
        Prop::TextWrapStyle => fields!(text.wrap_style),
        Prop::OverflowWrap => fields!(text.overflow_wrap),
        Prop::WordBreak => fields!(text.breaks),
        Prop::LineBreak => fields!(text.line_break),
        Prop::BoxShadow => fields!(shadows),
        Prop::TextShadow => fields!(text.shadows),
        Prop::Outline => fields!(outline_width, outline_on, outline_color),
        Prop::PointerEvents => fields!(text.pointer_events),
        Prop::UserSelect => fields!(text.select),
        Prop::Cursor => fields!(text.cursor),
        Prop::ObjectFit => fields!(fit),
        Prop::ObjectPosition => fields!(fit_at),
        Prop::Transition | Prop::Animation | Prop::TransitionProperty | Prop::AnimationName => fields!(motion),
        Prop::CaretColor => fields!(text.caret),
        Prop::AccentColor => fields!(text.accent),
        Prop::ScrollbarColor => fields!(text.bar_color),
        Prop::ScrollbarWidth => fields!(bar_width),
        Prop::ColorScheme => fields!(text.scheme),
        Prop::Transform => fields!(transform),
        Prop::TransformOrigin => fields!(origin),
        Prop::AlignItems => fields!(layout.align_items),
        Prop::JustifyContent => fields!(layout.justify_content),
        _ => {}
    }
}

/// Applies one declaration. `None` means the value is not valid for the property.
pub fn apply(s: &mut Style, prop: Prop, toks: &[Tok], cx: &mut Cx) -> Option<()> {
    let first = toks.first()?;
    if let (1, Tok::Ident(w)) = (toks.len(), first) {
        let inherited = matches!(prop, Prop::Color | Prop::Font | Prop::FontSize | Prop::FontFamily | Prop::FontWeight
            | Prop::FontStyle | Prop::LineHeight | Prop::LetterSpacing | Prop::TextAlign | Prop::TextTransform
            | Prop::WhiteSpace | Prop::TextWrap | Prop::TextWrapStyle | Prop::OverflowWrap | Prop::WordBreak | Prop::LineBreak
            | Prop::Visibility | Prop::PointerEvents | Prop::UserSelect | Prop::Cursor | Prop::CaretColor | Prop::AccentColor | Prop::ScrollbarColor
            | Prop::ColorScheme | Prop::UnderlineOffset | Prop::TextShadow
            | Prop::ListStyle | Prop::ListStyleType | Prop::ListStylePosition);
        match &**w {
            "inherit" => {
                copy(s, cx.parent, prop);
                return Some(());
            }
            "unset" | "revert" | "revert-layer" if inherited => {
                copy(s, cx.parent, prop);
                return Some(());
            }
            "initial" | "unset" | "revert" | "revert-layer" => {
                copy(s, &initial(initial_text(), None), prop);
                s.own |= own_bit(prop);
                return Some(());
            }
            _ => {}
        }
    }
    let u = cx.units;
    let current = s.text.color;
    let inline = |side: &str, rtl: bool| if (side == "start") != rtl { L } else { R };
    let rtl = s.layout.direction == Direction::Rtl;
    macro_rules! edges {
        ($field:ident, $parse:ident, all) => {{
            let [t, r, b, l] = sides(toks, |x| $parse(cx, x))?;
            s.layout.$field = Rect { top: t, right: r, bottom: b, left: l };
        }};
        ($field:ident, $parse:ident, inline) => {{
            let (a, b) = pair(toks, |x| $parse(cx, x))?;
            *rect_mut(&mut s.layout.$field, inline("start", rtl)) = a;
            *rect_mut(&mut s.layout.$field, inline("end", rtl)) = b;
        }};
        ($field:ident, $parse:ident, block) => {{
            let (a, b) = pair(toks, |x| $parse(cx, x))?;
            s.layout.$field.top = a;
            s.layout.$field.bottom = b;
        }};
        ($field:ident, $parse:ident, $side:expr) => {
            *rect_mut(&mut s.layout.$field, $side) = $parse(cx, first)?
        };
    }
    macro_rules! two { ($array:expr, $parse:expr, $a:expr, $b:expr) => {{ let (x, y) = pair(toks, $parse)?; $array[$a] = x; $array[$b] = y; }}; }
    let (start, end) = (inline("start", rtl), inline("end", rtl));
    let paint = |t: &Tok| color(t, current, &u);
    let wide = |t: &Tok| line_width(t, &u);
    let mark = |s: &mut Style, bit: u8| {
        s.transforms = if word(Some(first)) == "none" { s.transforms & !bit } else { s.transforms | bit }
    };
    match prop {
        Prop::Unknown | Prop::Custom | Prop::All => {}
        Prop::Display => {
            let (outer, inner) = match word(Some(first)) {
                "none" => (Outer::None, TDisplay::None),
                "contents" => (Outer::Contents, TDisplay::Block),
                "block" | "list-item" | "table" | "-webkit-box" => (Outer::Block, TDisplay::Block),
                "flow-root" => (Outer::Block, TDisplay::FlowRoot),
                "flex" => (Outer::Block, TDisplay::Flex),
                "grid" => (Outer::Block, TDisplay::Grid),
                "inline" => (Outer::Inline, TDisplay::Block),
                "inline-block" => (Outer::Inline, TDisplay::FlowRoot),
                "inline-flex" => (Outer::Inline, TDisplay::Flex),
                "inline-grid" => (Outer::Inline, TDisplay::Grid),
                _ => return None,
            };
            s.outer = outer;
            s.layout.display = inner;
            s.list_item = word(Some(first)) == "list-item";
        }
        Prop::Position => {
            s.layout.position = match word(Some(first)) {
                "static" => Position::Static,
                "relative" => Position::Relative,
                "absolute" => Position::Absolute,
                "fixed" => Position::Fixed,
                "sticky" | "-webkit-sticky" => Position::Sticky,
                _ => return None,
            }
        }
        Prop::BoxSizing => {
            s.layout.box_sizing = if word(Some(first)) == "border-box" { BoxSizing::BorderBox } else { BoxSizing::ContentBox }
        }
        Prop::Visibility => {
            s.text.visible = word(Some(first)) == "visible";
            s.own |= own::VISIBILITY;
        }
        Prop::Opacity => s.opacity = fraction(first, &u)?.clamp(0.0, 1.0),
        Prop::Filter => s.blur = filter_blur(toks, &u)?,
        Prop::ZIndex => s.z_index = if word(Some(first)) == "auto" { None } else { Some(number(first, &u)? as i32) },
        Prop::Isolation => s.isolates = word(Some(first)) == "isolate",
        Prop::Appearance | Prop::WebkitAppearance => s.plain = word(Some(first)) == "none",
        Prop::Order => s.order = number(first, &u)? as i32,
        Prop::Direction => s.layout.direction = if word(Some(first)) == "rtl" { Direction::Rtl } else { Direction::Ltr },
        Prop::Width => s.layout.size.width = dimension(cx, first)?,
        Prop::Height => s.layout.size.height = dimension(cx, first)?,
        Prop::MinWidth => s.layout.min_size.width = limit(cx, first, true)?,
        Prop::MinHeight => s.layout.min_size.height = limit(cx, first, false)?,
        Prop::MaxWidth => s.layout.max_size.width = limit(cx, first, true)?,
        Prop::MaxHeight => s.layout.max_size.height = limit(cx, first, false)?,
        Prop::AspectRatio => {
            let numbers: Vec<f32> = toks.iter().filter_map(|t| number(t, &u)).collect();
            let ratio = match numbers[..] {
                [a] => Some(a),
                [a, b] => Some(a / b),
                _ => None,
            };
            // A side of nothing gives no ratio.
            s.layout.aspect_ratio = ratio.filter(|r| r.is_finite() && *r > 0.0);
        }
        Prop::Inset => edges!(inset, lpa, all),
        Prop::InsetInline => edges!(inset, lpa, inline),
        Prop::InsetBlock => edges!(inset, lpa, block),
        Prop::Top => edges!(inset, lpa, T),
        Prop::Bottom => edges!(inset, lpa, B),
        Prop::Left => edges!(inset, lpa, L),
        Prop::Right => edges!(inset, lpa, R),
        Prop::InsetInlineStart => edges!(inset, lpa, start),
        Prop::InsetInlineEnd => edges!(inset, lpa, end),
        Prop::Margin => edges!(margin, lpa, all),
        Prop::MarginInline => edges!(margin, lpa, inline),
        Prop::MarginBlock => edges!(margin, lpa, block),
        Prop::MarginTop => edges!(margin, lpa, T),
        Prop::MarginBottom => edges!(margin, lpa, B),
        Prop::MarginLeft => edges!(margin, lpa, L),
        Prop::MarginRight => edges!(margin, lpa, R),
        Prop::MarginInlineStart => edges!(margin, lpa, start),
        Prop::MarginInlineEnd => edges!(margin, lpa, end),
        Prop::Padding => edges!(padding, inner, all),
        Prop::PaddingInline => edges!(padding, inner, inline),
        Prop::PaddingBlock => edges!(padding, inner, block),
        Prop::PaddingTop => edges!(padding, inner, T),
        Prop::PaddingBottom => edges!(padding, inner, B),
        Prop::PaddingLeft => edges!(padding, inner, L),
        Prop::PaddingRight => edges!(padding, inner, R),
        Prop::PaddingInlineStart => edges!(padding, inner, start),
        Prop::PaddingInlineEnd => edges!(padding, inner, end),
        Prop::Border => border(s, toks, &[T, R, B, L], &u)?,
        Prop::BorderInline => border(s, toks, &[L, R], &u)?,
        Prop::BorderBlock => border(s, toks, &[T, B], &u)?,
        Prop::BorderTop => border(s, toks, &[T], &u)?,
        Prop::BorderBottom => border(s, toks, &[B], &u)?,
        Prop::BorderLeft => border(s, toks, &[L], &u)?,
        Prop::BorderRight => border(s, toks, &[R], &u)?,
        Prop::BorderInlineStart => border(s, toks, &[start], &u)?,
        Prop::BorderInlineEnd => border(s, toks, &[end], &u)?,
        Prop::BorderWidth => s.border_width = sides(toks, wide)?,
        Prop::BorderStyle => s.border_look = sides(toks, line_style)?,
        Prop::BorderColor => s.border_color = sides(toks, paint)?,
        Prop::BorderInlineWidth => two!(s.border_width, wide, start, end),
        Prop::BorderBlockWidth => two!(s.border_width, wide, T, B),
        Prop::BorderInlineStyle => two!(s.border_look, line_style, start, end),
        Prop::BorderBlockStyle => two!(s.border_look, line_style, T, B),
        Prop::BorderInlineColor => two!(s.border_color, paint, start, end),
        Prop::BorderBlockColor => two!(s.border_color, paint, T, B),
        Prop::BorderTopWidth => s.border_width[T] = wide(first)?,
        Prop::BorderBottomWidth => s.border_width[B] = wide(first)?,
        Prop::BorderLeftWidth => s.border_width[L] = wide(first)?,
        Prop::BorderRightWidth => s.border_width[R] = wide(first)?,
        Prop::BorderInlineStartWidth => s.border_width[start] = wide(first)?,
        Prop::BorderInlineEndWidth => s.border_width[end] = wide(first)?,
        Prop::BorderTopStyle => s.border_look[T] = line_style(first)?,
        Prop::BorderBottomStyle => s.border_look[B] = line_style(first)?,
        Prop::BorderLeftStyle => s.border_look[L] = line_style(first)?,
        Prop::BorderRightStyle => s.border_look[R] = line_style(first)?,
        Prop::BorderInlineStartStyle => s.border_look[start] = line_style(first)?,
        Prop::BorderInlineEndStyle => s.border_look[end] = line_style(first)?,
        Prop::BorderTopColor => s.border_color[T] = paint(first)?,
        Prop::BorderBottomColor => s.border_color[B] = paint(first)?,
        Prop::BorderLeftColor => s.border_color[L] = paint(first)?,
        Prop::BorderRightColor => s.border_color[R] = paint(first)?,
        Prop::BorderInlineStartColor => s.border_color[start] = paint(first)?,
        Prop::BorderInlineEndColor => s.border_color[end] = paint(first)?,
        Prop::BorderRadius => {
            let mut parts = toks.split(|t| *t == Tok::Slash);
            let across = sides(parts.next()?, |t| small(t, &u))?;
            let down = parts.next().map_or(Some(across), |part| sides(part, |t| small(t, &u)))?;
            s.radius = std::array::from_fn(|i| [across[i], down[i]]);
        }
        // Radii run clockwise from the top left corner.
        Prop::BorderTopLeftRadius | Prop::BorderStartStartRadius => s.radius[0] = [small(first, &u)?, small(toks.get(1).unwrap_or(first), &u)?],
        Prop::BorderTopRightRadius | Prop::BorderStartEndRadius => s.radius[1] = [small(first, &u)?, small(toks.get(1).unwrap_or(first), &u)?],
        Prop::BorderBottomRightRadius | Prop::BorderEndEndRadius => s.radius[2] = [small(first, &u)?, small(toks.get(1).unwrap_or(first), &u)?],
        Prop::BorderBottomLeftRadius | Prop::BorderEndStartRadius => s.radius[3] = [small(first, &u)?, small(toks.get(1).unwrap_or(first), &u)?],
        Prop::Overflow | Prop::OverflowX | Prop::OverflowY => {
            let one = |t: &Tok| {
                Some(match word(Some(t)) {
                    "visible" => Overflow::Visible,
                    "clip" => Overflow::Clip,
                    "hidden" => Overflow::Hidden,
                    "auto" | "scroll" | "overlay" => Overflow::Scroll,
                    _ => return None,
                })
            };
            let (x, y) = pair(toks, one)?;
            if prop != Prop::OverflowY {
                s.layout.overflow.x = x;
            }
            if prop != Prop::OverflowX {
                s.layout.overflow.y = y;
            }
        }
        Prop::Flex => {
            let (mut grow, mut shrink, mut basis) = (1.0, 1.0, Dimension::length(0.0));
            match word(Some(first)) {
                "none" => (grow, shrink, basis) = (0.0, 0.0, Dimension::auto()),
                "auto" if toks.len() == 1 => basis = Dimension::auto(),
                _ => {
                    let mut numbers = 0;
                    for tok in toks {
                        match (number(at_least_zero(tok)?, &u), numbers) {
                            (Some(n), 0) => (grow, numbers) = (n.max(0.0), 1),
                            (Some(n), 1) => (shrink, numbers) = (n.max(0.0), 2),
                            _ => basis = dimension(cx, tok)?,
                        }
                    }
                    // A bare number keeps `flex-basis: 0%`, which is `content` in an indefinite container.
                    if toks.len() == numbers {
                        basis = Dimension::percent(0.0);
                    }
                }
            }
            (s.layout.flex_grow, s.layout.flex_shrink, s.layout.flex_basis) = (grow, shrink, basis);
        }
        Prop::FlexDirection => s.layout.flex_direction = flex_direction(word(Some(first)))?,
        Prop::FlexWrap => s.layout.flex_wrap = flex_wrap(word(Some(first)))?,
        Prop::FlexFlow => {
            // As in every shorthand, a part that is left out goes back to its initial value.
            let (mut direction, mut wrap) = (FlexDirection::Row, FlexWrap::NoWrap);
            for tok in toks {
                match (flex_direction(word(Some(tok))), flex_wrap(word(Some(tok)))) {
                    (Some(d), _) => direction = d,
                    (_, Some(w)) => wrap = w,
                    _ => return None,
                }
            }
            (s.layout.flex_direction, s.layout.flex_wrap) = (direction, wrap);
        }
        Prop::FlexGrow => s.layout.flex_grow = number(at_least_zero(first)?, &u)?.max(0.0),
        Prop::FlexShrink => s.layout.flex_shrink = number(at_least_zero(first)?, &u)?.max(0.0),
        Prop::FlexBasis => s.layout.flex_basis = dimension(cx, first)?,
        Prop::Gap | Prop::RowGap | Prop::ColumnGap => {
            let one = |t: &Tok| if word(Some(t)) == "normal" { Some(LengthPercentage::ZERO) } else { inner(cx, t) };
            let (row, column) = pair(toks, one)?;
            if prop != Prop::ColumnGap {
                s.layout.gap.height = row;
            }
            if prop != Prop::RowGap {
                s.layout.gap.width = column;
            }
        }
        Prop::AlignItems => s.layout.align_items = align_items(toks)?,
        Prop::JustifyItems => s.layout.justify_items = align_items(toks)?,
        Prop::PlaceItems => {
            s.layout.align_items = align_items(&toks[..1])?;
            s.layout.justify_items = align_items(&toks[toks.len() - 1..])?;
        }
        Prop::AlignSelf => s.layout.align_self = align_self(toks)?,
        Prop::JustifySelf => s.layout.justify_self = align_self(toks)?,
        Prop::PlaceSelf => {
            s.layout.align_self = align_self(&toks[..1])?;
            s.layout.justify_self = align_self(&toks[toks.len() - 1..])?;
        }
        Prop::AlignContent => s.layout.align_content = align_content(toks)?,
        Prop::JustifyContent => s.layout.justify_content = align_content(toks)?,
        Prop::PlaceContent => {
            s.layout.align_content = align_content(&toks[..1])?;
            s.layout.justify_content = align_content(&toks[toks.len() - 1..])?;
        }
        Prop::GridTemplateColumns => {
            let (tracks, names) = template(cx, toks)?;
            s.layout.grid_template_columns = tracks.into_iter().collect();
            s.layout.grid_template_column_names = names.into_iter().map(|n| n.into_iter().collect()).collect();
        }
        Prop::GridTemplateRows => {
            let (tracks, names) = template(cx, toks)?;
            s.layout.grid_template_rows = tracks.into_iter().collect();
            s.layout.grid_template_row_names = names.into_iter().map(|n| n.into_iter().collect()).collect();
        }
        Prop::GridTemplateAreas => {
            s.layout.grid_template_areas = if word(Some(first)) == "none" { None } else { Some(areas(toks)?) }
        }
        Prop::GridAutoFlow => {
            let has = |w: &str| toks.iter().any(|t| word(Some(t)) == w);
            s.layout.grid_auto_flow = match (has("column"), has("dense")) {
                (false, false) => GridAutoFlow::Row,
                (false, true) => GridAutoFlow::RowDense,
                (true, false) => GridAutoFlow::Column,
                (true, true) => GridAutoFlow::ColumnDense,
            }
        }
        Prop::GridAutoColumns => s.layout.grid_auto_columns = toks.iter().map(|t| track(cx, t)).collect::<Option<_>>()?,
        Prop::GridAutoRows => s.layout.grid_auto_rows = toks.iter().map(|t| track(cx, t)).collect::<Option<_>>()?,
        Prop::GridColumn => s.layout.grid_column = placement_line(toks)?,
        Prop::GridRow => s.layout.grid_row = placement_line(toks)?,
        Prop::GridArea => {
            let parts: Vec<_> = toks.split(|t| *t == Tok::Slash).map(placement).collect::<Option<_>>()?;
            let row = parts[0].clone();
            let column = parts.get(1).cloned().unwrap_or_else(|| omitted_end(&row));
            let row_end = parts.get(2).cloned().unwrap_or_else(|| omitted_end(&row));
            let column_end = parts.get(3).cloned().unwrap_or_else(|| omitted_end(&column));
            s.layout.grid_row = Line { start: row, end: row_end };
            s.layout.grid_column = Line { start: column, end: column_end };
        }
        Prop::GridColumnStart => s.layout.grid_column.start = placement(toks)?,
        Prop::GridColumnEnd => s.layout.grid_column.end = placement(toks)?,
        Prop::GridRowStart => s.layout.grid_row.start = placement(toks)?,
        Prop::GridRowEnd => s.layout.grid_row.end = placement(toks)?,
        Prop::Color => s.text.color = color(first, cx.parent.text.color, &u)?,
        // `inherit` and `initial` never come here: `copy` has answered them.
        Prop::Font => {
            let (mut slanted, mut heavy, mut height) = (false, 400, LineHeight::Normal);
            for (index, tok) in toks.iter().enumerate() {
                if let Some(size) = font_size(tok, cx.parent.text.size, &u) {
                    let mut rest = index + 1;
                    if toks.get(rest) == Some(&Tok::Slash) {
                        height = line_height(toks.get(rest + 1)?, &Units { em: size, ..u })?;
                        rest += 2;
                    }
                    s.text.family = family(&toks[rest..]);
                    (s.text.size, s.text.line_height, s.text.weight, s.text.italic, s.text.features) = (size, height, heavy, slanted, 0);
                    return Some(());
                }
                match word(Some(tok)) {
                    "italic" | "oblique" => slanted = true,
                    // It stands for any of the parts before the size.
                    "normal" => {}
                    _ => heavy = weight(tok, cx.parent.text.weight, &u).unwrap_or(heavy),
                }
            }
            return None;
        }
        Prop::FontSize => s.text.size = font_size(first, cx.parent.text.size, &u)?,
        Prop::FontFamily => s.text.family = family(toks),
        Prop::FontWeight => s.text.weight = weight(first, cx.parent.text.weight, &u)?,
        Prop::FontStyle => s.text.italic = word(Some(first)) != "normal",
        Prop::FontVariantNumeric => {
            use crate::host::features as f;
            s.text.features = toks.iter().try_fold(0, |bits, tok| {
                Some(bits | match word(Some(tok)) {
                    "normal" => 0,
                    "tabular-nums" => f::TABULAR,
                    "proportional-nums" => f::PROPORTIONAL,
                    "lining-nums" => f::LINING,
                    "oldstyle-nums" => f::OLDSTYLE,
                    "slashed-zero" => f::SLASHED_ZERO,
                    "diagonal-fractions" => f::FRACTIONS,
                    "stacked-fractions" => f::STACKED_FRACTIONS,
                    "ordinal" => f::ORDINAL,
                    _ => return None,
                })
            })?;
        }
        Prop::LineHeight => s.text.line_height = line_height(first, &u)?,
        Prop::LetterSpacing => s.text.letter_spacing = if word(Some(first)) == "normal" { 0.0 } else { px(first, &u)? },
        Prop::TextAlign => {
            s.text.align = match word(Some(first)) {
                "start" | "-webkit-auto" => Align::Start,
                "end" => Align::End,
                "center" => Align::Center,
                "left" => Align::Left,
                "right" => Align::Right,
                "justify" => Align::Justify,
                _ => return None,
            }
        }
        Prop::TextTransform => {
            s.text.case = match word(Some(first)) {
                "none" => Case::None,
                "uppercase" => Case::Upper,
                "lowercase" => Case::Lower,
                "capitalize" => Case::Capitalize,
                _ => return None,
            }
        }
        Prop::WhiteSpace => set_white_space(&mut s.text, word(Some(first)))?,
        Prop::TextWrap => match word(Some(first)) {
            "nowrap" => s.text.nowrap = true,
            style => {
                s.text.nowrap = false;
                s.text.wrap_style = wrap_style(style);
            }
        },
        Prop::TextWrapStyle => s.text.wrap_style = wrap_style(word(Some(first))),
        Prop::TextOverflow => s.ellipsis = word(Some(first)) == "ellipsis",
        Prop::OverflowWrap => {
            s.text.overflow_wrap = match word(Some(first)) {
                "normal" => OverflowWrap::Normal,
                "break-word" => OverflowWrap::BreakWord,
                "anywhere" => OverflowWrap::Anywhere,
                _ => return None,
            }
        }
        Prop::LineBreak => {
            use crate::host::line_break as rule;
            s.text.line_break = match word(Some(first)) {
                // A break at any letter is not here yet.
                "auto" | "anywhere" => 0,
                "loose" => rule::LOOSE,
                "normal" => rule::NORMAL,
                "strict" => rule::STRICT,
                _ => return None,
            };
        }
        Prop::WordBreak => {
            s.text.breaks = match word(Some(first)) {
                "normal" | "auto-phrase" => WordBreak::Normal,
                "keep-all" => WordBreak::KeepAll,
                "break-all" => WordBreak::BreakAll,
                "break-word" => WordBreak::BreakWord,
                _ => return None,
            }
        }
        Prop::LineClamp => s.line_clamp = number(first, &u).unwrap_or(0.0) as u32,
        Prop::TextDecoration | Prop::TextDecorationLine => {
            let mut next = if prop == Prop::TextDecoration { Decoration::default() } else { Decoration { lines: 0, ..s.decoration } };
            for tok in toks {
                match word(Some(tok)) {
                    "underline" => next.lines |= line::UNDER,
                    "overline" => next.lines |= line::OVER,
                    "line-through" => next.lines |= line::THROUGH,
                    "none" | "auto" | "from-font" | "blink" | "solid" | "double" | "dotted" | "dashed" | "wavy" => {}
                    _ => match (color(tok, current, &u), small(tok, &u)) {
                        (Some(color), _) => next.color = (word(Some(tok)) != "currentcolor").then_some(color),
                        (_, Some(v)) => next.thickness = Some(v.at(u.em)),
                        _ => return None,
                    },
                }
            }
            s.decoration = next;
        }
        Prop::TextDecorationColor => s.decoration.color = if word(Some(first)) == "currentcolor" { None } else { Some(color(first, current, &u)?) },
        Prop::TextDecorationThickness | Prop::UnderlineOffset => {
            let value = if matches!(word(Some(first)), "auto" | "from-font") { None } else { Some(small(first, &u)?.at(u.em)) };
            *(if prop == Prop::UnderlineOffset { &mut s.text.underline_offset } else { &mut s.decoration.thickness }) = value;
        }
        Prop::VerticalAlign => {
            s.vertical_align = match word(Some(first)) {
                "baseline" => VAlign::Baseline,
                "top" | "text-top" => VAlign::Top,
                "middle" => VAlign::Middle,
                "bottom" | "text-bottom" => VAlign::Bottom,
                "sub" => VAlign::Shift(-0.2 * u.em),
                "super" => VAlign::Shift(0.34 * u.em),
                _ => VAlign::Shift(px(first, &u)?),
            }
        }
        Prop::ListStyle => {
            let next = lists::list(toks);
            lists::change(&mut s.text.list, |l| *l = next);
        }
        Prop::ListStyleType => {
            let look = lists::look(first)?;
            lists::change(&mut s.text.list, |l| l.look = look);
        }
        Prop::ListStylePosition => {
            let inside = word(Some(first)) == "inside";
            lists::change(&mut s.text.list, |l| l.inside = inside);
        }
        Prop::CounterReset => {
            let list = counters::list(toks, 0)?;
            counters::change(&mut s.counters, |c| c.reset = list);
        }
        Prop::CounterIncrement => {
            let list = counters::list(toks, 1)?;
            counters::change(&mut s.counters, |c| c.increment = list);
        }
        Prop::CounterSet => {
            let list = counters::list(toks, 0)?;
            counters::change(&mut s.counters, |c| c.set = list);
        }
        Prop::Content => {
            let parts = counters::content(toks);
            if !parts.is_empty() || s.counters.is_some() {
                counters::change(&mut s.counters, |c| c.content = parts);
            }
            s.content = match first {
                Tok::Ident(_) => None,
                _ => {
                    let mut out = String::new();
                    for tok in toks.iter().take_while(|t| **t != Tok::Slash) {
                        if let Tok::Str(text) = tok {
                            out.push_str(text);
                        }
                    }
                    Some(out.into())
                }
            }
        }
        Prop::Background => {
            s.background = toks.iter().find_map(|t| color(t, current, &u)).unwrap_or(Rgba::TRANSPARENT);
            let layers = background::shorthand(toks, current, &u);
            s.layers = layers.shows().then(|| Rc::new(layers));
        }
        Prop::BackgroundColor => s.background = color(first, current, &u)?,
        Prop::Mask => {
            let layers = background::shorthand(toks, current, &u);
            s.mask = (word(Some(first)) != "none").then(|| Rc::new(layers.without_files()));
        }
        Prop::MaskImage => {
            let images = if word(Some(first)) == "none" && toks.len() == 1 { Vec::new() } else { background::images(toks, current, &u)? };
            background::change(&mut s.mask, |l| *l = Layers { images, ..std::mem::take(l) }.without_files());
        }
        Prop::MaskComposite => background::change(&mut s.mask, |l| l.intersect = word(Some(first)) == "intersect"),
        Prop::BackgroundImage => {
            let images = background::images(toks, current, &u)?;
            background::change(&mut s.layers, |l| l.images = if images.iter().any(Option::is_some) { images } else { Vec::new() });
        }
        Prop::BackgroundPositionX | Prop::BackgroundPositionY => {
            let list = background::positions(toks, &u)?;
            background::change(&mut s.layers, |l| {
                let old = if l.positions.is_empty() { vec![Default::default()] } else { std::mem::take(&mut l.positions) };
                let count = old.len().max(list.len());
                // One value alone is always the first one of the pair.
                l.positions = (0..count).map(|i| (old[i % old.len()], list[i % list.len()].0)).map(|(o, v)| if prop == Prop::BackgroundPositionX { (v, o.1) } else { (o.0, v) }).collect();
            });
        }
        Prop::BackgroundPosition | Prop::MaskPosition => {
            let list = background::positions(toks, &u)?;
            background::change(if prop == Prop::MaskPosition { &mut s.mask } else { &mut s.layers }, |l| l.positions = list);
        }
        Prop::BackgroundSize | Prop::MaskSize => {
            let list = background::sizes(toks, &u)?;
            background::change(if prop == Prop::MaskSize { &mut s.mask } else { &mut s.layers }, |l| l.sizes = list);
        }
        Prop::BackgroundRepeat | Prop::MaskRepeat => {
            let list = background::repeats(toks)?;
            background::change(if prop == Prop::MaskRepeat { &mut s.mask } else { &mut s.layers }, |l| l.repeats = list);
        }
        Prop::Float => s.floats = word(Some(first)) != "none",
        Prop::ContainerType => s.container = containment(first)?,
        Prop::ContainerName => s.container_name = container_name(toks),
        Prop::ContainerProp => {
            let mut parts = toks.split(|t| *t == Tok::Slash);
            s.container_name = container_name(parts.next()?);
            s.container = parts.next().map_or(Some(Containment::Normal), |t| containment(t.first()?))?;
        }
        Prop::BackgroundClip => background::change(&mut s.layers, |l| l.text_only = word(Some(first)) == "text"),
        Prop::Fill | Prop::Stroke => {
            let paint = Paint::parse(toks, current, &u)?;
            let ink = Rc::make_mut(s.ink.get_or_insert_with(Rc::default));
            *(if prop == Prop::Fill { &mut ink.fill } else { &mut ink.stroke }) = Some(paint);
        }
        Prop::StrokeWidth => {
            let width = if let Tok::Num(n) = first { *n } else { px(first, &u)? };
            Rc::make_mut(s.ink.get_or_insert_with(Rc::default)).stroke_width = Some(width);
        }
        Prop::BoxShadow => s.shadows = shadows(toks, current, &u)?,
        Prop::TextShadow => {
            let all = shadows(toks, current, &u)?;
            if all.iter().any(|v| v.inset || v.spread != 0.0) {
                return None;
            }
            s.text.shadows = Some(all).filter(|v| !v.is_empty());
        }
        Prop::Outline => {
            let (mut width, mut on, mut paint) = (3.0, false, current);
            for tok in toks {
                if let Some(w) = wide(tok) {
                    width = w;
                } else if let Some(look) = line_style(tok) {
                    on = look.shows();
                } else {
                    paint = color(tok, current, &u)?;
                }
            }
            (s.outline_width, s.outline_on, s.outline_color) = (width, on, paint);
        }
        Prop::OutlineWidth => s.outline_width = wide(first)?,
        Prop::OutlineStyle => s.outline_on = line_style(first)?.shows(),
        Prop::OutlineColor => s.outline_color = color(first, current, &u)?,
        Prop::OutlineOffset => s.outline_offset = px(first, &u)?,
        Prop::Transform => {
            s.transform = transform(toks, &u)?;
            mark(s, 1);
        }
        Prop::TransformOrigin => s.origin = origin(toks, &u)?,
        Prop::Translate => {
            mark(s, 2);
            s.translate = if word(Some(first)) == "none" {
                (Lp::default(), Lp::default())
            } else {
                (small(first, &u)?, toks.get(1).map_or(Some(Lp::default()), |t| small(t, &u))?)
            }
        }
        Prop::Scale => {
            mark(s, 4);
            s.scale = if word(Some(first)) == "none" {
                (1.0, 1.0)
            } else {
                let x = fraction(first, &u)?;
                (x, toks.get(1).map_or(Some(x), |t| fraction(t, &u))?)
            }
        }
        Prop::Rotate => {
            s.rotate = if word(Some(first)) == "none" { 0.0 } else { angle(first, &u)? };
            mark(s, 8);
        }
        Prop::OverscrollBehavior | Prop::OverscrollBehaviorX | Prop::OverscrollBehaviorY => {
            let (x, y) = pair(toks, |t| Some((matches!(word(Some(t)), "contain" | "none"), word(Some(t)) == "none")))?;
            if prop != Prop::OverscrollBehaviorY {
                (s.contain_scroll[0], s.plain_edge[0]) = x;
            }
            if prop != Prop::OverscrollBehaviorX {
                (s.contain_scroll[1], s.plain_edge[1]) = y;
            }
        }
        Prop::TouchAction => {
            let has = |names: &[&str]| toks.iter().any(|t| names.contains(&word(Some(t))));
            let all = has(&["auto", "manipulation"]);
            let way = |axis, one| all || has(&[axis, one]);
            s.pan = [[way("pan-x", "pan-left"), way("pan-x", "pan-right")], [way("pan-y", "pan-up"), way("pan-y", "pan-down")]];
        }
        Prop::ScrollSnapType => {
            let has = |names: &[&str]| toks.iter().any(|t| names.contains(&word(Some(t))));
            let strict = has(&["mandatory"]);
            s.snap_type = [strict && has(&["x", "inline", "both"]), strict && has(&["y", "block", "both"])];
        }
        Prop::ScrollSnapAlign => {
            let one = |t: &Tok| Some(SNAPS.iter().find(|(name, _)| *name == word(Some(t)))?.1);
            let (block, inline) = pair(toks, one)?;
            s.snap_align = [inline, block];
        }
        Prop::ScrollSnapStop => s.snap_stop = word(Some(first)) == "always",
        Prop::ClipPath => {
            s.polygon = match first {
                Tok::Func(name, args) if &**name == "polygon" => {
                    let corner = |toks: &[Tok]| Some((small(toks.first()?, &u)?, small(toks.get(1)?, &u)?));
                    let rule = |toks: &&[Tok]| !matches!(toks, [Tok::Ident(_)]);
                    Some(crate::value::split_commas(args).filter(rule).map(corner).collect::<Option<Vec<_>>>()?.into())
                }
                Tok::Ident(_) => None,
                _ => return None,
            }
        }
        Prop::ScrollBehavior => s.smooth_scroll = word(Some(first)) == "smooth",
        Prop::CaretColor => s.text.caret = if word(Some(first)) == "auto" { None } else { Some(paint(first)?) },
        Prop::AccentColor => s.text.accent = if word(Some(first)) == "auto" { None } else { Some(paint(first)?) },
        Prop::ScrollbarColor => {
            s.text.bar_color = match toks {
                [Tok::Ident(name)] if &**name == "auto" => None,
                [thumb, track] => {
                    color(thumb, current, &u)?;
                    color(track, current, &u)?;
                    Some(Rc::new([thumb.clone(), track.clone()]))
                }
                _ => return None,
            }
        }
        Prop::ScrollbarWidth => s.bar_width = BAR_WIDTHS.iter().position(|known| *known == word(Some(first)))? as u8,
        Prop::ColorScheme => {
            let has = |name: &str| toks.iter().any(|t| word(Some(t)) == name);
            s.text.scheme = match (has("light"), has("dark")) {
                (true, true) => Scheme::Both,
                (true, false) => Scheme::Light,
                (false, true) => Scheme::Dark,
                (false, false) => Scheme::Normal,
            }
        }
        Prop::PointerEvents => {
            s.text.pointer_events = word(Some(first)) != "none";
            s.own |= own::POINTER_EVENTS;
        }
        Prop::UserSelect => s.text.select = USER_SELECT.iter().position(|known| *known == word(Some(first)))? as u8,
        Prop::Cursor => {
            // Pictures of a page are not used, only the keyword that has to follow them.
            let mut parts: Vec<&[Tok]> = crate::value::split_commas(toks).collect();
            let [Tok::Ident(name)] = parts.pop()? else { return None };
            if !parts.iter().all(|p| matches!(p, [Tok::Func(..)] | [Tok::Func(..), Tok::Num(_), Tok::Num(_)])) {
                return None;
            }
            s.text.cursor = CURSORS.iter().position(|(known, _)| *known == &**name)? as u8;
        }
        Prop::ObjectFit => {
            s.fit = match word(Some(first)) {
                "fill" => Fit::Fill,
                "contain" => Fit::Contain,
                "cover" => Fit::Cover,
                "none" => Fit::None,
                "scale-down" => Fit::ScaleDown,
                _ => return None,
            }
        }
        Prop::ObjectPosition => s.fit_at = position(toks, &u)?,
        Prop::Transition | Prop::TransitionProperty | Prop::TransitionDuration | Prop::TransitionDelay | Prop::TransitionTiming
        | Prop::Animation | Prop::AnimationName | Prop::AnimationDuration | Prop::AnimationDelay | Prop::AnimationTiming
        | Prop::AnimationCount | Prop::AnimationDirection | Prop::AnimationFill | Prop::AnimationPlayState => {
            crate::motion::apply(&mut s.motion, prop, toks, &u)?
        }
    }
    Some(())
}

fn flex_direction(value: &str) -> Option<FlexDirection> {
    Some(match value {
        "row" => FlexDirection::Row,
        "row-reverse" => FlexDirection::RowReverse,
        "column" => FlexDirection::Column,
        "column-reverse" => FlexDirection::ColumnReverse,
        _ => return None,
    })
}

fn flex_wrap(value: &str) -> Option<FlexWrap> {
    Some(match value {
        "nowrap" => FlexWrap::NoWrap,
        "wrap" => FlexWrap::Wrap,
        "wrap-reverse" => FlexWrap::WrapReverse,
        _ => return None,
    })
}

/// Whole pixels of the screen, but not less than one.
fn whole_pixels(v: f32, ratio: f32) -> f32 {
    // The small part keeps a value that is whole already.
    if v > 0.0 { (v * ratio + 0.001).floor().max(1.0) / ratio } else { v }
}

/// A curve can go beyond its ends. These values cannot.
pub fn bound(s: &mut Style) {
    for v in [&mut s.text.size, &mut s.layout.flex_grow, &mut s.layout.flex_shrink, &mut s.outline_width].into_iter().chain(&mut s.border_width) {
        *v = v.max(0.0);
    }
    if let LineHeight::Factor(v) | LineHeight::Px(v) = &mut s.text.line_height {
        *v = v.max(0.0);
    }
}

/// Fixes values that depend on other properties, after every declaration. `ratio` is the number of screen pixels for a CSS pixel.
pub fn finish(s: &mut Style, blockified: bool, ratio: f32) {
    // Browsers lay out with the width that they can draw, so 1px is less than 1px on many phones.
    s.border_width = s.border_width.map(|v| whole_pixels(v, ratio));
    s.outline_width = whole_pixels(s.outline_width, ratio);
    if s.outer == Outer::Inline && (blockified || s.layout.position.is_out_of_flow()) {
        s.outer = Outer::Block;
        s.was_inline = !blockified;
    }
    let border = |i: usize| if s.border_look[i].shows() { s.border_width[i] } else { 0.0 };
    let from = LengthPercentage::from_length::<f32>;
    s.layout.border = Rect { top: from(border(T)), right: from(border(R)), bottom: from(border(B)), left: from(border(L)) };
    // `visible` computes to `auto` when the other axis scrolls.
    let o = &mut s.layout.overflow;
    let scrolls = |v: Overflow| matches!(v, Overflow::Hidden | Overflow::Scroll);
    if scrolls(o.x) && o.y == Overflow::Visible {
        o.y = Overflow::Scroll;
    }
    if scrolls(o.y) && o.x == Overflow::Visible {
        o.x = Overflow::Scroll;
    }
    s.clips = o.x != Overflow::Visible || o.y != Overflow::Visible;
    s.layout.scrollbar_width = 0.0;
    // Lines do not go into boxes inside of a line, nor into those out of the flow.
    let atom = s.outer == Outer::Inline && !matches!(s.layout.display, TDisplay::Block);
    if s.text.lines.is_some() && (atom || s.layout.position.is_out_of_flow()) {
        s.text.lines = None;
    }
    if s.decoration.lines != 0 {
        let own = own_line(s, ratio);
        s.text.lines = Some(s.text.lines.iter().flat_map(|l| l.iter()).copied().chain([own]).collect());
    }
}

fn own_line(s: &Style, ratio: f32) -> TextLine {
    // As in Chrome: whole pixels of the screen, and only the automatic thickness is rounded down. The small part keeps
    // a value that is whole already.
    let exact = (s.decoration.thickness.unwrap_or(s.text.size / 10.0) * ratio).clamp(1.0, 1.0e4);
    let automatic = s.decoration.thickness.is_none();
    let thickness = if automatic { (exact + 0.001).floor() } else { exact.round() };
    let exact = if automatic { exact } else { thickness };
    let offset = s.text.underline_offset.map_or((exact / 2.0 - 0.001).ceil(), |v| (v * ratio).clamp(-1.0e5, 1.0e5).round());
    TextLine { lines: s.decoration.lines, color: s.decoration.color.unwrap_or(s.text.color), thickness: thickness / ratio, offset: offset / ratio, half: exact / 2.0 / ratio }
}

/// The colour of the text moved, and that of its lines with it.
pub fn recolour_lines(s: &mut Style) {
    if s.decoration.lines == 0 || s.decoration.color.is_some() {
        return;
    }
    let color = s.text.color;
    if let Some(last) = s.text.lines.as_mut().and_then(|lines| Rc::make_mut(lines).last_mut()) {
        last.color = color;
    }
}

pub fn no_size() -> Size<Option<f32>> {
    Size { width: None, height: None }
}
