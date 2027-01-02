//! Taffy integration and inline layout.

use crate::container::Containment;
use crate::dom::{Tree, Kind, NodeId, NONE};
use crate::engine::{flag, hosted, Engine, LAYOUT_STACK};
use crate::host::{features, hold, object, wrap, Host, Run, Seg};
use crate::parts::Parts;
use crate::style::{Case, Ident, LineHeight, OverflowWrap, Style, VAlign, WordBreak, WrapStyle};
use crate::value::Calc;
use std::rc::Rc;
use taffy::geometry::{Point, Rect, Size};
use taffy::style::{AvailableSpace, BoxSizing, CalcHandle, CompactLength, Dimension, Display, LengthPercentage, LengthPercentageAuto, Style as TStyle};
use taffy::{MaybeResolve, ResolveOrZero};
use taffy::tree::{
    AxisStaticEdge, AxisStaticPosition, Cache, Layout, LayoutInput, LayoutOutput, NodeId as TId, OofCandidate, OofCandidates, OofPositioningArea, RequestedAxis,
    RunMode, SizingMode,
};
use taffy::style::{Direction, Position};
use taffy::{
    compute_block_layout, compute_cached_layout, compute_flexbox_layout, compute_grid_layout, compute_hidden_layout,
    compute_leaf_layout, compute_oof_layout, compute_root_layout, BlockContext,
};

#[derive(Default)]
pub struct BoxState {
    pub boxes: Vec<NodeId>,
    pub anonymous: Vec<NodeId>,
    /// Out-of-flow boxes that this box is the containing block of.
    pub hoisted: Vec<TId>,
    pub cache: Cache,
    /// The layout style with numbers in place of keywords such as `min-width: fit-content`. Only boxes that have one need it.
    pub limits: Option<Box<TStyle<Ident>>>,
    /// Baselines of an inline-level box by its width, its height and the width of the line. To find one lays the box out.
    pub baselines: Vec<([u32; 3], f32)>,
    /// The last baseline of a block container, from the top of its border.
    pub last_baseline: Option<f32>,
    /// The `<legend>` of a `<fieldset>`: the last one of `boxes`. It stands above the padding and is no flex or grid item.
    pub legend: NodeId,
    pub layout: Layout,
    pub ifc: Option<Box<Ifc>>,
    pub scroll: [f32; 2],
    pub item: u32,
    /// The item of the inner parts of a control, or 0.
    pub parts: u32,
    /// The item of the text, when boxes with a negative `z-index` are between it and the background, or 0.
    pub front: u32,
    /// Clips the box where a `z-index` takes it out of the item of a box that clips.
    pub sleeve: Option<Box<crate::paint::Sleeve>>,
    /// The containing block that paints this out-of-flow box.
    pub hoisted_by: NodeId,
    pub painted: Option<Box<crate::paint::Painted>>,
    /// Grows when the inline content is placed again.
    pub version: u32,
    /// The paint that put this box into a list whose hidden part costs nothing, see `Rows`. 0 for a box that always shows.
    pub row_of: u32,
    /// The box is in the hidden part of its list.
    pub hidden: bool,
    /// Nothing in the box shows, and the last paint left it out. What the item has is from an earlier one.
    pub blank: bool,
}

impl BoxState {
    /// Whether the host draws the item.
    pub fn shows(&self) -> bool {
        !self.hidden && !self.blank
    }

    pub fn hide(&mut self, hidden: bool, blank: bool, host: &mut dyn Host) {
        let shown = self.shows();
        (self.hidden, self.blank) = (hidden, blank);
        if self.shows() != shown {
            host.show_item(self.item, !shown);
        }
    }

    /// Drops everything that depends on the content.
    pub fn forget(&mut self) {
        self.cache.clear();
        self.baselines.clear();
        self.limits = None;
    }
}

#[derive(Clone, Copy, PartialEq)]
pub enum Item {
    /// Text of a node; the run index is the item index.
    Text(NodeId),
    /// An inline-level box.
    Atom(NodeId),
    /// The bullet of a list item, inside.
    Bullet(NodeId),
    /// Margin, border and padding where an inline element begins or ends.
    Opening,
    /// Also a text of which nothing is left.
    Closing,
    Break,
}

/// An inline formatting context.
pub struct Ifc {
    pub items: Vec<Item>,
    /// The texts of all items in one, and where each ends. Most have none.
    text: String,
    ends: Vec<usize>,
    pub paragraph: u32,
    /// The paragraph with only an ellipsis, or 0.
    dots: u32,
    /// Width without soft breaks.
    natural: f32,
    /// The block does not wrap, but an inline element in it does.
    rewraps: bool,
    /// Atoms changed size: shape again.
    pub stale: bool,
    atoms: Vec<Size<f32>>,
    /// The width that the sizes in `atoms` are for.
    room: Option<AvailableSpace>,
    /// The height that percentages of the boxes in the lines count from, or `None` where the content gives the height.
    tall: Option<f32>,
    /// The parts in `placed` belong to the paragraph.
    set: bool,
    edges: Vec<f32>,
    /// The boxes out of the flow, each with the number of items before it.
    outside: Vec<(NodeId, u32)>,
    /// The inline elements and pseudo elements, those further out first.
    pub inlines: Vec<Inline>,
    /// The innermost of them for each item, or `NONE`. Empty when there are none.
    within: Vec<u32>,
    /// The parts of their boxes, line by line.
    pub slices: Vec<Slice>,
    sizes: Vec<(u32, Size<f32>)>,
    /// Sizes of a text with boxes by the space, and whether the smallest width was asked for. Without them, boxes in boxes
    /// would take twice the time for each level.
    measured: Vec<((AvailableSpace, bool), Size<f32>)>,
    pub placed: Vec<Placed>,
    pub color_key: u64,
    /// Of the first line.
    pub baseline: Option<f32>,
}

impl Ifc {
    /// The text of an item, as it shows. The ellipsis has none.
    pub fn text_of(&self, item: usize) -> &str {
        let Some(&end) = self.ends.get(item) else { return "" };
        let start = if item == 0 { 0 } else { self.ends[item - 1] };
        &self.text[start..end]
    }
}

/// The `item` of an ellipsis, which belongs to the block.
pub const DOTS: u32 = u32::MAX;

#[derive(Clone, Copy, Debug)]
pub struct Placed {
    pub item: u32,
    pub seg: u32,
    /// Its letters in the text of the item, also those that an ellipsis takes away. For the ellipsis itself: the last item with
    /// text in the line, and where the line ends in there.
    pub letters: [u32; 2],
    /// Top and bottom of the line. Two lines have different ones.
    pub line: [f32; 2],
    pub x: f32,
    pub width: f32,
    pub baseline: f32,
    pub ascent: f32,
    pub descent: f32,
}

/// An inline element with its place in `Ifc::inlines`.
pub struct Inline {
    pub node: NodeId,
    /// The one around it, or `NONE`.
    around: u32,
    margin: [f32; 2],
    /// What the block shows of it now.
    pub shown: Option<Rc<Style>>,
}

/// The box of an inline element in one line.
#[derive(Clone, Copy, Debug)]
pub struct Slice {
    pub inline: u32,
    pub x: f32,
    pub width: f32,
    pub baseline: f32,
    /// From the baseline to the outer edges of the border.
    pub above: f32,
    pub below: f32,
    /// Whether the element begins and ends here. Only there it has a side.
    pub ends: [bool; 2],
    /// It is behind the parts of `Ifc::placed` from here on.
    pub before: u32,
}

impl Slice {
    /// Left, top, width and height in the box of the block.
    pub fn rect(&self) -> [f32; 4] {
        [self.x, self.baseline - self.above, self.width, self.above + self.below]
    }
}

/// Parts of text and the lines they are in.
#[derive(Default)]
pub struct Lines {
    segs: Vec<Seg>,
    boxes: Vec<LineBox>,
}

struct LineBox {
    first: usize,
    last: usize,
    ascent: f32,
    descent: f32,
    width: f32,
}

/// The room for the lines of a box. The box can be a rounding error narrower than the text that it was sized for.
fn with_slack(width: f32) -> f32 {
    width + 0.02
}

/// Widths change without end while a window or an animation moves, so only some answers stay.
fn remember<K, V>(list: &mut Vec<(K, V)>, key: K, value: V) {
    if list.len() == 16 {
        list.clear();
    }
    list.push((key, value));
}

impl Engine {
    // ------------------------------------------------------- inline content

    /// Collects the inline items of a block container.
    pub fn gather(&mut self, owner: NodeId, nodes: &[NodeId], boxes: &mut Vec<NodeId>) -> Ifc {
        let mut ifc = Ifc {
            room: None,
            tall: None,
            set: false,
            items: Vec::new(),
            text: String::new(),
            ends: Vec::new(),
            paragraph: 0,
            dots: 0,
            natural: 0.0,
            rewraps: false,
            stale: true,
            atoms: Vec::new(),
            edges: Vec::new(),
            outside: Vec::new(),
            inlines: Vec::new(),
            within: Vec::new(),
            slices: Vec::new(),
            sizes: Vec::new(),
            measured: Vec::new(),
            placed: Vec::new(),
            color_key: 0,
            baseline: None,
        };
        // Collapsible white space at the start of a line disappears.
        let mut space = true;
        for &node in nodes {
            // An element or pseudo element with a text of its own, in its box or in an anonymous one below.
            let own_text = node == owner || node == self.nodes[owner as usize].box_parent;
            self.gather_node(owner, node, own_text, NONE, &mut ifc, boxes, &mut space);
        }
        // And at the end of the block.
        for index in (0..ifc.items.len()).rev() {
            match ifc.items[index] {
                Item::Text(node) => {
                    if self.nodes[node as usize].style.text.preserve {
                        break;
                    }
                    let kept = ifc.text_of(index).trim_end_matches(' ').len();
                    // The items after this one have no text.
                    let end = if index == 0 { 0 } else { ifc.ends[index - 1] } + kept;
                    ifc.text.truncate(end);
                    ifc.ends[index..].fill(end);
                    if kept > 0 {
                        break;
                    }
                    // Nothing is left to draw.
                    ifc.items[index] = Item::Closing;
                }
                Item::Opening | Item::Closing => {}
                _ => break,
            }
        }
        ifc
    }

    /// Where each letter that shows comes from: its start and end in the text of the node.
    pub fn letters_of(&self, ifc: &Ifc, item: usize) -> Vec<[usize; 2]> {
        let Some(&Item::Text(node)) = ifc.items.get(item) else { return Vec::new() };
        let slot = &self.nodes[node as usize];
        let (raw, text) = (slot.text.as_deref().unwrap_or_default(), &slot.style.text);
        let mut space = self.follows_space(ifc, item);
        let left: Vec<(usize, char)> = if text.preserve { raw.char_indices().collect() } else { left_over(raw, &mut space).collect() };
        // White space at the end of the block is cut off.
        let shown = ifc.text_of(item).chars().count();
        let widths = text.case.widths(left.iter().map(|(_, c)| *c));
        left.iter().zip(widths).flat_map(|((at, _), count)| std::iter::repeat_n([*at, *at + raw[*at..].chars().next().map_or(0, char::len_utf8)], count)).take(shown).collect()
    }

    /// Whether white space at the start of an item disappears.
    fn follows_space(&self, ifc: &Ifc, item: usize) -> bool {
        for index in (0..item).rev() {
            match ifc.items[index] {
                // The marker of a list item stands for itself.
                Item::Text(node) if self.nodes[node as usize].kind == Kind::Element => {}
                Item::Text(node) => return !self.nodes[node as usize].style.text.preserve && ifc.text_of(index).ends_with(' '),
                Item::Atom(_) => return false,
                Item::Break => return true,
                Item::Bullet(_) | Item::Opening | Item::Closing => {}
            }
        }
        true
    }

