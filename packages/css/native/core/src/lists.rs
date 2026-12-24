//! Markers of list items: `list-style`, `<ol start reversed>` and `<li value>`.

use crate::counters::number;
use crate::dom::{NodeId, Tree};
use crate::engine::Engine;
use crate::host::{features, mask, BoxPaint, Run, Seg};
use crate::style::{Outer, Style};
use crate::value::{Rgba, Tok};
use std::rc::Rc;

/// `list-style-type`.
#[derive(Debug, Clone, PartialEq, Default)]
pub enum Look {
    None,
    #[default]
    Disc,
    Circle,
    Square,
    /// A counter style, such as `decimal`.
    Number(Rc<str>),
    Text(Rc<str>),
}

/// `list-style`. It is inherited, and shows only on boxes with `display: list-item`.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct List {
    pub look: Look,
    pub inside: bool,
}

/// Replaces a part of a shared value. The initial value takes no memory.
pub fn change(slot: &mut Option<Rc<List>>, edit: impl FnOnce(&mut List)) {
    let mut next = slot.as_deref().cloned().unwrap_or_default();
    edit(&mut next);
    *slot = (next != List::default()).then(|| Rc::new(next));
}

pub fn look(tok: &Tok) -> Option<Look> {
    Some(match tok {
        Tok::Str(text) => Look::Text(text.clone()),
        Tok::Ident(name) => match &**name {
            "none" => Look::None,
            "disc" => Look::Disc,
            "circle" => Look::Circle,
            "square" => Look::Square,
            _ => Look::Number(name.clone()),
        },
        _ => return None,
    })
}

/// The shorthand. Pictures as markers are not supported, so `url()` leaves the type.
pub fn list(toks: &[Tok]) -> List {
    let mut out = List::default();
    for tok in toks {
        match tok {
            Tok::Ident(word) if &**word == "inside" => out.inside = true,
            Tok::Ident(word) if &**word == "outside" => {}
            tok => out.look = look(tok).unwrap_or(out.look),
        }
    }
    out
}

impl Style {
    /// The marker of this box, if it shows one.
    pub fn marker(&self) -> Option<List> {
        if !self.list_item || self.outer == Outer::None {
            return None;
        }
        let list = self.text.list.as_deref().cloned().unwrap_or_default();
        (list.look != Look::None).then_some(list)
    }
}

/// The places of a bullet, which Chrome computes in whole pixels of the screen from the ascent of the font.
pub struct Bullet {
    pub size: f32,
    /// From the content of the item to the left edge of a bullet outside.
    pub outside: f32,
    /// The room that a bullet inside takes in its line.
    pub advance: f32,
    /// From the baseline up to the top edge.
    pub above: f32,
}

/// A list that is open while the items are counted.
pub struct Counting {
    last: i32,
    step: i32,
}

impl Engine {
    pub fn bullet(&mut self, style: &Style) -> Bullet {
        let ratio = self.pixel_ratio;
        let ascent = (self.text_extent(style).2 * ratio).round();
        let offset = (ascent * 2.0 / 3.0).floor();
        let size = ((offset + 1.0) / 2.0).floor();
        Bullet {
            size: size / ratio,
            outside: (offset + 7.0) / ratio,
            advance: (size + 1.0) / ratio + style.text.size,
            above: (ascent - (3.0 * (ascent - offset) / 2.0).floor()) / ratio,
        }
    }

    /// The items of an `<ol>` or `<ul>` start to count again.
    pub(crate) fn open_list(&self, node: NodeId) -> Option<Counting> {
        let tag = self.element(node)?.tag;
        if !self.names.lists.contains(&tag) {
            return None;
        }
        let whole = |name: &str| self.attribute(node, name).and_then(|v| v.trim().parse::<i32>().ok());
        let reversed = self.attribute(node, "reversed").is_some();
        let items = || self.nodes[node as usize].children.iter().filter(|n| self.nodes[**n as usize].style.list_item).count();
        let step = if reversed { -1 } else { 1 };
        let first = whole("start").unwrap_or_else(|| if reversed { items() as i32 } else { 1 });
        Some(Counting { last: first.saturating_sub(step), step })
    }