    /// Whether a block in an inline element comes last. It has its lines for itself.
    fn ends_with_block(&self, ifc: &Ifc) -> bool {
        let last = ifc.items.iter().rev().find(|item| !matches!(item, Item::Opening | Item::Closing));
        matches!(last, Some(Item::Atom(atom)) if self.is_block_in_line(*atom))
    }

    /// `<a><div>…</div></a>`: a box of the block kind among the parts of a line.
    fn is_block_in_line(&self, atom: NodeId) -> bool {
        self.nodes[atom as usize].style.outer == crate::style::Outer::Block
    }

    /// Where a block in a line begins. `text-align` does not move it, and margins of `auto` share the free space.
    fn block_start(&self, atom: NodeId, direction: Direction, free: f32) -> f32 {
        let margin = &self.nodes[atom as usize].style.layout.margin;
        match (margin.left.is_auto(), margin.right.is_auto()) {
            (true, true) => free / 2.0,
            (true, false) => free,
            (false, false) if direction == Direction::Rtl => free,
            _ => 0.0,
        }
    }

    fn gather_node(&mut self, owner: NodeId, node: NodeId, own_text: bool, within: u32, ifc: &mut Ifc, boxes: &mut Vec<NodeId>, space: &mut bool) {
        // The text of the item is already at the end of `ifc.text`.
        let push = |ifc: &mut Ifc, within: u32, item: Item, edge: f32| {
            if !ifc.inlines.is_empty() {
                // The items from before the first inline element are in none.
                ifc.within.resize(ifc.items.len(), NONE);
                ifc.within.push(within);
            }
            ifc.items.push(item);
            ifc.ends.push(ifc.text.len());
            ifc.atoms.push(Size::ZERO);
            ifc.edges.push(edge);
        };
        let slot = &self.nodes[node as usize];
        let style = slot.style.clone();
        if slot.kind == Kind::Text || own_text {
            if slot.kind == Kind::Element && style.marker().is_some_and(|m| m.inside) && !self.shows_alt(node) {
                match self.marker_text(node) {
                    Some(text) => {
                        ifc.text.push_str(&text);
                        push(ifc, within, Item::Text(node), 0.0);
                    }
                    None => {
                        let style = self.marker_style(node).clone();
                        let advance = self.bullet(&style).advance;
                        push(ifc, within, Item::Bullet(node), advance);
                    }
                }
                return;
            }
            let after_block = self.ends_with_block(ifc);
            *space |= after_block;
            let start = ifc.text.len();
            collapse(slot.text.as_deref().unwrap_or_default(), &style, space, &mut ifc.text);
            if ifc.text.len() > start {
                if after_block {
                    let text = ifc.text.split_off(start);
                    ifc.text.push('\n');
                    push(ifc, within, Item::Break, 0.0);
                    ifc.text.push_str(&text);
                }
                push(ifc, within, Item::Text(node), 0.0);
            }
            // A pseudo element or a picture that failed is its own text. Its box can be the owner here, which must not
            // become its own parent.
            if self.nodes[node as usize].kind == Kind::Text {
                self.nodes[node as usize].box_parent = owner;
            }
            return;
        }
        if style.layout.position.is_out_of_flow() {
            self.ensure_box(node, owner);
            boxes.push(node);
            ifc.outside.push((node, ifc.items.len() as u32));
            return;
        }
        let after_block = self.ends_with_block(ifc);
        if self.is_br(node) {
            if after_block {
                ifc.text.push('\n');
                push(ifc, within, Item::Break, 0.0);
            }
            ifc.text.push('\n');
            push(ifc, within, Item::Break, 0.0);
            *space = true;
            return;
        }
        let is_atom = slot.flags & flag::REPLACED != 0
            || self.shows_alt(node)
            || !matches!(style.layout.display, Display::Block)
            || style.outer == crate::style::Outer::Block;
        if is_atom {
            self.ensure_box(node, owner);
            boxes.push(node);
            let begun = ifc.items.iter().rev().find(|item| !matches!(item, Item::Opening | Item::Closing));
            if after_block || style.outer == crate::style::Outer::Block && begun.is_some_and(|item| *item != Item::Break) {
                ifc.text.push('\n');
                push(ifc, within, Item::Break, 0.0);
            }
            push(ifc, within, Item::Atom(node), 0.0);
            *space = false;
            return;
        }
        let pseudo = slot.kind == Kind::Pseudo;
        self.drop_box(node);
        self.nodes[node as usize].box_parent = owner;
        let margin = self.margins(node, 0.0);
        ifc.inlines.push(Inline { node, around: within, margin: [margin.left, margin.right], shown: None });
        let within = ifc.inlines.len() as u32 - 1;
        let edge = |left: bool| {
            let pick = |r: &Rect<LengthPercentage>| if left { r.left } else { r.right };
            let margin = if left { style.layout.margin.left } else { style.layout.margin.right };
            let calcs = self.calcs.borrow();
            let resolve = |v: LengthPercentageAuto| v.resolve_to_option(0.0, |h, b| calcs.resolve(h, b)).unwrap_or(0.0);
            resolve(pick(&style.layout.padding).into()) + resolve(pick(&style.layout.border).into()) + resolve(margin)
        };
        let (left, right) = (edge(true), edge(false));
        // A negative margin can take away as much as the padding adds.
        if left != 0.0 || margin.left != 0.0 {
            push(ifc, within, Item::Opening, left);
        }
        let mut flat = Vec::new();
        if pseudo {
            self.gather_node(owner, node, true, within, ifc, boxes, space);
        } else {
            self.flat_children(node, &mut flat);
        }
        for child in flat {
            self.gather_node(owner, child, false, within, ifc, boxes, space);
        }
        if right != 0.0 || margin.right != 0.0 {
            push(ifc, within, Item::Closing, right);
        }
    }

    pub fn free_text(&mut self, ifc: &Ifc) {
        for paragraph in [ifc.paragraph, ifc.dots] {
            if paragraph != 0 {
                self.host.free_paragraph(paragraph);
            }
        }
    }

    /// Handle and width of an ellipsis in the font of the block.
    fn dots(&mut self, ifc: &mut Ifc, style: &Style) -> Seg {
        if ifc.dots == 0 {
            ifc.dots = self.shape_dots(style);
        }
        self.place_dots(ifc.dots)
    }

    /// The paragraph of an ellipsis. The caller has to free it.
    pub fn shape_dots(&mut self, style: &Style) -> u32 {
        let run = Run {
            text: "…",
            font: self.font_of(style),
            size: style.text.size,
            letter_spacing: style.text.letter_spacing,
            width: 0.0,
            features: 0,
        };
        self.host.shape(&[run]).0
    }

    /// Handle and width of the only part of an ellipsis.
    pub fn place_dots(&mut self, paragraph: u32) -> Seg {
        let mut out = self.spare_lines.pop().unwrap_or_default();
        self.host.wrap(paragraph, f32::INFINITY, wrap::COMMIT, &mut out.segs);
        let first = out.segs.first().copied().unwrap_or_default();
        self.keep_lines(out);
        first
    }

    /// `text-overflow: ellipsis` of a block that cuts off what does not fit.
    fn has_ellipsis(&self, node: NodeId) -> bool {
        let slot = &self.nodes[node as usize];
        let parent = slot.box_parent;
        // The lines between the blocks inside of a block belong to it.
        let owner = if slot.kind == Kind::Anonymous && parent != NONE && self.nodes[parent as usize].style.layout.display == Display::Block { parent } else { node };
        let style = &self.nodes[owner as usize].style;
        style.ellipsis && style.clips
    }

    pub fn font_of(&mut self, style: &Style) -> u32 {
        /// A page has few fonts, and `fonts` needs a hash of the names.
        const LAST: usize = 8;
        let text = &style.text;
        let same = |a: &Rc<str>, b: &Rc<str>| Rc::ptr_eq(a, b) || a == b;
        let known = self.last_fonts.iter().find(|((family, weight, italic, lang), _)| {
            *weight == text.weight && *italic == text.italic && same(family, &text.family) && same(lang, &text.lang)
        });
        if let Some((_, font)) = known {
            return *font;
        }
        let key = (text.family.clone(), text.weight, text.italic, text.lang.clone());
        let font = match self.fonts.get(&key) {
            Some(&font) => font,
            None => {
                let font = self.host.font(&key.0, key.1, key.2, &key.3);
                self.fonts.insert(key.clone(), font);
                font
            }
        };
        if self.last_fonts.len() == LAST {
            self.last_fonts.remove(0);
        }
        self.last_fonts.push((key, font));
        font
    }

    /// Ascent and descent of a line that holds only text of this style.
    pub fn text_extent(&mut self, style: &Style) -> (f32, f32, f32, f32) {
        let font = self.font_of(style);
        let (ascent, descent) = self.host.font_metrics(font, style.text.size);
        // Baselines sit on pixels of the screen.
        let ratio = self.pixel_ratio;
        let (ascent, descent) = ((ascent * ratio).round() / ratio, (descent * ratio).round() / ratio);
        let height = match style.text.line_height {
            LineHeight::Normal => return (ascent, descent, ascent, descent),
            LineHeight::Factor(f) => f * style.text.size,
            LineHeight::Px(v) => v,
        };
        // Chrome floors the half leading above the text.
        let above = ascent + ((height - ascent - descent) / 2.0 * ratio + 0.001).floor() / ratio;
        (above, height - above, ascent, descent)
    }

    /// The same for the value of a control. The arrow of a `<select>` comes with the line height of the font, as in browsers.
    pub fn value_extent(&mut self, node: NodeId, style: &Style) -> (f32, f32, f32, f32) {
        let (above, below, ascent, descent) = self.text_extent(style);
        if self.has_arrow(node, style) { (ascent, descent, ascent, descent) } else { (above, below, ascent, descent) }
    }

    /// Shapes the text if something changed. The boxes in the lines depend on the width of the lines.
    fn prepare(&mut self, node: NodeId, ifc: &mut Ifc, room: AvailableSpace) {
        let mut again = ifc.stale || ifc.paragraph == 0;
        if again || ifc.room != Some(room) {
            ifc.room = Some(room);
            for index in 0..ifc.items.len() {
                if let Item::Atom(child) = ifc.items[index] {
                    let size = self.atom_size(child, room, ifc.tall);
                    again |= size != ifc.atoms[index];
                    ifc.atoms[index] = size;
                }
            }
        }
        if again {
            self.shape(node, ifc);
        }
    }

    fn shape(&mut self, node: NodeId, ifc: &mut Ifc) {
        ifc.sizes.clear();
        ifc.stale = false;
        ifc.set = false;
        let owner = self.nodes[node as usize].style.clone();
        let holds = self.holds(&owner, ifc);
        ifc.rewraps = owner.text.nowrap && !holds.is_empty();
        let mut runs = Vec::with_capacity(ifc.items.len());
        for (index, item) in ifc.items.iter().enumerate() {
            let style = match item {
                Item::Text(node) => self.text_style(*node).clone(),
                _ => owner.clone(),
            };
            runs.push(Run {
                text: ifc.text_of(index),
                font: self.font_of(&style),
                size: style.text.size,
                letter_spacing: style.text.letter_spacing,
                width: ifc.atoms[index].width + ifc.edges[index],
                features: match item {
                    Item::Atom(_) | Item::Bullet(_) => object::BOX,
                    Item::Text(node) if self.nodes[*node as usize].style.list_item && self.nodes[*node as usize].kind == Kind::Element => style.text.features | features::TABULAR,
                    Item::Opening => object::OPENING_EDGE,
                    Item::Closing => object::CLOSING_EDGE,
                    _ => style.text.features | style.text.line_break,
                } | holds.get(index).copied().unwrap_or(0),
            });
        }
        self.free_text(ifc);
        (ifc.paragraph, ifc.natural) = self.host.shape(&runs);
        ifc.dots = 0;
        self.stats.measured += 1;
    }

    /// Bits of `host::hold` for each item. Empty where all of the block wraps or nothing does. As in Chrome, a line can
    /// end between two items if the first one wraps, or an element that ends between them, or the one around such an element.
    fn holds(&self, owner: &Style, ifc: &Ifc) -> Vec<u32> {
        let nowrap = |scope: u32| if scope == NONE { owner.text.nowrap } else { self.nodes[ifc.inlines[scope as usize].node as usize].style.text.nowrap };
        if (0..ifc.inlines.len() as u32).all(|inline| nowrap(inline) == owner.text.nowrap) {
            return Vec::new();
        }
        let scope = |index: usize| ifc.within.get(index).copied().unwrap_or(NONE);
        // An edge belongs to its element, but a line ends outside of it: between the last item with content and the next one.
        let mut last: Option<usize> = None;
        (0..ifc.items.len()).map(|index| {
            if matches!(ifc.items[index], Item::Opening | Item::Closing) {
                return 0;
            }
            let inside = nowrap(scope(index));
            let before = last.replace(index).is_some_and(|last| {
                let (mut from, mut to) = (scope(last), scope(index));
                let mut held = nowrap(from);
                // Those further out come first, and `NONE` is the block.
                while from != to {
                    if from == NONE || to != NONE && to > from {
                        to = ifc.inlines[to as usize].around;
                    } else {
                        let around = ifc.inlines[from as usize].around;
                        held &= nowrap(from) && nowrap(around);
                        from = around;
                    }
                }
                // The line would end before a space at the start of an element, so this element decides.
                if ifc.text_of(index).starts_with(' ') && scope(index) != from {
                    held = inside && (held || matches!(ifc.items[last], Item::Text(_)));
                }
                held
            });
            (if inside { hold::INSIDE } else { 0 }) | (if before { hold::BEFORE } else { 0 })
        }).collect()
    }

    /// The style that Taffy sees.
    fn box_style(&self, node: usize) -> &TStyle<Ident> {
        let slot = &self.nodes[node];
        slot.layout.as_deref().and_then(|l| l.limits.as_deref()).unwrap_or(&slot.style.layout)
    }

    /// The same for a layout that changes the engine meanwhile: the own limits of the box if it has some, or else those of
    /// `style`. A copy of a whole style is large.
    fn own_limits(&self, node: usize) -> Option<Box<TStyle<Ident>>> {
        self.nodes[node].layout.as_deref().and_then(|l| l.limits.clone())
    }

    fn resolve_limits(&mut self, node: TId) {
        for index in 0..self.state(node).boxes.len() {
            self.resolve_limit(self.state(node).boxes[index] as usize);
        }
    }

    /// Taffy knows only lengths and percentages as minimum and maximum: measures a box that has a keyword there.
    fn resolve_limit(&mut self, child: usize) {
        let style = self.nodes[child].style.clone();
        let (min, max) = (style.layout.min_size.width, style.layout.max_size.width);
        let is_keyword = |v: LengthPercentageAuto| v.into_raw().is_sizing_keyword();
        let legend = self.state(TId::from(child)).legend;
        let has_keyword = is_keyword(min) || is_keyword(max);
        if !has_keyword && legend == NONE || self.state(TId::from(child)).limits.is_some() {
            return;
        }
        let layout = if legend == NONE { style.layout.clone() } else { self.style_with_legend(child, legend) };
        if !has_keyword {
            self.set_limits(child, layout);
            return;
        }
        let mut free = layout.clone();
        free.size.width = Dimension::auto();
        (free.min_size.width, free.max_size.width) = (LengthPercentageAuto::auto(), LengthPercentageAuto::auto());
        self.set_limits(child, free);
        let mut width = |space: AvailableSpace| {
            let inputs = LayoutInput {
                run_mode: RunMode::ComputeSize,
                sizing_mode: SizingMode::InherentSize,
                axis: RequestedAxis::Horizontal,
                known_dimensions: Size::NONE,
                known_dimensions_are_definite: Size { width: false, height: false },
                parent_size: Size::NONE,
                available_space: Size { width: space, height: AvailableSpace::MaxContent },
                vertical_margins_are_collapsible: taffy::geometry::Line::FALSE,
            };
            taffy::LayoutPartialTree::compute_child_layout(self, TId::from(child), inputs).size.width
        };
        let (least, most) = (width(AvailableSpace::MinContent), width(AvailableSpace::MaxContent));
        let margins = self.margins(child as NodeId, 0.0);
        let edges = {
            let calcs = self.calcs.borrow();
            let part = |v: LengthPercentage| LengthPercentageAuto::from(v).resolve_to_option(0.0, |h, b| calcs.resolve(h, b)).unwrap_or(0.0);
            part(layout.padding.left) + part(layout.padding.right) + part(layout.border.left) + part(layout.border.right)
        };
        // Taffy adds the edges again where the limits are for the content box.
        let edges = if layout.box_sizing == BoxSizing::ContentBox { edges } else { 0.0 };
        let (least, most) = (least - edges, most - edges);
        let number = |v: LengthPercentageAuto| {
            let raw = v.into_raw();
            if !raw.is_sizing_keyword() {
                return v;
            }
            match raw.tag() {
                CompactLength::MIN_CONTENT_TAG => LengthPercentageAuto::length(least),
                CompactLength::MAX_CONTENT_TAG => LengthPercentageAuto::length(most),
                _ if most - least < 0.01 => LengthPercentageAuto::length(most),
                _ => {
                    let px = |px: f32| Calc::Lin { px, pct: 0.0 };
                    let space = Calc::Lin { px: -margins.left - margins.right - edges, pct: 100.0 };
                    let fit = Calc::Min(vec![px(most), Calc::Max(vec![px(least), space])]);
                    LengthPercentageAuto::calc(self.calcs.borrow_mut().handle(fit))
                }
            }
        };
        let mut limited = layout;
        (limited.min_size.width, limited.max_size.width) = (number(min), number(max));
        self.set_limits(child, limited);
    }

    /// The content of a size container does not count for its width: gives it the width that it has when empty.
    fn contain_width(&self, node: usize, inputs: &mut LayoutInput) {
        if self.nodes[node].style.container == Containment::Normal || inputs.known_dimensions.width.is_some() {
            return;
        }
        let style = self.box_style(node);
        if inputs.sizing_mode == SizingMode::InherentSize && !style.size.width.is_auto() {
            return;
        }
        let (basis, calcs) = (inputs.parent_size.width, self.calcs.borrow());
        let calc = |handle: CalcHandle, basis: f32| calcs.resolve(handle, basis);
        let edges = edges(style, basis, calc).width;
        let adjust = if style.box_sizing == BoxSizing::ContentBox { edges } else { 0.0 };
        let least = style.min_size.width.maybe_resolve(basis, calc).map_or(0.0, |v| v + adjust);
        inputs.known_dimensions.width = Some(edges.max(least));
        inputs.known_dimensions_are_definite.width = true;
    }

    /// The layout style of a box, with room for its legend above the padding.
    fn style_with_legend(&mut self, node: usize, legend: NodeId) -> TStyle<Ident> {
        let mut style = self.nodes[node].style.layout.clone();
        self.resolve_limit(legend as usize);
        // As in Chrome, its margin above does not count, and the one below takes no more than its height.
        let height = (self.atom_size(legend, AvailableSpace::MaxContent, None).height - self.margins(legend, 0.0).top).max(0.0);
        let padding = LengthPercentageAuto::from(style.padding.top).resolve_to_option(0.0, |h, b| self.calcs.borrow().resolve(h, b));
        style.padding.top = LengthPercentage::length(padding.unwrap_or(0.0) + height);
        style
    }

    fn place_legend(&mut self, node: usize, legend: NodeId, output: &mut LayoutOutput) {
        let style = self.nodes[node].style.clone();
        let edge = |v: LengthPercentage| LengthPercentageAuto::from(v).resolve_to_option(0.0, |h, b| self.calcs.borrow().resolve(h, b)).unwrap_or(0.0);
        let (padding, border) = (&style.layout.padding, &style.layout.border);
        let (left, top) = (edge(padding.left) + edge(border.left), edge(border.top));
        let space = output.size.width - left - edge(padding.right) - edge(border.right);
        let mut size = self.atom_size(legend, AvailableSpace::MaxContent, None);
        let own = &self.nodes[legend as usize].style.layout.size.width;
        if own.into_raw().is_length_percentage_or_calc() {
            let margins = self.margins(legend, space);
            let calcs = self.calcs.borrow();
            size.width = own.maybe_resolve(space, |h, b| calcs.resolve(h, b)).map_or(size.width, |w| w + margins.left + margins.right);
        }
        size.width = size.width.min(space.max(0.0));
        let top = top - self.margins(legend, space).top;
        let mut inner = self.place_atom(legend, size, left, top, 0, space);
        output.oof_candidates.append(&mut inner);
    }

    fn set_limits(&mut self, child: usize, style: TStyle<Ident>) {
        let state = self.state_mut(TId::from(child));
        state.limits = Some(Box::new(style));
        state.cache.clear();
        state.baselines.clear();
    }

    /// The content of a box is never smaller than 0, so a known size holds at least the padding and the border. A percentage
    /// in the box would count from a negative number otherwise.
    fn hold_edges(&self, node: usize, inputs: &mut LayoutInput) {
        let known = &mut inputs.known_dimensions;
        if known.width.is_none() && known.height.is_none() {
            return;
        }
        let calcs = self.calcs.borrow();
        let least = edges(self.box_style(node), inputs.parent_size.width, |handle, basis| calcs.resolve(handle, basis));
        known.width = known.width.map(|v| v.max(least.width));
        known.height = known.height.map(|v| v.max(least.height));
    }

    /// Margin box of an inline-level box in lines of this width. Without a width of its own it is as wide as its content,
    /// but not wider than the line as long as the content can wrap.
    fn atom_size(&mut self, child: NodeId, room: AvailableSpace, tall: Option<f32>) -> Size<f32> {
        let line = room.into_option();
        let margin = self.margins(child, line.unwrap_or(0.0));
        if let Some(width) = Some(room).filter(|r| *r == AvailableSpace::MinContent).and_then(|_| self.pressed_width(child)) {
            return Size { width: width + margin.left + margin.right, height: 0.0 };
        }
        let inputs = |width: Option<f32>, space: AvailableSpace| LayoutInput {
            run_mode: RunMode::ComputeSize,
            sizing_mode: SizingMode::InherentSize,
            axis: RequestedAxis::Both,
            known_dimensions: Size { width, height: None },
            known_dimensions_are_definite: Size { width: width.is_some(), height: false },
            parent_size: Size { width: line, height: tall },
            available_space: Size { width: space, height: AvailableSpace::MaxContent },
            vertical_margins_are_collapsible: taffy::geometry::Line::FALSE,
        };
        let id = TId::from(child as usize);
        let mut size = |width, space| taffy::LayoutPartialTree::compute_child_layout(self, id, inputs(width, space)).size;
        let most = size(None, AvailableSpace::MaxContent);
        let space = match room {
            AvailableSpace::Definite(line) => (line - margin.left - margin.right).max(0.0),
            AvailableSpace::MinContent => 0.0,
            AvailableSpace::MaxContent => f32::INFINITY,
        };
        let mut out = most;
        let slot = &self.nodes[child as usize];
        let own = slot.style.layout.size.width;
        if self.is_block_in_line(child) && own.is_auto() && slot.flags & flag::REPLACED == 0 && space.is_finite() && room != AvailableSpace::MinContent {
            let limit = |v: LengthPercentageAuto| v.resolve_to_option(line.unwrap_or(0.0), |h, b| self.calcs.borrow().resolve(h, b));
            // A keyword as a limit is a length there.
            let style = self.box_style(child as usize);
            let limits = (limit(style.max_size.width), limit(style.min_size.width));
            let width = space.min(limits.0.unwrap_or(f32::INFINITY)).max(limits.1.unwrap_or(0.0));
            let out = taffy::LayoutPartialTree::compute_child_layout(self, id, inputs(Some(width), AvailableSpace::Definite(width))).size;
            return Size { width: out.width + margin.left + margin.right, height: out.height + margin.top + margin.bottom };
        }
        let smallest = own.into_raw().tag() == CompactLength::MIN_CONTENT_TAG;
        if most.width > space || smallest {
            if slot.flags & flag::REPLACED == 0 && (smallest || fits_content(own)) {
                let mut size = |width, space| taffy::LayoutPartialTree::compute_child_layout(self, id, inputs(width, space)).size;
                let least = size(None, AvailableSpace::MinContent);
                let width = if smallest { least.width } else { least.width.max(space) };
                if width < most.width {
                    out = size(Some(width), AvailableSpace::Definite(width));
                }
            }
        }
        Size { width: out.width + margin.left + margin.right, height: out.height + margin.top + margin.bottom }
    }