    /// Gives the next number to an item and writes its marker.
    pub(crate) fn count_item(&mut self, node: NodeId, open: &mut Counting) {
        let value = self.attribute(node, "value").and_then(|v| v.trim().parse::<i32>().ok());
        open.last = value.unwrap_or(open.last.saturating_add(open.step));
        let text = match self.nodes[node as usize].style.marker().map(|m| m.look) {
            Some(Look::Number(name)) => format!("{}. ", number(open.last, &name)),
            _ => return,
        };
        if self.markers.get(&node).is_none_or(|old| **old != *text) {
            self.markers.insert(node, text.into());
            self.dirty_boxes(node);
        }
    }

    /// The text of a marker that is no bullet.
    pub(crate) fn marker_text(&self, node: NodeId) -> Option<Rc<str>> {
        match self.nodes[node as usize].style.marker()?.look {
            Look::Text(text) => Some(text),
            Look::Number(_) => self.markers.get(&node).cloned(),
            _ => None,
        }
    }

    /// The first baseline in a box: a marker outside stands on it.
    fn first_baseline(&self, node: NodeId) -> Option<f32> {
        let state = self.nodes[node as usize].layout.as_deref()?;
        if let Some(ifc) = &state.ifc {
            return ifc.baseline;
        }
        let flows = |n: &&NodeId| !self.nodes[**n as usize].style.layout.position.is_out_of_flow();
        state.boxes.iter().filter(flows).find_map(|child| {
            let y = self.nodes[*child as usize].layout.as_deref()?.layout.location.y;
            Some(y + self.first_baseline(*child)?)
        })
    }

    /// Where the marker of a box is, if it is outside.
    pub(crate) fn marker_place(&self, node: NodeId) -> Option<f32> {
        let marker = self.nodes[node as usize].style.marker()?;
        if marker.inside { None } else { self.first_baseline(node) }
    }

    pub(crate) fn draw_marker(&mut self, node: NodeId, item: u32, baseline: f32) {
        let style = self.nodes[node as usize].style.clone();
        if !style.text.visible {
            return;
        }
        let left = self.content_box(node)[0];
        let Some(text) = self.marker_text(node) else {
            let x = left - self.bullet(&style).outside;
            self.draw_bullet(&style, node, item, [x, baseline]);
            return;
        };
        let run = Run {
            text: &text,
            font: self.font_of(&style),
            size: style.text.size,
            letter_spacing: style.text.letter_spacing,
            width: 0.0,
            features: style.text.features | features::TABULAR,
        };
        let (paragraph, _) = self.host.shape(&[run]);
        let Seg { handle, width, .. } = self.place_dots(paragraph);
        let baseline = self.level(node, baseline);
        self.host.draw_text(item, handle, left - width, baseline, style.text.color.clamped());
        self.host.free_paragraph(paragraph);
    }

    /// `at` is the left edge of the bullet and the baseline of its line, in the box of `node`. The list item has the style.
    pub(crate) fn draw_bullet(&mut self, style: &Style, node: NodeId, item: u32, at: [f32; 2]) {
        let Some(marker) = style.marker().filter(|_| style.text.visible) else { return };
        let Bullet { size, above, .. } = self.bullet(style);
        let place = self.place_of(node);
        let x = self.snap(place[0] + at[0]) - self.snap(place[0]);
        let color = style.text.color.clamped();
        let round = [[size / 2.0; 2]; 4];
        let plain = BoxPaint { x, y: self.level(node, at[1]) - above, ..BoxPaint::plain([size; 2]) };
        let paint = match marker.look {
            Look::Square => BoxPaint { fill: color, ..plain },
            Look::Circle => BoxPaint { radius: round, border: [1.0 / self.pixel_ratio; 4], border_color: [color; 4], fill: Rgba::TRANSPARENT, ..plain },
            _ => BoxPaint { radius: round, fill: color, ..plain },
        };
        // A box that cuts off its content cuts off its marker too.
        self.host.mask(item, mask::INSIDE);
        self.host.draw_box(item, &paint);
        self.host.mask(item, mask::END);
    }
}

/// Whether a style can show a number, so that somebody has to count.
pub fn counts(style: &Style) -> bool {
    matches!(style.marker(), Some(List { look: Look::Number(_), .. }))
}

/// The list items without a list around them count from one.
pub fn outermost() -> Counting {
    Counting { last: 0, step: 1 }
}