    /// What a control or a picture with a width in percent adds to the narrowest line: the percentage counts as 0 there.
    /// Browsers look at `max-width` only for pictures.
    fn pressed_width(&self, node: NodeId) -> Option<f32> {
        let slot = &self.nodes[node as usize];
        let style = &slot.style.layout;
        // A keyword as a limit is a length there.
        let limits = self.box_style(node as usize);
        let limited = slot.control.is_none() && style.max_size.width.into_raw().uses_percentage();
        if !style.item_is_compressible_replaced || !(limited || style.size.width.into_raw().uses_percentage()) {
            return None;
        }
        let calcs = self.calcs.borrow();
        let calc = |h: CalcHandle, b: f32| calcs.resolve(h, b);
        let edges = edges(style, Some(0.0), calc).width;
        let more = if style.box_sizing == BoxSizing::ContentBox { edges } else { 0.0 };
        let side = |v: LengthPercentageAuto| v.resolve_to_option(0.0, calc).map(|v| v + more);
        let width = [style.size.width.maybe_resolve(Some(0.0), calc).map(|v| v + more), side(limits.max_size.width)].into_iter().flatten().fold(f32::INFINITY, f32::min);
        Some(width.max(side(limits.min_size.width).unwrap_or(0.0)).max(edges))
    }

    fn margins(&self, node: NodeId, basis: f32) -> Rect<f32> {
        let calcs = self.calcs.borrow();
        self.nodes[node as usize].style.layout.margin.map(|v| v.resolve_to_option(basis, |h, b| calcs.resolve(h, b)).unwrap_or(0.0))
    }

    /// Padding or border in pixels.
    pub fn side_widths(&self, sides: &Rect<LengthPercentage>, basis: f32) -> Rect<f32> {
        let calcs = self.calcs.borrow();
        sides.map(|v| LengthPercentageAuto::from(v).resolve_to_option(basis, |h, b| calcs.resolve(h, b)).unwrap_or(0.0))
    }

    /// Breaks into lines and computes line boxes. Vertical alignment inside a line follows CSS 2.
    /// `smallest` asks for the narrowest lines, where `overflow-wrap: break-word` does not count.
    /// The caller gives the lines back with `keep_lines`.
    fn lines(&mut self, node: NodeId, ifc: &Ifc, limit: f32, commit: bool, smallest: bool) -> Lines {
        let owner = self.nodes[node as usize].style.clone();
        let strut = self.text_extent(&owner);
        let room = ifc.room.and_then(AvailableSpace::into_option).unwrap_or(0.0);
        // A list, because a box in a line has lines of its own.
        let Lines { mut segs, boxes: mut lines } = self.spare_lines.pop().unwrap_or_default();
        let mut flags = if commit { wrap::COMMIT } else { 0 };
        flags |= match owner.text.breaks {
            WordBreak::Normal => 0,
            WordBreak::KeepAll => wrap::KEEP_ALL,
            WordBreak::BreakAll => wrap::BREAK_ALL,
            WordBreak::BreakWord => wrap::ANYWHERE,
        };
        flags |= match owner.text.overflow_wrap {
            OverflowWrap::Normal => 0,
            OverflowWrap::BreakWord if smallest => 0,
            _ => wrap::ANYWHERE,
        };
        if commit {
            flags |= match owner.text.wrap_style {
                WrapStyle::Auto => 0,
                WrapStyle::Balance => wrap::BALANCE,
                WrapStyle::Pretty => wrap::PRETTY,
            };
        }
        let width = if owner.text.nowrap && !ifc.rewraps { f32::INFINITY } else { limit };
        self.host.wrap(ifc.paragraph, width, flags, &mut segs);
        let mut index = 0;
        while index < segs.len() {
            let first = index;
            let (mut ascent, mut descent) = (strut.0, strut.1);
            if let Some(style) = self.marker_beside(node).filter(|_| first == 0) {
                let (above, below, ..) = self.text_extent(&style);
                (ascent, descent) = (ascent.max(above), descent.max(below));
            }
            let mut width = 0.0f32;
            // Boxes with `top` or `bottom` only make the line taller.
            let (mut tall, mut block) = (0.0f32, false);
            while index < segs.len() && segs[index].line == segs[first].line {
                let seg = segs[index];
                width = width.max(seg.x + seg.width);
                let (above, below) = match ifc.items[seg.run as usize] {
                    Item::Text(text) => {
                        let style = self.text_style(text).clone();
                        let (above, below, ..) = self.text_extent(&style);
                        let shift = self.inline_shift(text);
                        (above + shift, below - shift)
                    }
                    Item::Atom(atom) if self.is_block_in_line(atom) => {
                        block = true;
                        (ifc.atoms[seg.run as usize].height, 0.0)
                    }
                    Item::Atom(atom) => match self.atom_extent(atom, ifc.atoms[seg.run as usize], &owner, room) {
                        Some(extent) => extent,
                        None => {
                            tall = tall.max(ifc.atoms[seg.run as usize].height);
                            (0.0, 0.0)
                        }
                    },
                    _ => (0.0, 0.0),
                };
                ascent = ascent.max(above);
                descent = descent.max(below);
                index += 1;
            }
            if tall > ascent + descent {
                descent = tall - ascent;
            }
            if block {
                // The font of the line has no part in it.
                (ascent, descent) = (segs[first..index].iter().map(|s| ifc.atoms[s.run as usize].height).fold(0.0, f32::max), 0.0);
            }
            lines.push(LineBox { first, last: index, ascent, descent, width });
        }
        Lines { segs, boxes: lines }
    }

    /// Takes the memory of lines that nobody needs any more for the next ones.
    fn keep_lines(&mut self, mut lines: Lines) {
        /// More parts than a long paragraph has.
        const MOST: usize = 256;
        if lines.segs.capacity() <= MOST && lines.boxes.capacity() <= MOST {
            lines.segs.clear();
            lines.boxes.clear();
            self.spare_lines.push(lines);
        }
    }

    /// Baseline shift of a text or an inline element, by all the inline elements around it (`sub`, `super`).
    fn inline_shift(&self, node: NodeId) -> f32 {
        let (mut up, mut shift) = (node, 0.0);
        while up != NONE && self.nodes[up as usize].layout.is_none() {
            let slot = &self.nodes[up as usize];
            if let (true, VAlign::Shift(v)) = (slot.kind != Kind::Text, slot.style.vertical_align) {
                shift += v;
            }
            up = slot.parent;
        }
        shift
    }

    /// How far `position: relative` moves a text, an inline element or a box in a line, with all the inline elements around it.
    fn relative_shift(&self, node: NodeId, line: f32) -> [f32; 2] {
        let (mut up, mut shift) = (node, [0.0; 2]);
        while up != NONE && (up == node || self.nodes[up as usize].layout.is_none()) {
            let slot = &self.nodes[up as usize];
            let inset = &slot.style.layout.inset;
            if slot.kind != Kind::Text && slot.style.layout.position == Position::Relative {
                let calcs = self.calcs.borrow();
                let one = |v: LengthPercentageAuto, basis: f32| v.resolve_to_option(basis, |h, b| calcs.resolve(h, b));
                shift[0] += one(inset.left, line).or(one(inset.right, line).map(|v| -v)).unwrap_or(0.0);
                shift[1] += one(inset.top, 0.0).or(one(inset.bottom, 0.0).map(|v| -v)).unwrap_or(0.0);
            }
            up = slot.parent;
        }
        shift
    }

    /// Ascent and descent of an inline-level box around the baseline. `None` for `top` and `bottom`.
    fn atom_extent(&mut self, atom: NodeId, size: Size<f32>, owner: &Style, line: f32) -> Option<(f32, f32)> {
        let style = self.nodes[atom as usize].style.clone();
        Some(match style.vertical_align {
            VAlign::Top | VAlign::Bottom => return None,
            VAlign::Middle => {
                // Half the x-height of the parent font above the baseline.
                let middle = (owner.text.size * 0.53) / 2.0;
                (size.height / 2.0 + middle, size.height / 2.0 - middle)
            }
            align => {
                let baseline = self.atom_baseline(atom, size, line);
                let shift = if let VAlign::Shift(v) = align { v } else { 0.0 };
                (baseline + shift, size.height - baseline - shift)
            }
        })
    }

    fn atom_baseline(&mut self, atom: NodeId, size: Size<f32>, line: f32) -> f32 {
        if self.shows_value(atom) && !self.is_multiline(atom) {
            // The text of a control with one line stands on the line around it.
            let style = self.nodes[atom as usize].style.clone();
            let (above, below, ..) = self.value_extent(atom, &style);
            let (margin, edges) = (self.margins(atom, line), self.edges(&style, line));
            let (top, bottom) = (margin.top + edges.top, margin.bottom + edges.bottom);
            return top + ((size.height - top - bottom - above - below) / 2.0).round() + above;
        }
        let slot = &self.nodes[atom as usize];
        if slot.flags & flag::REPLACED != 0 || slot.style.clips && slot.style.layout.display == Display::FlowRoot {
            return size.height;
        }
        let last = slot.style.layout.display == Display::FlowRoot || self.shows_alt(atom);
        let margin = self.margins(atom, line);
        let key = [size.width, size.height, line].map(f32::to_bits);
        let known = self.state(TId::from(atom as usize)).baselines.iter().find(|(k, _)| *k == key);
        if let Some((_, baseline)) = known {
            return *baseline;
        }
        self.boxes_moved = true;
        let output = self.perform(atom, Size { width: size.width - margin.left - margin.right, height: size.height - margin.top - margin.bottom }, line);
        let baseline = if last { output.baselines.last.or(output.baselines.first) } else { output.baselines.first };
        let baseline = baseline.map_or(size.height, |b| b + margin.top);
        remember(&mut self.state_mut(TId::from(atom as usize)).baselines, key, baseline);
        baseline
    }

    /// The last line of a block container, where an `inline-block` stands on the line around it. Taffy knows only the first
    /// one. A block that clips or scrolls counts with its bottom edge, as in Chrome.
    fn find_last_baseline(&mut self, node: usize, output: &mut LayoutOutput) {
        let slot = &self.nodes[node];
        let Some(state) = slot.layout.as_ref() else { return };
        if state.ifc.is_none() && matches!(slot.style.layout.display, Display::Block | Display::FlowRoot) {
            output.baselines.last = state.boxes.iter().rev().find_map(|&child| {
                let slot = &self.nodes[child as usize];
                let (style, state) = (&slot.style.layout, slot.layout.as_ref()?);
                if style.position.is_out_of_flow() || slot.style.floats {
                    return None;
                }
                let scrolls = style.overflow.y.is_scroll_container() && matches!(style.display, Display::Block | Display::FlowRoot);
                let place = &state.layout;
                let own = if scrolls { Some(place.size.height + place.margin.bottom) } else { state.last_baseline };
                own.map(|v| v + place.location.y)
            });
        }
        let last = output.baselines.last.or(output.baselines.first);
        if let Some(state) = self.nodes[node].layout.as_mut() {
            state.last_baseline = last;
        }
    }

    fn perform(&mut self, child: NodeId, size: Size<f32>, line: f32) -> LayoutOutput {
        taffy::LayoutPartialTree::compute_child_layout(
            self,
            TId::from(child as usize),
            LayoutInput {
                run_mode: RunMode::PerformLayout,
                sizing_mode: SizingMode::InherentSize,
                axis: RequestedAxis::Both,
                known_dimensions: size.map(Some),
                known_dimensions_are_definite: Size { width: true, height: true },
                parent_size: Size { width: Some(line), height: None },
                available_space: size.map(AvailableSpace::Definite),
                vertical_margins_are_collapsible: taffy::geometry::Line::FALSE,
            },
        )
    }

    /// Taffy sizes a flex row by its items alone. A row without a width of its own must fit into the
    /// available space as long as its items can shrink.
    fn layout_flex(&mut self, node: TId, mut inputs: LayoutInput) -> LayoutOutput {
        use taffy::style::{FlexDirection, FlexWrap};
        let style = self.box_style(usize::from(node));
        let row = matches!(style.flex_direction, FlexDirection::Row | FlexDirection::RowReverse);
        if !row || inputs.known_dimensions.width.is_some() || !fits_content(style.size.width) {
            return compute_flexbox_layout(self, node, inputs);
        }
        let limit = |v: LengthPercentageAuto| {
            let calcs = self.calcs.borrow();
            // Without a basis a percentage has no value.
            let basis = inputs.parent_size.width.unwrap_or(f32::NAN);
            let v = v.resolve_to_option(basis, |h, b| calcs.resolve(h, b)).filter(|v| v.is_finite())?;
            let part = |v| LengthPercentageAuto::from(v).resolve_to_option(basis, |h, b| calcs.resolve(h, b)).filter(|v| v.is_finite()).unwrap_or(0.0);
            let edges = part(style.padding.left) + part(style.padding.right) + part(style.border.left) + part(style.border.right);
            Some(if style.box_sizing == taffy::style::BoxSizing::ContentBox { v + edges } else { v })
        };
        let (least, most) = (limit(style.min_size.width).unwrap_or(0.0), limit(style.max_size.width));
        if style.flex_wrap != FlexWrap::NoWrap {
            // Lines that a maximum width breaks fill that width.
            if let (AvailableSpace::MaxContent, Some(most)) = (inputs.available_space.width, most) {
                inputs.available_space.width = AvailableSpace::Definite(most);
            }
            return compute_flexbox_layout(self, node, inputs);
        }
        let AvailableSpace::Definite(space) = inputs.available_space.width else {
            return compute_flexbox_layout(self, node, inputs);
        };
        let probe = |width| LayoutInput {
            run_mode: RunMode::ComputeSize,
            axis: RequestedAxis::Horizontal,
            available_space: Size { width, ..inputs.available_space },
            ..inputs
        };
        let natural = compute_flexbox_layout(self, node, probe(AvailableSpace::MaxContent)).size.width;
        if natural <= space + 0.01 {
            return compute_flexbox_layout(self, node, inputs);
        }
        let smallest = compute_flexbox_layout(self, node, probe(AvailableSpace::MinContent)).size.width;
        let width = space.max(smallest).min(most.unwrap_or(f32::INFINITY)).max(least);
        inputs.known_dimensions.width = Some(width);
        inputs.known_dimensions_are_definite.width = true;
        compute_flexbox_layout(self, node, inputs)
    }

    /// Measures the lines. The parent can ask for another width after the box has its place, and then use the place it knows:
    /// what is placed must stay as it is.
    fn measure_ifc(&mut self, node: NodeId, ifc: &mut Ifc, known: Size<Option<f32>>, space: Size<AvailableSpace>) -> Size<f32> {
        if !ifc.items.iter().any(|item| matches!(item, Item::Atom(_))) {
            return self.measure_lines(node, ifc, known, space);
        }
        if ifc.stale {
            ifc.measured.clear();
        }
        let key = (space.width, known.width.is_none() && space.width == AvailableSpace::MinContent);
        if let Some((_, size)) = ifc.measured.iter().find(|(k, _)| *k == key) {
            return *size;
        }
        let size = self.measure_boxes(node, ifc, known, space);
        remember(&mut ifc.measured, key, size);
        size
    }

    fn measure_boxes(&mut self, node: NodeId, ifc: &mut Ifc, known: Size<Option<f32>>, space: Size<AvailableSpace>) -> Size<f32> {
        if !ifc.set || ifc.stale || ifc.room == Some(space.width) {
            return self.measure_lines(node, ifc, known, space);
        }
        let moved = std::mem::replace(&mut self.boxes_moved, false);
        let placed = (std::mem::take(&mut ifc.paragraph), std::mem::take(&mut ifc.dots), ifc.natural, ifc.room);
        let (atoms, sizes) = (ifc.atoms.clone(), std::mem::take(&mut ifc.sizes));
        let size = self.measure_lines(node, ifc, known, space);
        self.free_text(ifc);
        let tried = std::mem::replace(&mut ifc.atoms, atoms);
        (ifc.paragraph, ifc.dots, ifc.natural, ifc.room) = placed;
        (ifc.sizes, ifc.set) = (sizes, true);
        // To find the baseline of a box lays it out.
        if !std::mem::replace(&mut self.boxes_moved, moved) {
            return size;
        }
        let line = ifc.room.and_then(AvailableSpace::into_option).unwrap_or(0.0);
        for index in 0..ifc.items.len() {
            if let Item::Atom(atom) = ifc.items[index] {
                let (size, padding) = (ifc.atoms[index], &self.nodes[atom as usize].style.layout.padding);
                let relative = [padding.left, padding.right, padding.top, padding.bottom].iter().any(|v| v.into_raw().uses_percentage());
                if size != tried[index] || relative {
                    let margin = self.margins(atom, line);
                    self.perform(atom, Size { width: size.width - margin.left - margin.right, height: size.height - margin.top - margin.bottom }, line);
                }
            }
        }
        // Everything is back, so the box around this one has nothing to repair.
        self.boxes_moved = moved;
        size
    }

    fn measure_lines(&mut self, node: NodeId, ifc: &mut Ifc, known: Size<Option<f32>>, space: Size<AvailableSpace>) -> Size<f32> {
        self.prepare(node, ifc, space.width);
        // A known width counts padding and border. The space is without them, and it holds the known width too.
        let limit = match space.width {
            AvailableSpace::Definite(w) => w.max(0.0),
            AvailableSpace::MinContent => 0.0,
            AvailableSpace::MaxContent => f32::INFINITY,
        };
        let limit = if with_slack(limit) >= ifc.natural { f32::INFINITY } else { limit };
        let smallest = known.width.is_none() && space.width == AvailableSpace::MinContent;
        // The sign bit keeps the smallest width apart from a real width of 0.
        let key = if smallest && limit == 0.0 { (-0.0f32).to_bits() } else { limit.to_bits() };
        if let Some((_, size)) = ifc.sizes.iter().find(|(known, _)| *known == key) {
            return *size;
        }
        let clamp = self.nodes[node as usize].style.line_clamp as usize;
        // The same width as in `place`: the box is as tall as its lines, and the text is broken into lines only once.
        let all = self.lines(node, ifc, if limit > 0.0 { with_slack(limit) } else { limit }, false, smallest);
        let lines = &all.boxes;
        let longest = lines.iter().map(|l| l.width).fold(0.0, f32::max);
        let shown = if clamp > 0 { lines.len().min(clamp) } else { lines.len() };
        let height = lines[..shown].iter().map(|l| l.ascent + l.descent).sum();
        // Text that wraps fills the space it was given.
        let width = if lines.len() > 1 && limit > longest && limit.is_finite() { limit } else { longest };
        let size = Size { width, height };
        ifc.sizes.push((key, size));
        self.keep_lines(all);
        size
    }

    fn layout_ifc(&mut self, node: NodeId, inputs: LayoutInput) -> LayoutOutput {
        let Some(mut ifc) = self.nodes[node as usize].layout.as_mut().and_then(|l| l.ifc.take()) else { return LayoutOutput::HIDDEN };
        let style = self.nodes[node as usize].style.clone();
        let calcs = self.calcs.clone();
        let resolve = |handle: CalcHandle, basis: f32| calcs.borrow().resolve(handle, basis);
        let limits = self.own_limits(node as usize);
        let limited = limits.as_deref().unwrap_or(&style.layout);
        self.set_tall(node, limited, &mut ifc, &inputs);
        let mut output = compute_leaf_layout(inputs, limited, resolve, |known, space| {
            // The space can be smaller than the padding and the border.
            self.measure_ifc(node, &mut ifc, known, space.map(|v| v.map_definite_value(|v| v.max(0.0))))
        });
        if inputs.run_mode == RunMode::PerformLayout {
            self.place(node, &style, limited, &mut ifc, inputs.parent_size.width, &mut output);
        }
        if let Some(state) = self.nodes[node as usize].layout.as_mut() {
            state.ifc = Some(ifc);
        }
        output
    }

    /// Finds the height for boxes such as an icon with `height: 100%` in a bar.
    fn set_tall(&mut self, node: NodeId, limited: &TStyle<Ident>, ifc: &mut Ifc, inputs: &LayoutInput) {
        let percent = |engine: &Engine, item: &Item| match *item {
            Item::Atom(atom) => {
                let style = &engine.nodes[atom as usize].style.layout;
                let sides = [style.size.height.into_raw(), style.min_size.height.into_raw(), style.max_size.height.into_raw()];
                sides.iter().any(|v| v.uses_percentage()).then_some(atom)
            }
            _ => None,
        };
        let atoms: Vec<NodeId> = ifc.items.iter().filter_map(|item| percent(self, item)).collect();
        if atoms.is_empty() {
            return;
        }
        let parent = inputs.parent_size;
        let known = inputs.known_dimensions.height.filter(|_| inputs.known_dimensions_are_definite.height);
        let tall = if self.nodes[node as usize].kind == Kind::Anonymous {
            // It is no containing block: the box around it is.
            parent.height
        } else {
            let edges = |sides: &Rect<LengthPercentage>| {
                let widths = self.side_widths(sides, parent.width.unwrap_or(0.0));
                widths.top + widths.bottom
            };
            let edges = edges(&limited.padding) + edges(&limited.border);
            let calcs = self.calcs.borrow();
            let own = limited.size.height.maybe_resolve(parent.height, |h: CalcHandle, b: f32| calcs.resolve(h, b));
            let own = own.map(|v| if limited.box_sizing == taffy::BoxSizing::BorderBox { v } else { v + edges });
            known.or(own).map(|v| (v - edges).max(0.0))
        };
        // A box is also measured without a height before it has one, and that says nothing.
        if tall == ifc.tall || tall.is_none() && inputs.run_mode != RunMode::PerformLayout {
            return;
        }
        ifc.tall = tall;
        ifc.stale = true;
        for atom in atoms {
            self.state_mut(TId::from(atom as usize)).forget();
        }
    }

    fn place(&mut self, node: NodeId, style: &Style, limited: &TStyle<Ident>, ifc: &mut Ifc, parent_width: Option<f32>, output: &mut LayoutOutput) {
        let basis = parent_width.unwrap_or(0.0);
        let (left, mut top, right, bottom) = {
            let calcs = self.calcs.borrow();
            let side = |v: LengthPercentage| {
                LengthPercentageAuto::from(v).resolve_to_option(basis, |h, b| calcs.resolve(h, b)).unwrap_or(0.0)
            };
            let (p, b) = (&limited.padding, &limited.border);
            (side(p.left) + side(b.left), side(p.top) + side(b.top), side(p.right) + side(b.right), side(p.bottom) + side(b.bottom))
        };
        let content = (output.size.width - left - right).max(0.0);
        self.prepare(node, ifc, AvailableSpace::Definite(content));
        // Every width that holds the whole text gives the same result.
        let limit = if with_slack(content) >= ifc.natural { f32::INFINITY } else { with_slack(content) };
        ifc.set = true;
        let all = self.lines(node, ifc, limit, true, false);
        let (segs, lines) = (&all.segs, &all.boxes);
        ifc.placed.clear();
        ifc.slices.clear();
        let clamp = style.line_clamp as usize;
        // A button centres its content, also when it is taller than that.
        if self.element(node).is_some_and(|e| e.tag == self.names.button) {
            let height: f32 = lines.iter().map(|l| l.ascent + l.descent).sum();
            top += ((output.size.height - top - bottom - height) / 2.0).max(0.0);
        }
        let ellipsis = self.has_ellipsis(node);
        let mut dots = None;
        let mut y = top;
        let (mut first_baseline, mut last_baseline) = (None, None);
        for (number, line) in lines.iter().enumerate() {
            if clamp > 0 && number >= clamp {
                break;
            }
            let baseline = y + line.ascent;
            first_baseline = first_baseline.or(Some(baseline));
            last_baseline = Some(baseline);
            // Too long, or the last line that `line-clamp` shows.
            let cut = ellipsis && line.width > content + 0.5 || clamp > 0 && number + 1 == clamp && lines.len() > clamp;
            if cut && dots.is_none() {
                dots = Some(self.dots(ifc, style));
            }
            let dots = dots.filter(|_| cut);
            let room = dots.map_or(f32::INFINITY, |d| (content - d.width).max(0.0) + 0.02);
            // Where the ellipsis stands, as soon as something does not fit.
            let (mut end, mut full, placed) = (0.0f32, false, ifc.placed.len());
            let free = content - (line.width + dots.map_or(0.0, |d| d.width));
            let shift = style.text.align.shift(free);
            let slices = ifc.slices.len();
            let (extent, mut line_end) = ([y, y + line.ascent + line.descent], [0; 2]);
            for seg in &segs[line.first..line.last] {
                let mut x = left + shift + seg.x;
                let mut width = seg.width;
                if full || seg.x + seg.width > room {
                    if let Item::Text(_) = ifc.items[seg.run as usize] {
                        width = if full { 0.0 } else { self.host.cut(seg.handle, (room - seg.x).max(0.0), ifc.placed.len() == placed) };
                    } else if end > 0.0 {
                        // A box that does not fit does not show: it goes where it is cut off.
                        width = 0.0;
                        x = left + content.max(seg.x + shift);
                    }
                    full = true;
                }
                end = end.max(if width > 0.0 { seg.x + width } else { 0.0 });
                // An ellipsis shortens only the text.
                let start = left + shift + seg.x;
                self.slice(ifc, slices, placed as u32, seg.run, [start, start + seg.width], baseline);
                match ifc.items[seg.run as usize] {
                    Item::Atom(atom) => {
                        let size = ifc.atoms[seg.run as usize];
                        let above = match self.nodes[atom as usize].style.vertical_align {
                            _ if self.is_block_in_line(atom) => size.height,
                            VAlign::Top => line.ascent,
                            VAlign::Bottom => size.height - line.descent,
                            _ => self.atom_extent(atom, size, style, content).map_or(0.0, |e| e.0),
                        };
                        let [dx, dy] = self.relative_shift(atom, content);
                        if self.is_block_in_line(atom) {
                            x = left + self.block_start(atom, style.layout.direction, (content - size.width).max(0.0));
                        }
                        let mut inner = self.place_atom(atom, size, x + dx, baseline - above + dy, seg.run, content);
                        output.oof_candidates.append(&mut inner);
                    }
                    Item::Text(_) if width <= 0.0 && seg.width > 0.0 => line_end = [seg.run, seg.end],
                    Item::Text(text) => {
                        line_end = [seg.run, seg.end];
                        let text_style = self.text_style(text).clone();
                        let (_, _, ascent, descent) = self.text_extent(&text_style);
                        let [dx, dy] = self.relative_shift(text, content);
                        let baseline = baseline - self.inline_shift(text) + dy;
                        let (letters, line) = ([seg.start, seg.end], extent.map(|v| v + dy));
                        ifc.placed.push(Placed { item: seg.run, seg: seg.handle, letters, line, x: x + dx, width, baseline, ascent, descent });
                    }
                    Item::Bullet(_) => ifc.placed.push(Placed { item: seg.run, seg: 0, letters: [0; 2], line: extent, x, width, baseline, ascent: 0.0, descent: 0.0 }),
                    _ => {}
                }
            }
            // Those further out come first, because they are behind the others.
            ifc.slices[slices..].sort_unstable_by_key(|s| s.inline);
            for slice in &mut ifc.slices[slices..] {
                let [dx, dy] = self.relative_shift(ifc.inlines[slice.inline as usize].node, content);
                (slice.x, slice.baseline) = (slice.x + dx, slice.baseline + dy);
            }
            if let Some(dots) = dots {
                let (_, _, ascent, descent) = self.text_extent(style);
                ifc.placed.push(Placed { item: DOTS, seg: dots.handle, letters: line_end, line: extent, x: left + shift + end, width: dots.width, baseline, ascent, descent });
            }
            y += line.ascent + line.descent;
        }
        for inline in 0..ifc.inlines.len() as u32 {
            if let Some(slice) = ifc.slices.iter_mut().find(|s| s.inline == inline) {
                slice.ends[0] = true;
            }
            // With `line-clamp` the end can be in a line that does not show.
            let after = |line: &LineBox| segs[line.first..].iter().any(|s| self.is_within(ifc, s.run, inline));
            if clamp > 0 && lines.get(clamp).is_some_and(after) {
                continue;
            }
            if let Some(slice) = ifc.slices.iter_mut().rfind(|s| s.inline == inline) {
                slice.ends[1] = true;
            }
        }
        let spots = self.spots(node, ifc, &all, [left, top], content);
        self.keep_lines(all);
        // A leaf reports no positioning area, but an inline context can hold out-of-flow boxes.
        let border = {
            let b = &style.layout.border;
            let side = |v: LengthPercentage| LengthPercentageAuto::from(v).resolve_to_option(0.0, |_, _| 0.0);
            Rect { left: b.left, right: b.right, top: b.top, bottom: b.bottom }.map(|v| side(v).unwrap_or(0.0))
        };
        output.oof_positioning_area = Some(OofPositioningArea {
            size: Size {
                width: output.size.width - border.left - border.right,
                height: output.size.height - border.top - border.bottom,
            },
            offset: Point { x: border.left, y: border.top },
        });
        output.baselines.first = first_baseline;
        ifc.baseline = first_baseline;
        output.baselines.last = last_baseline;
        for (order, (&(outside, _), static_position)) in ifc.outside.iter().zip(spots).enumerate() {
            let position = self.nodes[outside as usize].style.layout.position;
            output.oof_candidates.push(OofCandidate { node: TId::from(outside as usize), order: order as u32, position, static_position });
        }
        if let Some(state) = self.nodes[node as usize].layout.as_mut() {
            state.version += 1;
        }
    }

    /// Where the boxes out of the flow stand without `top` and `left`, as in Chrome: one that was inline-level comes after
    /// the content before it, and another one below the line of that content.
    fn spots(&self, node: NodeId, ifc: &Ifc, Lines { segs, boxes: lines }: &Lines, [left, top]: [f32; 2], content: f32) -> Vec<Point<AxisStaticPosition>> {
        if ifc.outside.is_empty() {
            return Vec::new();
        }
        let slot = &self.nodes[node as usize];
        let align = slot.style.text.align;
        // An anonymous box has no direction of its own.
        let block = if slot.kind == Kind::Anonymous { slot.box_parent } else { node };
        let rtl = self.nodes[block as usize].style.layout.direction == Direction::Rtl;
        let start_of = |line: usize| left + align.shift(content - lines.get(line).map_or(0.0, |l| l.width));
        let top_of = |line: usize| top + lines[..line].iter().map(|l| l.ascent + l.descent).sum::<f32>();
        let spot = |&(outside, before): &(NodeId, u32)| {
            let inline = self.nodes[outside as usize].style.was_inline;
            // The line that it would begin.
            let mut begins = 0;
            if let Some(last) = segs.partition_point(|s| s.run < before).checked_sub(1) {
                let (seg, line) = (&segs[last], lines.partition_point(|l| l.last <= last));
                let ended = || {
                    let from = if seg.run == 0 { 0 } else { ifc.ends[seg.run as usize - 1] };
                    ifc.text[from..ifc.ends[before as usize - 1]].chars().skip(seg.start as usize).any(|c| c == '\n')
                };
                if inline && !ended() {
                    return (start_of(line) + seg.x + seg.width, top_of(line), AxisStaticEdge::Start);
                }
                begins = line + 1;
            }
            let (x, edge) = match inline && align.moves() {
                true => (start_of(begins), AxisStaticEdge::Start),
                false if rtl => (left + content, AxisStaticEdge::End),
                false => (left, AxisStaticEdge::Start),
            };
            (x, top_of(begins), edge)
        };
        let point = |(x, y, edge)| Point { x: AxisStaticPosition::from_edge(x, edge), y: AxisStaticPosition::from_edge(y, AxisStaticEdge::Start) };
        ifc.outside.iter().map(spot).map(point).collect()
    }

    /// Whether an item is in an inline element, also in one further out.
    fn is_within(&self, ifc: &Ifc, run: u32, inline: u32) -> bool {
        let mut up = ifc.within.get(run as usize).copied().unwrap_or(NONE);
        while up != NONE && up > inline {
            up = ifc.inlines[up as usize].around;
        }
        up == inline
    }

    /// Makes the boxes of the inline elements around a part of a line wider. `from` is the first slice of the line, and
    /// `before` its first text.
    fn slice(&mut self, ifc: &mut Ifc, from: usize, before: u32, run: u32, [x0, x1]: [f32; 2], baseline: f32) {
        let innermost = ifc.within.get(run as usize).copied().unwrap_or(NONE);
        let mut up = innermost;
        while up != NONE {
            let Inline { node, around, margin, .. } = ifc.inlines[up as usize];
            let (mut x0, mut x1) = (x0, x1);
            if up == innermost {
                match ifc.items[run as usize] {
                    Item::Opening => x0 += margin[0],
                    Item::Closing => x1 -= margin[1],
                    _ => {}
                }
            }
            match ifc.slices[from..].iter_mut().find(|s| s.inline == up) {
                Some(slice) => {
                    let right = (slice.x + slice.width).max(x1);
                    slice.x = slice.x.min(x0);
                    slice.width = right - slice.x;
                }
                None => {
                    let style = self.nodes[node as usize].style.clone();
                    let (_, _, ascent, descent) = self.text_extent(&style);
                    let (padding, border) = (self.side_widths(&style.layout.padding, 0.0), self.side_widths(&style.layout.border, 0.0));
                    let (above, below) = (ascent + padding.top + border.top, descent + padding.bottom + border.bottom);
                    let baseline = baseline - self.inline_shift(node);
                    ifc.slices.push(Slice { inline: up, x: x0, width: (x1 - x0).max(0.0), baseline, above, below, ends: [false; 2], before });
                }
            }
            up = around;
        }
    }

    fn place_atom(&mut self, atom: NodeId, size: Size<f32>, x: f32, y: f32, order: u32, line: f32) -> OofCandidates {
        let margin = self.margins(atom, line);
        let inner = Size { width: size.width - margin.left - margin.right, height: size.height - margin.top - margin.bottom };
        let mut output = self.perform(atom, inner, line);
        let mut layout = Layout::with_order(order);
        layout.location = Point { x: x + margin.left, y: y + margin.top };
        layout.size = output.size;
        layout.scrollable_overflow_rect = output.scrollable_overflow_rect;
        layout.margin = margin;
        let style = &self.nodes[atom as usize].style.layout;
        (layout.padding, layout.border) = (self.side_widths(&style.padding, line), self.side_widths(&style.border, line));
        if let Some(state) = self.nodes[atom as usize].layout.as_mut() {
            state.layout = layout;
        }
        // Out-of-flow boxes inside whose containing block is further up.
        output.oof_candidates.translate(layout.location);
        output.oof_candidates
    }

    // ------------------------------------------------------- replaced boxes

    fn natural_size(&mut self, node: NodeId) -> Size<f32> {
        if let Some(size) = self.nodes[node as usize].natural {
            return size;
        }
        let style = self.nodes[node as usize].style.clone();
        let tag = self.nodes[node as usize].element.as_ref().map_or(0, |e| e.tag);
        let count = |name: &str, default: f32| {
            self.attribute(node, name).and_then(|v| v.trim().parse::<f32>().ok()).filter(|v| *v >= 1.0).unwrap_or(default)
        };
        let (rows, columns) = (count("rows", 2.0), count("cols", 20.0));
        let letters = count("size", 20.0);
        match &**self.atoms.name(tag) {
            "progress" => Size { width: style.text.size * 10.0, height: style.text.size },
            "input" if self.parts_of(node) == Some(Parts::File) => {
                let (above, below, ..) = self.text_extent(&style);
                Size { width: (style.text.size * 19.0).round(), height: above + below + 6.0 }
            }
            "input" => {
                let (above, below, ..) = self.text_extent(&style);
                Size { width: (style.text.size * 0.5 * letters).round(), height: above + below }
            }
            "textarea" => {
                let (above, below, ..) = self.text_extent(&style);
                Size { width: (style.text.size * 0.6 * columns).round(), height: (above + below) * rows }
            }
            "select" => {
                let (above, below, ..) = self.value_extent(node, &style);
                let [top, right, bottom, left] = self.arrow_room(node, &style);
                Size { width: self.widest_option(node, &style) + left + right, height: above + below + top + bottom }
            }
            "img" => Size::ZERO,
            "svg" => {
                // The attributes are also the natural size, for a drawing whose style says `auto` or inherits it.
                let [width, height, _] = self.size_hints(node);
                let ratio = self.view_box(node).map(|[_, _, w, h]| w / h).filter(|r| r.is_finite() && *r > 0.0);
                let width = width.unwrap_or_else(|| height.zip(ratio).map_or(300.0, |(h, r)| h * r));
                Size { width, height: height.unwrap_or_else(|| ratio.map_or(150.0, |r| width / r)) }
            }
            _ => Size { width: 300.0, height: 150.0 },
        }
    }

    pub fn set_natural_size(&mut self, id: u32, width: f32, height: f32) {
        let node = self.node_of(id);
        if node == NONE {
            return;
        }
        // A caller can send anything. `max` also turns "not a number" into 0.
        let side = |v: f32| v.max(0.0).min(1.0e7);
        let size = Some(Size { width: side(width), height: side(height) });
        if self.nodes[node as usize].natural == size {
            return;
        }
        self.nodes[node as usize].natural = size;
        self.redraw(node);
        if !self.has_own_size(node) {
            // The ratio of the sides is a part of the style.
            self.mark(node, flag::STYLE);
            self.dirty_layout(node);
        }
    }

    /// Whether the style gives both sides in pixels, so that the natural size cannot change the layout.
    fn has_own_size(&self, node: NodeId) -> bool {
        let slot = &self.nodes[node as usize];
        let style = &slot.style.layout;
        let fixed = |d: Dimension| d.into_raw().tag() == CompactLength::LENGTH_TAG;
        if slot.layout.is_none() || self.shows_alt(node) || !fixed(style.size.width) || !fixed(style.size.height) {
            return false;
        }
        match self.nodes.get(slot.box_parent as usize).map(|p| p.style.layout.display) {
            // The smallest size of a flex item is that of its content, when that is smaller than its own.
            Some(Display::Flex) => style.flex_shrink == 0.0 && style.flex_basis.is_auto(),
            Some(Display::Grid) | None => false,
            _ => true,
        }
    }

    /// Shows a text in place of a picture that failed, or takes it away. The element is then no replaced element, but a box
    /// with this text.
    pub fn set_fallback_text(&mut self, id: u32, text: Option<&str>) {
        let node = self.node_of(id);
        if node == NONE || self.element(node).is_none_or(|e| e.tag != self.names.img) {
            return;
        }
        let text: Option<Rc<str>> = text.filter(|t| !t.is_empty()).map(Into::into);
        let slot = &mut self.nodes[node as usize];
        if slot.text == text {
            return;
        }
        slot.flags = if text.is_some() { slot.flags & !flag::REPLACED } else { slot.flags | flag::REPLACED };
        slot.text = text;
        self.mark(node, flag::STYLE);
        self.dirty_boxes(node);
        self.redraw(node);
    }

    /// Text in a box. A failed picture keeps the ratio of its attributes, but it is never lower than its text.
    fn layout_alt(&mut self, node: NodeId, inputs: LayoutInput) -> LayoutOutput {
        let output = self.layout_ifc(node, inputs);
        let style = self.nodes[node as usize].style.clone();
        let free = inputs.known_dimensions.height.is_none() && style.layout.size.height.is_auto() && style.layout.aspect_ratio.is_none();
        let inline = style.outer == crate::style::Outer::Inline && style.layout.display == Display::Block;
        if !free || inline || !self.shows_alt(node) {
            return output;
        }
        let Some(ratio) = self.size_hints(node)[2] else { return output };
        let calcs = self.calcs.clone();
        let resolve = |h, b| calcs.borrow().resolve(h, b);
        let edges = |r: &Rect<LengthPercentage>| {
            let room = inputs.parent_size.width.unwrap_or(0.0);
            let side = |v: LengthPercentage| v.maybe_resolve(room, resolve).unwrap_or(0.0);
            [side(r.left) + side(r.right), side(r.top) + side(r.bottom)]
        };
        let (padding, border) = (edges(&style.layout.padding), edges(&style.layout.border));
        let mut height = (output.size.width - padding[0] - border[0]).max(0.0) / ratio + padding[1] + border[1];
        if let Some(most) = style.layout.max_size.height.maybe_resolve(inputs.parent_size.height, resolve) {
            height = height.min(most);
        }
        if height <= output.size.height {
            return output;
        }
        let mut inputs = inputs;
        inputs.known_dimensions.height = Some(height);
        self.layout_ifc(node, inputs)
    }

    pub fn shows_alt(&self, node: NodeId) -> bool {
        let slot = &self.nodes[node as usize];
        slot.kind == Kind::Element && slot.text.is_some()
    }

    /// Shows a picture of the host in the content box, or takes it away. `size` is the natural size if nobody set one.
    pub fn set_picture(&mut self, id: u32, size: Option<[f32; 2]>) -> bool {
        if !self.set_hosted(id, hosted::PICTURE, size.is_some()) {
            return false;
        }
        let node = self.node_of(id);
        if let Some([width, height]) = size.filter(|_| self.nodes[node as usize].natural.is_none()) {
            self.set_natural_size(id, width, height);
        }
        true
    }

    /// Returns whether the node exists. The host keeps nothing for a node that is gone, because nobody would free it.
    pub fn set_hosted(&mut self, id: u32, bit: u8, on: bool) -> bool {
        let node = self.node_of(id);
        if node == NONE {
            return false;
        }
        let bits = &mut self.nodes[node as usize].hosted;
        *bits = if on { *bits | bit } else { *bits & !bit };
        self.redraw(node);
        true
    }

    /// Where a control of the host goes: the item it belongs to, its place in the item, and the matrix of the item in the viewport.
    pub fn slot(&self, id: u32) -> Option<(u32, [f32; 4], [f32; 6])> {
        let slot = self.nodes.get(self.node_of(id) as usize)?;
        let state = slot.layout.as_deref().filter(|s| s.item != 0 && slot.style.text.visible)?;
        let node = self.node_of(id);
        let size = [state.layout.size.width, state.layout.size.height];
        Some((state.item, self.content_rect(node, self.snapped_size(self.place_of(node), size)), self.to_viewport(node)))
    }

    // ------------------------------------------------------- whole document

    /// Runs restyle, box building and layout when something changed.
    pub fn update(&mut self) {
        if self.root == NONE {
            return;
        }
        /// Containers in containers: each round fixes one more level.
        const ROUNDS: usize = 6;
        for _ in 0..ROUNDS {
            self.restyle();
            if !self.layout_dirty {
                break;
            }
            self.lay_out();
            if !self.follow_containers() {
                break;
            }
            self.settling = true;
        }
        self.settling = false;
        self.layout_controls();
    }

    fn lay_out(&mut self) {
        self.count();
        self.layout_dirty = false;
        self.paint_dirty = true;
        self.sights.stir();
        self.stack = stack_address();
        self.ensure_box(self.root, NONE);
        self.build_boxes(self.root);
        let space = Size { width: AvailableSpace::Definite(self.env.width), height: AvailableSpace::Definite(self.env.height) };
        self.resolve_limit(self.root as usize);
        compute_root_layout(self, TId::from(self.root as usize), space);
        self.clamp_scrolls();
        self.refresh_selection();
    }

    /// The boxes that Taffy lays out.
    fn items(&self, node: TId) -> &[NodeId] {
        let state = self.state(node);
        &state.boxes[..state.boxes.len() - usize::from(state.legend != NONE)]
    }

    fn state(&self, node: TId) -> &BoxState {
        match &self.nodes[usize::from(node)].layout {
            Some(state) => state,
            None => unreachable!("Taffy visits only nodes with a box"),
        }
    }

    fn state_mut(&mut self, node: TId) -> &mut BoxState {
        match &mut self.nodes[usize::from(node)].layout {
            Some(state) => state,
            None => unreachable!("Taffy visits only nodes with a box"),
        }
    }
}

/// Whether a box with this width is as wide as its content, but not wider than the space when the content can wrap.
fn fits_content(width: Dimension) -> bool {
    width.is_auto() || width.into_raw().tag() == CompactLength::FIT_CONTENT_KEYWORD_TAG
}

/// The padding and the border together, on both axes. Percentages count from the width of the parent, `basis`.
fn edges(style: &TStyle<Ident>, basis: Option<f32>, calc: impl Fn(CalcHandle, f32) -> f32) -> Size<f32> {
    (style.padding.resolve_or_zero(basis, &calc) + style.border.resolve_or_zero(basis, &calc)).sum_axes()
}

/// Minimum and maximum sizes change both sides of a picture, so that it keeps its ratio.
fn limit_picture(natural: Size<f32>, style: &TStyle<Ident>, parent: Size<Option<f32>>, calc: impl Fn(CalcHandle, f32) -> f32) -> Size<f32> {
    let edges = edges(style, parent.width, &calc);
    let edges = if style.box_sizing == BoxSizing::BorderBox { edges } else { Size::ZERO };
    let (min, max) = (style.min_size.maybe_resolve(parent, &calc), style.max_size.maybe_resolve(parent, &calc));
    // Never down to 0: a minimum could not bring the ratio back.
    let shrink = |size: f32, max: Option<f32>, edge: f32| max.map_or(1.0, |m| if size > m - edge { (m - edge).max(1.0e-3) / size } else { 1.0 });
    let grow = |size: f32, min: Option<f32>, edge: f32| min.map_or(1.0, |m| if size < m - edge { (m - edge) / size } else { 1.0 });
    if natural.width <= 0.0 || natural.height <= 0.0 {
        return natural;
    }
    let k = shrink(natural.width, max.width, edges.width).min(shrink(natural.height, max.height, edges.height));
    let size = natural.map(|v| v * k);
    let k = grow(size.width, min.width, edges.width).max(grow(size.height, min.height, edges.height));
    size.map(|v| v * k)
}

/// Where the stack is now. Two of these tell how much a call has used.
#[inline(never)]
fn stack_address() -> usize {
    let here = 0u8;
    std::ptr::from_ref(std::hint::black_box(&here)) as usize
}

/// Appends a text as it shows, with one space for each group of them.
fn collapse(raw: &str, style: &Style, space: &mut bool, out: &mut String) {
    let start = out.len();
    out.reserve(raw.len());
    if style.text.preserve {
        out.push_str(raw);
        *space = false;
    } else {
        for (_, ch) in left_over(raw, space) {
            out.push(ch);
        }
    }
    if style.text.case != Case::None {
        let text = out.split_off(start);
        out.push_str(&style.text.case.apply(text, false));
    }
}

/// The letters of a text that white space leaves, and their places in it. `space` says that there is white space before.
fn left_over<'a>(raw: &'a str, space: &'a mut bool) -> impl Iterator<Item = (usize, char)> + 'a {
    raw.char_indices().filter_map(|(at, ch)| {
        let blank = matches!(ch, ' ' | '\n' | '\t' | '\r');
        let stays = !blank || !*space;
        *space = blank;
        stays.then_some((at, if blank { ' ' } else { ch }))
    })
}

// ------------------------------------------------------------ Taffy traits

pub struct Children<'a>(std::slice::Iter<'a, NodeId>);

impl Iterator for Children<'_> {
    type Item = TId;
    fn next(&mut self) -> Option<TId> {
        self.0.next().map(|n| TId::from(*n as usize))
    }
}

/// A layout style that also knows about transforms.
pub struct Container<'a>(&'a Style, &'a TStyle<Ident>);

macro_rules! same {
    ($($name:ident -> $type:ty),* $(,)?) => {
        $(fn $name(&self) -> $type { taffy::CoreStyle::$name(&self.1) })*
    };
}

impl taffy::CoreStyle for Container<'_> {
    type CustomIdent = Ident;
    same! {
        box_generation_mode -> taffy::style::BoxGenerationMode,
        is_block -> bool,
        is_compressible_replaced -> bool,
        is_replaced -> bool,
        box_sizing -> taffy::style::BoxSizing,
        direction -> taffy::style::Direction,
        overflow -> Point<taffy::style::Overflow>,
        scrollbar_width -> f32,
        position -> Position,
        inset -> Rect<LengthPercentageAuto>,
        size -> Size<Dimension>,
        min_size -> Size<LengthPercentageAuto>,
        max_size -> Size<LengthPercentageAuto>,
        aspect_ratio -> Option<f32>,
        margin -> Rect<LengthPercentageAuto>,
        padding -> Rect<LengthPercentage>,
        border -> Rect<LengthPercentage>,
        contain -> taffy::style::Contain,
    }
    fn is_containing_block(&self) -> taffy::style::ContainingBlockClaims {
        let transformed = self.0.holds_fixed();
        taffy::style::ContainingBlockClaims {
            absolute: transformed || self.0.layout.position != Position::Static,
            fixed: transformed,
        }
    }
}

impl taffy::TraversePartialTree for Engine {
    type ChildIter<'a> = Children<'a>;
    fn child_ids(&self, node: TId) -> Children<'_> {
        Children(self.items(node).iter())
    }
    fn child_count(&self, node: TId) -> usize {
        self.items(node).len()
    }
    fn get_child_id(&self, node: TId, index: usize) -> TId {
        TId::from(self.state(node).boxes[index] as usize)
    }
}

impl taffy::TraverseTree for Engine {}

impl taffy::LayoutPartialTree for Engine {
    type CoreContainerStyle<'a> = Container<'a>;
    type CustomIdent = Ident;

    fn get_core_container_style(&self, node: TId) -> Container<'_> {
        Container(&self.nodes[usize::from(node)].style, self.box_style(usize::from(node)))
    }

    fn resolve_calc_value(&self, handle: CalcHandle, basis: f32) -> f32 {
        self.calcs.borrow().resolve(handle, basis)
    }

    fn set_unrounded_layout(&mut self, node: TId, layout: &Layout) {
        self.state_mut(node).layout = *layout;
    }

    fn compute_child_layout(&mut self, node: TId, inputs: LayoutInput) -> LayoutOutput {
        self.layout_box(node, inputs, None)
    }
}

impl Engine {
    /// `flow` is the block formatting context of the parent, for a block box that takes part in it. Margins collapse
    /// through an empty box only there.
    fn layout_box(&mut self, node: TId, mut inputs: LayoutInput, flow: Option<&mut BlockContext<'_>>) -> LayoutOutput {
        if self.stack.abs_diff(stack_address()) > LAYOUT_STACK {
            return LayoutOutput::HIDDEN;
        }
        // Taffy tells the size of a box with a fixed height at once, without its margins. Those of an empty box collapse.
        if flow.is_some() && inputs.run_mode == RunMode::ComputeSize && self.box_style(usize::from(node)).size.height == Dimension::length(0.0) {
            inputs.run_mode = RunMode::PerformLayout;
        }
        // CSS has one content height, not a smallest and a largest one. For the smallest one Taffy gives no height
        // to the rows of clipped grid items.
        if inputs.available_space.height == AvailableSpace::MinContent {
            inputs.available_space.height = AvailableSpace::MaxContent;
        }
        if inputs.run_mode == RunMode::PerformHiddenLayout {
            return compute_hidden_layout(self, node);
        }
        // `calc(100% - 2rem)` can be below 0, and a size cannot.
        inputs.known_dimensions = inputs.known_dimensions.map(|v| v.map(|v| v.max(0.0)));
        self.contain_width(usize::from(node), &mut inputs);
        compute_cached_layout(self, node, inputs, |tree, node, mut inputs| {
            tree.resolve_limits(node);
            tree.hold_edges(usize::from(node), &mut inputs);
            let slot = &tree.nodes[usize::from(node)];
            let mut output = if slot.flags & flag::REPLACED != 0 {
                let mut natural = tree.natural_size(usize::from(node) as NodeId);
                let style = tree.nodes[usize::from(node)].style.clone();
                let limits = tree.own_limits(usize::from(node));
                let limited = limits.as_deref().unwrap_or(&style.layout);
                let calcs = tree.calcs.clone();
                if style.layout.aspect_ratio.is_some() && inputs.sizing_mode == SizingMode::InherentSize {
                    natural = limit_picture(natural, limited, inputs.parent_size, |h, b| calcs.borrow().resolve(h, b));
                }
                compute_leaf_layout(inputs, limited, |h, b| calcs.borrow().resolve(h, b), |known, space| {
                    let ratio = style.layout.aspect_ratio;
                    // The known sides count padding and border, and the space does not.
                    let inner = |known: Option<f32>, space: AvailableSpace| known.map(|v| space.into_option().unwrap_or(v).max(0.0));
                    match (inner(known.width, space.width), inner(known.height, space.height)) {
                        (Some(width), Some(height)) => Size { width, height },
                        (Some(width), None) => Size { width, height: ratio.map_or(natural.height, |r| width / r) },
                        (None, Some(height)) => Size { width: ratio.map_or(natural.width, |r| height * r), height },
                        (None, None) => natural,
                    }
                })
            } else if tree.state(node).ifc.is_some() {
                tree.layout_alt(usize::from(node) as NodeId, inputs)
            } else {
                match slot.style.layout.display {
                    Display::Flex => tree.layout_flex(node, inputs),
                    Display::Grid => compute_grid_layout(tree, node, inputs),
                    _ => compute_block_layout(tree, node, inputs, flow),
                }
            };
            let legend = tree.state(node).legend;
            if inputs.run_mode == RunMode::PerformLayout && legend != NONE {
                tree.place_legend(usize::from(node), legend, &mut output);
            }
            if inputs.run_mode == RunMode::PerformLayout {
                tree.find_last_baseline(usize::from(node), &mut output);
                compute_oof_layout(tree, node, &mut output);
            }
            output
        })
    }
}

impl taffy::LayoutContainingBlock for Engine {
    type OofItemStyle<'a> = &'a TStyle<Ident>;
    fn get_oof_item_style(&self, node: TId) -> &TStyle<Ident> {
        self.box_style(usize::from(node))
    }
    fn clear_hoisted_children(&mut self, node: TId) {
        self.state_mut(node).hoisted.clear();
    }
    fn add_hoisted_children(&mut self, node: TId, hoisted: &[TId]) {
        self.state_mut(node).hoisted.extend_from_slice(hoisted);
        for &child in hoisted {
            self.state_mut(child).hoisted_by = usize::from(node) as NodeId;
        }
    }
}

impl taffy::CacheTree for Engine {
    fn cache_get(&self, node: TId, input: &LayoutInput) -> Option<LayoutOutput> {
        self.state(node).cache.get(input)
    }
    fn cache_store(&mut self, node: TId, input: &LayoutInput, output: LayoutOutput) {
        self.state_mut(node).cache.store(input, output);
    }
    fn cache_clear(&mut self, node: TId) {
        self.state_mut(node).cache.clear();
    }
}

impl taffy::LayoutFlexboxContainer for Engine {
    type FlexboxContainerStyle<'a> = &'a TStyle<Ident>;
    type FlexboxItemStyle<'a> = &'a TStyle<Ident>;
    fn get_flexbox_container_style(&self, node: TId) -> &TStyle<Ident> {
        self.box_style(usize::from(node))
    }
    fn get_flexbox_child_style(&self, node: TId) -> &TStyle<Ident> {
        self.box_style(usize::from(node))
    }
}

impl taffy::LayoutGridContainer for Engine {
    type GridContainerStyle<'a> = &'a TStyle<Ident>;
    type GridItemStyle<'a> = &'a TStyle<Ident>;
    fn get_grid_container_style(&self, node: TId) -> &TStyle<Ident> {
        self.box_style(usize::from(node))
    }
    fn get_grid_child_style(&self, node: TId) -> &TStyle<Ident> {
        self.box_style(usize::from(node))
    }
}

impl taffy::LayoutBlockContainer for Engine {
    type BlockContainerStyle<'a> = &'a TStyle<Ident>;
    type BlockItemStyle<'a> = &'a TStyle<Ident>;
    fn get_block_container_style(&self, node: TId) -> &TStyle<Ident> {
        self.box_style(usize::from(node))
    }
    fn get_block_child_style(&self, node: TId) -> &TStyle<Ident> {
        self.box_style(usize::from(node))
    }
    fn compute_block_child_layout(&mut self, node: TId, inputs: LayoutInput, flow: Option<&mut BlockContext<'_>>) -> LayoutOutput {
        self.layout_box(node, inputs, flow)
    }
}
