//! The text of the page that the user selects with the mouse, to copy it.
//!
//! The selection belongs to the document and not to a layout: its two ends are places in the texts of the nodes. Texts that
//! look the same share their shape, so what is selected is never kept there. Each paint learns which letters of a block to
//! mark, see `marks`.

use crate::dom::{Kind, NodeId, Tree, NONE};
use crate::edit::run_of;
use crate::engine::{flag, is_gone, Engine};
use crate::input::{Act, Gesture, PointerKind};
use crate::layout::{Ifc, Item, Placed};
use crate::paint::{borders, unmapped};
use crate::style::{Outer, Style, USER_SELECT};
use crate::units::{from_utf16, utf16};
use crate::value::Rgba;
use std::collections::HashMap;
use std::rc::Rc;
use taffy::style::Display;

/// The colour of Chrome. On white it is `rgb(179, 215, 254)`.
const COLOR: Rgba = Rgba { r: 128.0 / 255.0, g: 188.0 / 255.0, b: 253.0 / 255.0, a: 0.6 };
/// The mouse scrolls a box when it is outside of it, or closer than this to an edge inside of it.
const EDGE: f32 = 20.0;
/// Milliseconds of a frame, for which the speed of that scroll is known.
const FRAME: f64 = 1000.0 / 60.0;
/// How far the mouse has to go before a press on selected text becomes a new selection.
const STILL: f32 = 3.0;
/// Further to the side than any text.
const FAR: f32 = 1e6;

/// A text node and a byte of its own text, or an element and the number of a child, as in the DOM.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Spot {
    pub node: NodeId,
    pub at: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Unit {
    Letter,
    Word,
    Paragraph,
}

/// The mouse button is down.
struct Drag {
    /// What the press selected. It stays selected.
    first: [Spot; 2],
    /// The press was on selected text, which stays until the mouse moves or the button goes up.
    waits: bool,
    from: [f32; 2],
    moved: bool,
    /// When the box below the mouse scrolled last.
    scrolled: f64,
}

struct Picked {
    anchor: Spot,
    head: Spot,
    by: Unit,
    drag: Option<Drag>,
}

/// The letters `from..to` of an item are selected. `u32::MAX` as the end says that the selection goes on behind the item.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Mark {
    item: u32,
    from: u32,
    to: u32,
}

#[derive(Default)]
pub struct Selection {
    /// Also there with both ends at the same place, because Shift and a click go on from the last click.
    picked: Option<Box<Picked>>,
    marks: HashMap<NodeId, Rc<[Mark]>>,
    /// The next paint has to look at the marks again.
    stale: bool,
    /// Nobody was told yet.
    changed: bool,
}

/// What a walk through the document meets.
enum Step {
    /// A text or an element.
    Enter(NodeId),
    Leave(NodeId),
    /// A picture or a control: nothing in it is text of the page.
    Closed(NodeId),
}

/// Text between two forced line breaks of a block, with all the inline elements in it.
struct Paragraph {
    /// A box in the text is one letter.
    text: String,
    parts: Vec<Part>,
    /// The boxes, each with its letter.
    boxes: Vec<(u32, NodeId)>,
    /// The letter that the caller asked for.
    place: u32,
    length: u32,
    /// Its text or its box that comes first, and the one that comes last.
    items: Option<[usize; 2]>,
    /// Behind the line break, when the break is a letter of the text.
    end: Option<Spot>,
    /// The `<br>` at its end is followed by something else than a text: another one, or a picture.
    open: bool,
    /// It begins and it ends with the block.
    whole: [bool; 2],
}

/// Letters of an item in a paragraph.
struct Part {
    item: usize,
    node: NodeId,
    from: u32,
    at: u32,
    count: u32,
}

/// The place before a letter that shows. As in Chrome it is right behind the letter before it, also where white space between
/// them does not show.
pub fn before_letter(letters: &[[usize; 2]], letter: usize) -> usize {
    match letter.min(letters.len()).checked_sub(1) {
        Some(last) => letters[last][1],
        None => letters.first().map_or(0, |l| l[0]),
    }
}

impl Selection {
    /// Places changed, or the texts between them.
    fn touch(&mut self) {
        self.stale = true;
        self.changed = true;
    }

    fn spots(&mut self) -> impl Iterator<Item = &mut Spot> {
        self.picked.iter_mut().flat_map(|p| {
            let Picked { anchor, head, drag, .. } = &mut **p;
            [anchor, head].into_iter().chain(drag.iter_mut().flat_map(|d| &mut d.first))
        })
    }
}

impl Engine {
    // ------------------------------------------------------------- places

    pub fn index_in(&self, parent: NodeId, child: NodeId) -> usize {
        self.nodes[parent as usize].children.iter().position(|n| *n == child).unwrap_or(0)
    }

    /// The place before a node, and the one behind it. Nothing for what the document does not have, such as a pseudo element.
    pub fn beside(&self, node: NodeId) -> Option<[Spot; 2]> {
        let parent = self.nodes[node as usize].parent;
        let at = self.nodes.get(parent as usize)?.children.iter().position(|n| *n == node)?;
        Some([Spot { node: parent, at }, Spot { node: parent, at: at + 1 }])
    }

    /// The way to a place from the root: the number of a child in each node. The order of these lists is that of the document.
    fn way(&self, spot: Spot) -> Option<Vec<usize>> {
        let (mut out, mut up) = (vec![spot.at], spot.node);
        while up != self.root {
            let parent = self.nodes[up as usize].parent;
            if parent == NONE {
                return None;
            }
            out.push(self.index_in(parent, up));
            up = parent;
        }
        out.reverse();
        Some(out)
    }

    pub fn is_before(&self, a: Spot, b: Spot) -> bool {
        a != b && self.way(a) < self.way(b)
    }

    /// The two ends of the selection in the order of the document. Nothing when they are at the same place.
    fn picked_range(&self) -> Option<[Spot; 2]> {
        let picked = self.selection.picked.as_deref()?;
        let (anchor, head) = (picked.anchor, picked.head);
        (anchor != head).then(|| if self.is_before(head, anchor) { [head, anchor] } else { [anchor, head] })
    }

    /// The end of the selection that moves.
    pub fn head(&self) -> Option<Spot> {
        self.selection.picked.as_deref().map(|p| p.head)
    }

    pub fn put_caret(&mut self, spot: Spot) {
        self.pick([spot; 2], Unit::Letter);
    }

    pub fn pick_word(&mut self, spot: Spot) {
        let word = self.unit_at(spot, Unit::Word);
        self.pick(word, Unit::Word);
    }

    /// Something is selected.
    pub fn has_selection(&self) -> bool {
        self.selection.picked.as_deref().is_some_and(|p| p.anchor != p.head)
    }

    /// Goes through the document from one place to another, or to its end, until `each` returns false.
    fn walk(&self, from: Spot, to: Option<Spot>, mut each: impl FnMut(Step) -> bool) {
        // The nodes around the place, those further out first, each with the number of the child that comes next.
        let (mut node, mut next) = (from.node, from.at);
        if self.nodes[node as usize].kind == Kind::Text {
            node = self.nodes[node as usize].parent;
            if node == NONE {
                return;
            }
            next = self.index_in(node, from.node);
        }
        let mut open = vec![(node, next)];
        while node != self.root {
            let parent = self.nodes[node as usize].parent;
            if parent == NONE {
                return;
            }
            open.push((parent, self.index_in(parent, node) + 1));
            node = parent;
        }
        open.reverse();
        let mut around = Vec::new();
        let mut up = to.map_or(NONE, |to| to.node);
        while up != NONE {
            around.push(up);
            up = self.nodes[up as usize].parent;
        }
        while let Some((node, next)) = open.last_mut() {
            let node = *node;
            if to.is_some_and(|to| to.node == node && *next >= to.at) {
                return;
            }
            let Some(&child) = self.nodes[node as usize].children.get(*next) else {
                open.pop();
                if !each(Step::Leave(node)) {
                    return;
                }
                continue;
            };
            *next += 1;
            let slot = &self.nodes[child as usize];
            let ends = around.contains(&child);
            let goes_on = match slot.kind {
                _ if self.only_child(node).is_some_and(|only| only != child) => !ends,
                Kind::Text => each(Step::Enter(child)) && !ends,
                Kind::Element if slot.style.outer == Outer::None => !ends,
                Kind::Element if self.is_object(child) => each(Step::Closed(child)) && !ends,
                Kind::Element => {
                    open.push((child, 0));
                    each(Step::Enter(child))
                }
                _ => !ends,
            };
            if !goes_on {
                return;
            }
        }
    }

    /// A picture or a control, also one with a text of its own or with pseudo elements. The page has no text in there.
    pub fn is_object(&self, node: NodeId) -> bool {
        let slot = &self.nodes[node as usize];
        slot.flags & flag::REPLACED != 0 || slot.control.is_some() || slot.element.as_ref().is_some_and(|e| e.tag == self.names.img)
    }

    pub fn lines_of(&self, block: NodeId) -> Option<&Ifc> {
        self.nodes.get(block as usize)?.layout.as_deref()?.ifc.as_deref()
    }

    /// The block that shows a text node, and the number of the item in there. `guess` is where the search starts.
    pub fn item_of_text(&self, node: NodeId, guess: usize) -> Option<(NodeId, usize)> {
        let block = self.nodes[node as usize].box_parent;
        let items = &self.lines_of(block)?.items;
        let guess = guess.min(items.len());
        let is_it = |item: &Item| *item == Item::Text(node);
        let found = items[guess..].iter().position(is_it).map(|i| i + guess).or_else(|| items[..guess].iter().position(is_it));
        found.map(|item| (block, item))
    }

    /// Calls `each` with the texts from one place to another that show: the node, its block and its item in there.
    fn texts(&self, from: Spot, to: Option<Spot>, mut each: impl FnMut(NodeId, NodeId, usize) -> bool) {
        let mut last = (NONE, 0);
        self.walk(from, to, |step| {
            let Step::Enter(node) = step else { return true };
            let slot = &self.nodes[node as usize];
            if slot.kind != Kind::Text {
                return true;
            }
            let guess = if slot.box_parent == last.0 { last.1 + 1 } else { 0 };
            let Some((block, item)) = self.item_of_text(node, guess) else { return true };
            last = (block, item);
            each(node, block, item)
        });
    }

    fn is_selectable(&self, node: NodeId) -> bool {
        self.nodes[node as usize].style.text.is_selectable()
    }

    /// The start of the first text behind a place that can be selected.
    fn next_text(&self, spot: Spot) -> Option<Spot> {
        let mut found = None;
        self.texts(spot, None, |node, _, _| {
            if node != spot.node && self.is_selectable(node) {
                found = Some(Spot { node, at: 0 });
            }
            found.is_none()
        });
        found
    }

    /// The letters of an item between two places. One that is not in the text itself stands for all of it.
    fn letters_between(&self, node: NodeId, block: NodeId, item: usize, from: Spot, to: Spot) -> [u32; 2] {
        if node != from.node && node != to.node {
            return [0, u32::MAX];
        }
        let letters = self.lines_of(block).map_or_else(Vec::new, |ifc| self.letters_of(ifc, item));
        let place = |at: usize| letters.partition_point(|l| l[0] < at) as u32;
        [if node == from.node { place(from.at) } else { 0 }, if node == to.node { place(to.at) } else { u32::MAX }]
    }

    // --------------------------------------------------- from a point to a place

    /// The place in the text that is closest to a point of the viewport.
    pub fn spot_at(&mut self, at: [f32; 2]) -> Option<Spot> {
        if self.root == NONE || self.nodes[self.root as usize].layout.is_none() {
            return None;
        }
        let hit = self.hit_inside(at);
        let mut node = if self.nodes[hit as usize].layout.is_some() { hit } else { self.nodes[hit as usize].box_parent };
        // What has no text of the page: the text around it counts.
        let mut up = node;
        while up != NONE {
            let outer = self.paint_parent(up);
            if self.is_object(up) || self.nodes[up as usize].kind == Kind::Pseudo {
                node = outer;
            }
            up = outer;
        }
        if node == NONE {
            return None;
        }
        let p = self.point_in_box(at, &self.to_viewport(node), node)?;
        // A text that is the root has no element around it.
        let spot = Some(self.spot_in(node, p)).filter(|spot| spot.node != NONE)?;
        let skips = USER_SELECT[usize::from(self.nodes[spot.node as usize].style.text.select)] == "none";
        Some(if skips { self.next_text(spot).unwrap_or(spot) } else { spot })
    }

    /// A point in the content of a box, seen from outside of it.
    pub fn point_in_box(&self, p: [f32; 2], matrix: &[f32; 6], node: NodeId) -> Option<[f32; 2]> {
        let (p, scroll) = (unmapped(matrix, p)?, self.scroll_of(node));
        Some([p[0] + scroll[0], p[1] + scroll[1]])
    }

    pub fn spot_in(&mut self, node: NodeId, p: [f32; 2]) -> Spot {
        if let Some(spot) = self.spot_in_lines(node, p) {
            return spot;
        }
        let slot = &self.nodes[node as usize];
        let in_flow = matches!(slot.style.layout.display, Display::Block | Display::FlowRoot);
        let mut best: Option<(f32, NodeId)> = None;
        for &child in slot.layout.as_deref().filter(|l| l.ifc.is_none()).map_or(&[][..], |l| &l.boxes) {
            let slot = &self.nodes[child as usize];
            let Some(state) = slot.layout.as_deref() else { continue };
            if slot.style.layout.position.is_out_of_flow() || self.is_object(child) {
                continue;
            }
            let (at, size) = (state.layout.location, state.layout.size);
            // Blocks stand below each other: the first one that is not above the point, or the last one.
            if in_flow {
                best = Some((0.0, child));
                if p[1] < at.y + size.height {
                    break;
                }
                continue;
            }
            let outside = |v: f32, from: f32, size: f32| (from - v).max(v - from - size).max(0.0);
            let far = outside(p[0], at.x, size.width).hypot(outside(p[1], at.y, size.height));
            if best.is_none_or(|(least, _)| far < least) {
                best = Some((far, child));
            }
        }
        let inner = best.and_then(|(_, child)| Some((child, self.point_in_box(p, &self.local_matrix(child), child)?)));
        match inner {
            Some((child, p)) => self.spot_in(child, p),
            None => self.front_of(node),
        }
    }

    /// The place at the start of a box without a text.
    fn front_of(&self, node: NodeId) -> Spot {
        let slot = &self.nodes[node as usize];
        match slot.children.first() {
            // An anonymous box: before the first node that is in it.
            Some(&first) if slot.kind == Kind::Anonymous && self.nodes[first as usize].parent != NONE => {
                let parent = self.nodes[first as usize].parent;
                Spot { node: parent, at: self.index_in(parent, first) }
            }
            _ => Spot { node: self.element_of(node), at: 0 },
        }
    }

    pub fn spot_in_lines(&mut self, node: NodeId, p: [f32; 2]) -> Option<Spot> {
        enum What {
            Text(usize),
            Box(NodeId),
        }
        let ifc = self.lines_of(node)?;
        let mut parts: Vec<([f32; 2], [f32; 2], What)> = Vec::new();
        for (index, placed) in ifc.placed.iter().enumerate() {
            let Some(&Item::Text(text)) = ifc.items.get(placed.item as usize) else { continue };
            // What a pseudo element or a marker shows is no text of the page.
            if self.nodes[text as usize].kind == Kind::Text && self.is_selectable(text) {
                parts.push((placed.line, [placed.x, placed.x + placed.width], What::Text(index)));
            }
        }
        for item in &ifc.items {
            let &Item::Atom(atom) = item else { continue };
            let slot = &self.nodes[atom as usize];
            let Some(state) = slot.layout.as_deref().filter(|_| !self.is_object(atom)) else { continue };
            let (at, size) = (state.layout.location, state.layout.size);
            let middle = at.y + size.height / 2.0;
            let line = ifc.placed.iter().map(|p| p.line).find(|l| l[0] <= middle && middle < l[1]);
            parts.push((line.unwrap_or([at.y, at.y + size.height]), [at.x, at.x + size.width], What::Box(atom)));
        }
        let (top, bottom) = parts.iter().fold((f32::MAX, f32::MIN), |(top, bottom), (line, ..)| (top.min(line[0]), bottom.max(line[1])));
        let [mut x, mut y] = p;
        // Above the first line and below the last one, macOS goes to the end of the line. Other systems stay in the column.
        if cfg!(target_vendor = "apple") && !parts.is_empty() {
            x = if y < top { -FAR } else if y >= bottom { FAR } else { x };
        }
        // A line without a text, such as an empty one: the start of the line behind it.
        let above = parts.iter().map(|(line, ..)| line[1]).filter(|end| *end <= y).fold(top, f32::max);
        let below = parts.iter().map(|(line, ..)| line[0]).filter(|start| *start > y).fold(bottom, f32::min);
        if y >= top && y < bottom && below - above > 1.0 && !parts.iter().any(|(line, ..)| line[0] <= y && y < line[1]) {
            (x, y) = (-FAR, below);
        }
        while !parts.is_empty() {
            let far = |(line, sides, _): &([f32; 2], [f32; 2], What)| {
                let down = if y < line[0] { line[0] - y } else if y >= line[1] { y - line[1] + 0.001 } else { 0.0 };
                (down, (sides[0] - x).max(x - sides[1]).max(0.0))
            };
            let best = (0..parts.len()).reduce(|a, b| if far(&parts[b]) < far(&parts[a]) { b } else { a })?;
            match parts.remove(best).2 {
                What::Text(index) => return self.spot_in_text(node, index, x),
                What::Box(atom) => {
                    let inner = self.point_in_box([x, y], &self.local_matrix(atom), atom);
                    let spot = inner.map(|p| self.spot_in(atom, p));
                    if let Some(spot) = spot.filter(|s| self.nodes[s.node as usize].kind == Kind::Text) {
                        return Some(spot);
                    }
                }
            }
        }
        None
    }

    /// The place in a part of a text that is closest to `x`.
    fn spot_in_text(&mut self, block: NodeId, index: usize, x: f32) -> Option<Spot> {
        let ifc = self.lines_of(block)?;
        let placed = *ifc.placed.get(index)?;
        let x = x - placed.x;
        // A line that ends with an ellipsis. The places in it are those of the letters that it hides, as in Chrome.
        let dots = ifc.placed[index..].iter().take_while(|p| p.line == placed.line).find(|p| p.item == crate::layout::DOTS).copied();
        let hidden = dots.is_some() && x > placed.width;
        let inside = if hidden { self.host.hit_whole(placed.seg, placed.letters[1] - placed.letters[0], x) } else { self.host.hit_char(placed.seg, x) };
        let mut item = placed.item as usize;
        let mut letter = (placed.letters[0] + inside).min(placed.end());
        if let Some(dots) = dots.filter(|_| hidden && letter == placed.letters[1]) {
            (item, letter) = (dots.letters[0] as usize, dots.letters[1]);
        } else {
            letter = self.whole_letter(block, item, placed.letters, letter);
        }
        let ifc = self.lines_of(block)?;
        let &Item::Text(node) = ifc.items.get(item)? else { return None };
        Some(Spot { node, at: before_letter(&self.letters_of(ifc, item), letter as usize) })
    }

    /// The nearest place that does not cut a letter of several characters.
    fn whole_letter(&mut self, block: NodeId, item: usize, [from, to]: [u32; 2], letter: u32) -> u32 {
        let Some(ifc) = self.lines_of(block) else { return letter };
        let text: String = ifc.text_of(item).chars().skip(from as usize).take((to - from) as usize).collect();
        if text.is_ascii() || letter <= from {
            return letter;
        }
        let ends = self.host.breaks(&text, false);
        ends.into_iter().map(|end| from + end).chain([from]).min_by_key(|end| end.abs_diff(letter)).unwrap_or(letter)
    }

    // -------------------------------------------------- words and paragraphs

    /// The paragraph around a letter of an item.
    fn paragraph_of(&self, block: NodeId, item: usize, own: usize) -> Option<Paragraph> {
        let ifc = self.lines_of(block)?;
        let text_of = |item: usize| match ifc.items[item] {
            Item::Text(node) if self.nodes[node as usize].kind == Kind::Text => Some((node, ifc.text_of(item))),
            _ => None,
        };
        // Back to the line break before it.
        let after_break = |text: &str, until: usize| text.chars().take(until).enumerate().filter(|(_, c)| *c == '\n').last().map(|(i, _)| i + 1);
        let (mut first, mut from) = (item, text_of(item).and_then(|(_, text)| after_break(text, own)));
        while from.is_none() && first > 0 && ifc.items[first - 1] != Item::Break {
            first -= 1;
            from = text_of(first).and_then(|(_, text)| after_break(text, usize::MAX));
        }
        let whole = [first == 0 && from.is_none(), true];
        let mut out = Paragraph { text: String::new(), parts: Vec::new(), boxes: Vec::new(), place: 0, length: 0, items: None, end: None, open: false, whole };
        for index in first..ifc.items.len() {
            let from = if index == first { from.unwrap_or(0) } else { 0 };
            if index == item {
                out.place = out.length + (own - from) as u32;
            }
            let Some((node, text)) = text_of(index) else {
                match ifc.items[index] {
                    Item::Break => {
                        out.whole[1] = false;
                        let next = ifc.items[index + 1..].iter().find(|i| !matches!(i, Item::Opening | Item::Closing));
                        out.open = next.is_some_and(|i| !matches!(i, Item::Text(node) if self.is_selectable(*node)));
                        break;
                    }
                    // A box parts the words around it.
                    Item::Atom(atom) => {
                        out.boxes.push((out.length, atom));
                        out.text.push('\u{fffc}');
                        out.length += 1;
                        // No end of the paragraph is at a pseudo element.
                        if self.beside(atom).is_some() {
                            out.items = Some([out.items.map_or(index, |i| i[0]), index]);
                        }
                    }
                    _ => {}
                }
                continue;
            };
            let mut count = 0;
            for c in text.chars().skip(from) {
                if c == '\n' && (index > item || from + count >= own) {
                    let letters = self.letters_of(ifc, index);
                    out.end = Some(Spot { node, at: before_letter(&letters, from + count + 1) });
                    break;
                }
                out.text.push(c);
                count += 1;
            }
            out.parts.push(Part { item: index, node, from: from as u32, at: out.length, count: count as u32 });
            out.length += count as u32;
            out.items = Some([out.items.map_or(index, |i| i[0]), index]);
            if out.end.is_some() {
                out.whole[1] = false;
                break;
            }
        }
        Some(out)
    }

    /// The lines in which the inline block with these lines stands: their block and the item there. And whether the lines are
    /// the first and the last thing in the inline block, so that a paragraph goes on around it.
    fn lines_around(&self, block: NodeId) -> Option<(NodeId, usize, [bool; 2])> {
        let slot = &self.nodes[block as usize];
        let (mut atom, mut sides) = (block, [true; 2]);
        if slot.kind == Kind::Anonymous && slot.box_parent != NONE {
            atom = slot.box_parent;
            let boxes = &self.nodes[atom as usize].layout.as_deref()?.boxes;
            sides = [boxes.first() == Some(&block), boxes.last() == Some(&block)];
        }
        let outer = self.nodes[atom as usize].box_parent;
        let item = self.lines_of(outer)?.items.iter().position(|item| *item == Item::Atom(atom))?;
        Some((outer, item, sides))
    }

    /// A paragraph that ends with its block goes on behind the inline block that this is.
    fn goes_on(&self, block: NodeId, paragraph: &Paragraph) -> bool {
        let Some((outer, item, [_, true])) = self.lines_around(block).filter(|_| paragraph.whole[1]) else { return false };
        self.paragraph_of(outer, item, 0).is_some_and(|p| {
            let pseudo = p.boxes.iter().filter(|(at, atom)| *at > p.place && self.beside(*atom).is_none()).count() as u32;
            p.place + 1 + pseudo < p.length || self.goes_on(outer, &p)
        })
    }

    fn place_in(&self, block: NodeId, part: &Part, letter: u32) -> Spot {
        let letters = self.lines_of(block).map_or_else(Vec::new, |ifc| self.letters_of(ifc, part.item));
        Spot { node: part.node, at: before_letter(&letters, (part.from + letter - part.at) as usize) }
    }

    /// From the start of a paragraph to the start of the next one, so with the line break. At the end of the page to its own end.
    fn ends_of_paragraph(&self, block: NodeId, item: usize, own: usize) -> Option<[Spot; 2]> {
        let paragraph = self.paragraph_of(block, item, own)?;
        let around = self.lines_around(block).and_then(|(outer, item, sides)| Some((sides, self.ends_of_paragraph(outer, item, 0)?)));
        let [first, last] = paragraph.items?;
        let part_of = |item: usize| paragraph.parts.iter().find(|p| p.item == item);
        let box_of = |item: usize| match self.lines_of(block)?.items[item] {
            Item::Atom(atom) => Some((atom, self.beside(atom)?)),
            _ => None,
        };
        let start = match around {
            Some(([true, _], [start, _])) if paragraph.whole[0] => start,
            _ => match part_of(first) {
                Some(part) => self.place_in(block, part, part.at),
                None => self.next_text(box_of(first)?.1[0])?,
            },
        };
        let stop = match around {
            Some(([_, true], [_, stop])) if paragraph.whole[1] => stop,
            _ => {
                let (last, behind) = match part_of(last) {
                    Some(part) => {
                        let last = self.place_in(block, part, part.at + part.count);
                        (last, last)
                    }
                    None => {
                        let (atom, [_, behind]) = box_of(last)?;
                        (self.ends_of(atom).map_or(behind, |[_, end]| end), behind)
                    }
                };
                let break_end = if paragraph.open { self.behind_break(behind) } else { None };
                paragraph.end.or(break_end).or_else(|| self.next_text(behind)).unwrap_or(last)
            }
        };
        Some([start, stop])
    }

    /// The place behind the next `<br>`.
    fn behind_break(&self, from: Spot) -> Option<Spot> {
        let mut found = None;
        self.walk(from, None, |step| {
            found = if let Step::Enter(node) = step { Some(node).filter(|n| self.is_br(*n)) } else { None };
            found.is_none()
        });
        Some(self.beside(found?)?[1])
    }

    /// What a press on a place selects: nothing, the word around it, or its paragraph.
    fn unit_at(&mut self, spot: Spot, by: Unit) -> [Spot; 2] {
        if by == Unit::Letter || self.nodes[spot.node as usize].kind != Kind::Text {
            return [spot; 2];
        }
        let Some((block, item)) = self.item_of_text(spot.node, 0) else { return [spot; 2] };
        let own = self.lines_of(block).map_or(0, |ifc| self.letters_of(ifc, item).partition_point(|l| l[0] < spot.at));
        if by == Unit::Paragraph {
            return self.ends_of_paragraph(block, item, own).unwrap_or([spot; 2]);
        }
        let Some(paragraph) = self.paragraph_of(block, item, own) else { return [spot; 2] };
        let Paragraph { text, parts, boxes, mut place, length, .. } = &paragraph;
        if place == *length {
            // Behind the last word is the end of the line.
            let last = parts.last().map_or(spot, |part| self.place_in(block, part, part.at + part.count));
            let stop = if self.goes_on(block, &paragraph) { last } else { self.ends_of_paragraph(block, item, own).map_or(last, |[_, stop]| stop) };
            if place == 0 || stop != last {
                return [last, stop];
            }
            // Without a line break there, the word before it counts.
            place -= 1;
        } else if place > 0 && self.ends_wrapped_line(block, item, own as u32) {
            place -= 1;
        }
        if let Some((_, atom)) = boxes.iter().find(|(at, _)| *at == place) {
            match self.ends_of(*atom).filter(|_| !self.is_object(*atom)) {
                Some([first, _]) => return self.unit_at(first, Unit::Word),
                // In front of a text field Chrome takes what is before it.
                None if place > 0 && self.nodes[*atom as usize].control.is_some() => place -= 1,
                None => return self.beside(*atom).unwrap_or([spot; 2]),
            }
        }
        let words = self.words(text);
        let [from, to] = match words.chunks_exact(2).find(|w| w[0] <= place && place < w[1]) {
            Some(word) => [word[0], word[1]],
            // Between the words each letter stands for itself.
            None => {
                let ends = self.host.breaks(text, false);
                let from = ends.iter().copied().filter(|end| *end <= place).max().unwrap_or(0);
                [from, ends.iter().copied().find(|end| *end > place).unwrap_or(*length)]
            }
        };
        let start = parts.iter().find(|p| from < p.at + p.count).map_or(spot, |p| self.place_in(block, p, from.max(p.at)));
        let stop = parts.iter().rev().find(|p| p.at < to).map_or(spot, |p| self.place_in(block, p, to.min(p.at + p.count)));
        [start, stop]
    }

    // ---------------------------------------------------------------- mouse

    /// A press of the mouse that nobody prevented.
    pub fn press_text(&mut self, pointer: i32, at: [f32; 2], button: i32, count: u32, shift: bool) {
        self.update();
        let hit = self.hit_inside(at);
        // A listener of `pointerdown` can take the whole page away.
        if hit == NONE {
            return;
        }
        let on_text = self.nodes[hit as usize].kind == Kind::Text;
        let starts = if button == 2 { self.nodes[hit as usize].style.text.is_selectable() } else { self.starts_selection(hit) };
        let Some(spot) = self.spot_at(at).filter(|_| starts) else { return };
        let inside = on_text && self.picked_range().is_some_and(|[from, to]| !self.is_before(spot, from) && !self.is_before(to, spot));
        if inside && !shift && count == 1 && button != 1 {
            // The menu of the right button is for what is selected.
            if button != 2 {
                self.hold_text(pointer, at, true);
            }
            return;
        }
        self.ask_to_select(hit, Act::SelectText { pointer, at, button, count, shift });
    }

    /// Sends `selectstart` to what is below the mouse: the text itself, or an element where there is none.
    fn ask_to_select(&mut self, hit: NodeId, act: Act) {
        let own = self.public(hit);
        let target = if own != 0 { own } else { self.public(self.element_of(hit)) };
        self.push_event("selectstart", target, "", act);
    }

    /// The link around `node`.
    fn link_of(&self, node: NodeId) -> Option<NodeId> {
        let mut up = self.element_of(node);
        while up != NONE && !self.is_link(up) {
            up = self.nodes[up as usize].parent;
        }
        (up != NONE).then_some(up)
    }

    /// Whether a drag from here selects text. The things that the user drags or presses do not.
    fn starts_selection(&self, hit: NodeId) -> bool {
        let mut up = self.element_of(hit);
        if up == NONE || self.is_inert(up) || !self.nodes[hit as usize].style.text.is_selectable() {
            return false;
        }
        while up != NONE {
            let tag = self.element(up).map(|e| e.tag);
            let closed = self.is_object(up) && tag != Some(self.names.svg);
            if closed || self.is_link(up) && self.edit_host_of(up).is_none() || tag == Some(self.names.button) || self.attribute(up, "draggable").as_deref() == Some("true") {
                return false;
            }
            up = self.nodes[up as usize].parent;
        }
        true
    }

    /// The default action of `selectstart`.
    pub fn start_text(&mut self, pointer: i32, at: [f32; 2], button: i32, count: u32, shift: bool) {
        self.update();
        let Some(spot) = self.spot_at(at) else { return };
        if button == 2 {
            // macOS selects the link or the word below the menu.
            let hit = self.hit_inside(at);
            let on_text = cfg!(target_vendor = "apple") && self.nodes[hit as usize].kind == Kind::Text;
            let link = on_text.then(|| self.link_of(hit)).flatten();
            let ends = match link.and_then(|link| self.ends_of(link)) {
                Some(ends) => ends,
                None if on_text => self.unit_at(spot, Unit::Word),
                None => [spot; 2],
            };
            self.pick(ends, Unit::Letter);
            return;
        }
        let known = self.selection.picked.as_deref().filter(|_| shift).map(|p| p.by);
        if let Some(by) = known {
            self.extend_to(spot, by);
        } else {
            let by = match count {
                0 | 1 => Unit::Letter,
                2 => Unit::Word,
                _ => Unit::Paragraph,
            };
            let unit = self.unit_at(spot, by);
            self.pick(unit, by);
        }
        // The middle button only sets the place.
        if button == 0 {
            self.hold_text(pointer, at, false);
            // A drag that began in selected text has moved before the question.
            let now = self.input.pointers.iter().find(|p| p.input.id == pointer).map(|p| p.input.at);
            if let Some(now) = now.filter(|now| *now != at) {
                self.drag_to(now);
            }
        }
    }

    fn pick(&mut self, [anchor, head]: [Spot; 2], by: Unit) {
        if let Some(picked) = self.selection.picked.as_deref_mut() {
            picked.by = by;
            if (picked.anchor, picked.head) == (anchor, head) {
                return;
            }
            (picked.anchor, picked.head) = (anchor, head);
        } else {
            self.selection.picked = Some(Box::new(Picked { anchor, head, by, drag: None }));
        }
        self.selection.touch();
    }

    /// The mouse holds the text from now on.
    fn hold_text(&mut self, pointer: i32, from: [f32; 2], waits: bool) {
        let scrolled = self.input.now;
        let held = self.input.pointers.iter_mut().find(|p| p.input.id == pointer && p.is_down());
        let (Some(held), Some(picked)) = (held, self.selection.picked.as_deref_mut()) else { return };
        held.gesture = Gesture::Text;
        // After a click with Shift the end that did not move stays.
        let first = if picked.by == Unit::Letter { [picked.anchor; 2] } else { [picked.anchor, picked.head] };
        picked.drag = Some(Drag { first, waits, from, moved: false, scrolled });
    }

    /// A click with Shift moves one end: on macOS the closer one, elsewhere the one that moved last.
    fn extend_to(&mut self, spot: Spot, by: Unit) {
        let Some(picked) = self.selection.picked.as_deref() else { return };
        let (anchor, head) = (picked.anchor, picked.head);
        let mut base = anchor;
        if cfg!(target_vendor = "apple") {
            let [from, to] = self.picked_range().unwrap_or([anchor, head]);
            base = if self.is_before(spot, from) || !self.is_before(to, spot) && self.length(from, spot) <= self.length(spot, to) { to } else { from };
        }
        let unit = self.unit_at(spot, by);
        self.pick([base, if self.is_before(spot, base) { unit[0] } else { unit[1] }], by);
    }

    /// Letters between two places.
    fn length(&self, from: Spot, to: Spot) -> usize {
        let mut out = 0;
        self.texts(from, Some(to), |node, block, item| {
            let [start, end] = self.letters_between(node, block, item, from, to);
            let count = self.lines_of(block).map_or(0, |ifc| ifc.text_of(item).chars().count());
            out += (end as usize).min(count).saturating_sub(start as usize);
            true
        });
        out
    }

    /// The mouse moves with the button down.
    pub fn drag_text(&mut self, pointer: i32, at: [f32; 2]) {
        let Some(picked) = self.selection.picked.as_deref_mut() else { return };
        let Some(Drag { from, waits, .. }) = picked.drag else { return };
        if !waits {
            return self.drag_to(at);
        }
        if (at[0] - from[0]).hypot(at[1] - from[1]) < STILL {
            return;
        }
        // To drag selected text somewhere is not possible yet, so this selects anew. When the page prevents it, the selection stays.
        picked.drag = None;
        let hit = self.hit_inside(from);
        if hit != NONE {
            self.ask_to_select(hit, Act::SelectText { pointer, at: from, button: 0, count: 1, shift: false });
        }
    }

    fn drag_to(&mut self, at: [f32; 2]) {
        let Some(spot) = self.spot_at(at) else { return };
        let Some(picked) = self.selection.picked.as_deref_mut() else { return };
        let by = picked.by;
        let Some(drag) = picked.drag.as_mut() else { return };
        drag.moved = true;
        let first = drag.first;
        let unit = self.unit_at(spot, by);
        let next = if self.is_before(unit[0], first[0]) {
            [first[1], unit[0]]
        } else {
            [first[0], if self.is_before(unit[1], first[1]) { first[1] } else { unit[1] }]
        };
        self.pick(next, by);
    }

    /// The button is up, or the pointer went away.
    pub fn release_text(&mut self, clicks: bool) {
        let drag = self.selection.picked.as_deref_mut().and_then(|p| p.drag.take());
        if clicks && drag.is_some_and(|d| d.waits) {
            self.clear_selection();
        }
    }

    pub fn clear_selection(&mut self) {
        if self.selection.picked.take().is_some() {
            self.selection.touch();
        }
    }

    /// In each frame: scrolls while the mouse is at the edge of a box, and selects what moves below it.
    pub fn follow_text(&mut self, now: f64) {
        if self.selection.changed {
            self.selection.changed = false;
            self.follow_page_caret();
            let root = self.public(self.root);
            self.push_event("selectionchange", root, "\"data\":null,\"inputType\":\"\"", Act::None);
        }
        let Some(drag) = self.selection.picked.as_deref_mut().and_then(|p| p.drag.as_mut()).filter(|d| d.moved) else { return };
        let time = (now - std::mem::replace(&mut drag.scrolled, now)).clamp(0.0, 100.0);
        let from = drag.first[0].node;
        let Some(at) = self.input.pointers.iter().find(|p| p.input.kind == PointerKind::Mouse && p.gesture == Gesture::Text).map(|p| p.input.at) else { return };
        let mut scrolls = !self.scroll.moved.is_empty();
        let mut node = if self.nodes[from as usize].layout.is_some() { from } else { self.nodes[from as usize].box_parent };
        while node != NONE {
            if self.is_scroller(node) && self.scroll_at_edge(node, at, (time / FRAME) as f32) {
                scrolls = true;
                break;
            }
            node = self.paint_parent(node);
        }
        if scrolls {
            self.drag_to(at);
        }
    }

    /// The further the mouse is behind the edge, the faster: in a frame as many pixels as it is away from the line where this
    /// begins, and one more, as in Chrome. But never more than a page.
    fn scroll_at_edge(&mut self, node: NodeId, at: [f32; 2], frames: f32) -> bool {
        let Some(p) = unmapped(&self.to_viewport(node), at) else { return false };
        let [top, _, _, left] = if node == self.root { [0.0; 4] } else { borders(&self.nodes[node as usize].style) };
        let port = self.port(node);
        let by: [f32; 2] = std::array::from_fn(|axis| {
            let (at, edge) = (p[axis] - [left, top][axis], EDGE.min(port[axis] / 2.0));
            let away = if at < edge { at - edge } else { (at - port[axis] + edge).max(0.0) };
            if away == 0.0 || !self.can_scroll(node, axis, away) { 0.0 } else { away.signum() * (away.abs() + 1.0).min(port[axis]) * frames }
        });
        let scroll = self.scroll_of(node);
        by != [0.0; 2] && self.scroll_to(node, [scroll[0] + by[0], scroll[1] + by[1]])
    }

    // ----------------------------------------------------------------- keys

    /// Copy and select all, when no text control has the focus.
    pub fn text_key(&mut self, node: NodeId, key: &crate::keys::Key) -> bool {
        if !key.is_command() {
            return false;
        }
        match &*key.key.to_ascii_lowercase() {
            "a" => self.push_event("selectstart", self.public(node), "", Act::SelectAll),
            "c" => {
                let from = self.picked_range().map_or(node, |[from, _]| self.element_of(from.node));
                self.push_event("copy", self.public(from), "", Act::Copy);
            }
            _ => return false,
        }
        true
    }

    /// All the text of the page, or of the dialog above it.
    pub fn select_page(&mut self) {
        self.update();
        let node = self.modal_node().unwrap_or(self.root);
        if node == NONE {
            return;
        }
        if let Some(ends) = self.ends_of(node) {
            self.pick(ends, Unit::Letter);
        }
    }

    /// The start and the end of all text of `node` that can be selected.
    fn ends_of(&self, node: NodeId) -> Option<[Spot; 2]> {
        let end = Spot { node, at: self.nodes[node as usize].children.len() };
        let mut ends: Option<[NodeId; 2]> = None;
        self.texts(Spot { node, at: 0 }, Some(end), |node, _, _| {
            if self.is_selectable(node) {
                ends = Some([ends.map_or(node, |[first, _]| first), node]);
            }
            true
        });
        let [first, last] = ends?;
        let length = self.nodes[last as usize].text.as_deref().map_or(0, str::len);
        Some([Spot { node: first, at: 0 }, Spot { node: last, at: length }])
    }

    pub fn copy_text(&mut self) {
        let text = self.selected_text();
        if !text.is_empty() {
            self.host.clipboard_set(&text);
        }
    }

    // ------------------------------------------------------------- its text

    /// The selected text as Chrome copies it. It comes from the nodes and not from the lines, so it has all that an ellipsis
    /// hides, and no hyphen where a line ends.
    pub fn selected_text(&mut self) -> String {
        self.update();
        let Some([from, to]) = self.picked_range() else { return String::new() };
        let mut copy = Copy::default();
        let mut last = (NONE, 0);
        self.walk(from, Some(to), |step| {
            match step {
                Step::Enter(node) if self.nodes[node as usize].kind == Kind::Text => {
                    let guess = if self.nodes[node as usize].box_parent == last.0 { last.1 + 1 } else { 0 };
                    let Some((block, item)) = self.item_of_text(node, guess) else { return true };
                    last = (block, item);
                    copy.started = true;
                    if self.is_selectable(node) {
                        let [start, end] = self.letters_between(node, block, item, from, to);
                        let text = self.lines_of(block).map_or("", |ifc| ifc.text_of(item));
                        let part = text.chars().skip(start as usize).take(end.saturating_sub(start) as usize);
                        copy.text(part, !self.nodes[node as usize].style.text.preserve);
                    }
                }
                Step::Enter(node) if self.is_br(node) => copy.line(),
                Step::Enter(node) => {
                    if self.follows_cell(node) {
                        copy.tab();
                    } else if self.has_lines(node) {
                        copy.enter();
                    }
                    if self.element(node).is_some_and(|e| e.tag == self.names.button || e.tag == self.names.fieldset) {
                        copy.object();
                    }
                }
                Step::Leave(node) if self.has_lines(node) => copy.leave(&*self.tag(node) == "p"),
                // Chrome counts the drawings and canvases for nothing.
                Step::Closed(node) if matches!(&*self.tag(node), "img" | "input" | "select" | "textarea" | "progress") => copy.object(),
                _ => {}
            }
            true
        });
        if self.nodes[to.node as usize].kind == Kind::Element && self.next_text(to).is_none() {
            // Behind the last text of the page there is nothing that a line break could part it from.
            copy.out.truncate(copy.text_end);
        }
        copy.out
    }

    /// The element stands on lines of its own.
    pub fn has_lines(&self, node: NodeId) -> bool {
        let slot = &self.nodes[node as usize];
        let is_body = slot.parent == self.root && &*self.tag(node) == "body";
        &*self.tag(node) == "tr" || slot.style.outer == Outer::Block && !slot.style.floats && !slot.style.layout.position.is_out_of_flow() && !is_body
    }

    /// A cell of a table with another one before it.
    fn follows_cell(&self, node: NodeId) -> bool {
        let is_cell = |node: NodeId| matches!(&*self.tag(node), "td" | "th");
        let parent = self.nodes[node as usize].parent;
        is_cell(node) && parent != NONE && self.nodes[parent as usize].children.iter().take_while(|n| **n != node).any(|n| is_cell(*n))
    }

    // ----------------------------------------------------------------- paint

    /// Before a paint: draws the blocks again whose selected letters changed.
    pub fn refresh_marks(&mut self) {
        if !std::mem::take(&mut self.selection.stale) {
            return;
        }
        let next = self.marks();
        let old = std::mem::take(&mut self.selection.marks);
        let changed = old.iter().filter(|(block, marks)| next.get(*block) != Some(*marks)).map(|(block, _)| *block);
        let new = next.keys().filter(|block| !old.contains_key(*block)).copied();
        for block in changed.chain(new).collect::<Vec<_>>() {
            self.redraw(block);
        }
        self.selection.marks = next;
        self.refresh_page_caret();
    }

    fn marks(&self) -> HashMap<NodeId, Rc<[Mark]>> {
        let Some([from, to]) = self.picked_range() else { return HashMap::new() };
        let mut out: HashMap<NodeId, Vec<Mark>> = HashMap::new();
        self.texts(from, Some(to), |node, block, item| {
            if self.is_selectable(node) {
                let [from, to] = self.letters_between(node, block, item, from, to);
                if from < to {
                    out.entry(block).or_default().push(Mark { item: item as u32, from, to });
                }
            }
            true
        });
        out.into_iter().map(|(block, mut marks)| {
            marks.sort_unstable_by_key(|m| m.item);
            (block, marks.into())
        }).collect()
    }

    pub fn marks_of(&self, block: NodeId) -> Option<Rc<[Mark]>> {
        self.selection.marks.get(&block).cloned()
    }

    /// Draws the background of the selected letters in one part of a block. `level` puts a height on the pixels of the screen.
    pub fn draw_marks(&mut self, item: u32, block: NodeId, index: usize, marks: &[Mark], style: &Style, level: impl Fn(f32) -> f32) {
        let Some(placed) = self.lines_of(block).and_then(|ifc| ifc.placed.get(index)).copied() else { return };
        let Ok(at) = marks.binary_search_by_key(&placed.item, |m| m.item) else { return };
        let mut spans = self.spans(&placed, marks[at].from, marks[at].to);
        // The end of a line is as wide as a space.
        let end = placed.end();
        if marks[at].from <= end && marks[at].to > end && self.ends_line(block, index) {
            let font = self.font_of(style);
            let (paragraph, space) = self.host.shape(&[run_of(" ", font, style)]);
            self.host.free_paragraph(paragraph);
            match spans.last_mut() {
                Some(last) if (last[1] - placed.width).abs() < 0.01 => last[1] += space,
                _ => spans.push([placed.width, placed.width + space]),
            }
        }
        let [top, bottom] = placed.line.map(level);
        for [from, to] in spans {
            self.host.draw_rect(item, [placed.x + from, top, to - from, bottom - top], COLOR);
        }
    }

    /// From where to where letters of an item stand in one of its parts, from the left of the part.
    fn spans(&mut self, placed: &Placed, from: u32, to: u32) -> Vec<[f32; 2]> {
        let start = placed.letters[0];
        let (from, to) = (from.max(start), to.min(placed.end()));
        if from < to { self.host.selection(placed.seg, from - start, to - start) } else { Vec::new() }
    }

    /// Nothing stands behind this part in its line.
    fn ends_line(&self, block: NodeId, index: usize) -> bool {
        let Some(ifc) = self.lines_of(block) else { return false };
        let placed = ifc.placed[index];
        if ifc.placed.get(index + 1).is_some_and(|next| next.line == placed.line) {
            return false;
        }
        let item = placed.item as usize;
        let next = ifc.items[item + 1..].iter().find(|i| !matches!(i, Item::Opening | Item::Closing));
        !matches!(next, Some(Item::Atom(_))) || (placed.letters[1] as usize) < ifc.text_of(item).chars().count()
    }

    /// A line ends in front of this letter, which is a space that does not show.
    fn ends_wrapped_line(&self, block: NodeId, item: usize, letter: u32) -> bool {
        let Some(ifc) = self.lines_of(block) else { return false };
        let is_end = |pair: &[Placed]| pair[0].item as usize == item && pair[0].letters[1] == letter && pair[0].line != pair[1].line;
        let hides = |next: &Placed| next.item as usize != item || next.letters[0] > letter;
        ifc.placed.windows(2).any(|pair| is_end(pair) && pair[0].width > 0.0 && hides(&pair[1]))
    }

    // ---------------------------------------------------------- the document

    /// A child came into `parent`, or goes from it.
    pub fn follow_child(&mut self, parent: NodeId, child: NodeId, at: usize, comes: bool) {
        if self.selection.picked.is_none() {
            return;
        }
        let mut touched = false;
        let inside: Vec<bool> = self.selection.spots().map(|s| s.node).collect::<Vec<_>>().into_iter().map(|n| !comes && self.is_inside(n, child)).collect();
        for (spot, inside) in self.selection.spots().zip(inside) {
            if inside {
                *spot = Spot { node: parent, at };
            } else if spot.node == parent && spot.at > at {
                spot.at = if comes { spot.at + 1 } else { spot.at - 1 };
            } else {
                continue;
            }
            touched = true;
        }
        if touched {
            self.selection.touch();
        }
    }

    /// The text of a node is another one.
    pub fn follow_text_change(&mut self, node: NodeId) {
        if self.selection.picked.is_none() {
            return;
        }
        let mut touched = false;
        for spot in self.selection.spots().filter(|s| s.node == node) {
            spot.at = 0;
            touched = true;
        }
        if touched {
            self.selection.touch();
        }
    }

    /// Nodes are gone. No place may hold their numbers.
    pub fn forget_spots(&mut self) {
        let nodes = &self.nodes;
        if self.selection.spots().any(|s| is_gone(nodes, s.node)) {
            self.clear_selection();
        }
    }

    /// The blocks have other items after a layout.
    pub fn refresh_selection(&mut self) {
        self.selection.stale = true;
    }

    // ------------------------------------------------------------ for scripts

    pub fn units_of_spot(&self, spot: Spot) -> [u32; 2] {
        let slot = &self.nodes[spot.node as usize];
        let at = slot.text.as_deref().filter(|_| slot.kind == Kind::Text).map_or(spot.at as u32, |text| utf16(text, spot.at));
        [slot.public, at]
    }

    pub fn spot_of_units(&self, [id, at]: [u32; 2]) -> Option<Spot> {
        let node = self.node_of(id);
        if node == NONE || self.root == NONE || !self.is_inside(node, self.root) {
            return None;
        }
        let slot = &self.nodes[node as usize];
        let at = match slot.kind {
            Kind::Text => slot.text.as_deref().map_or(0, |text| from_utf16(text, at)),
            Kind::Element => (at as usize).min(slot.children.len()),
            _ => 0,
        };
        Some(Spot { node, at })
    }

    /// Where the selection began and where it ends: a node and a place in it, in UTF-16 units or children.
    pub fn selection(&self) -> Option<[u32; 4]> {
        let picked = self.selection.picked.as_deref()?;
        let ([anchor, at], [head, to]) = (self.units_of_spot(picked.anchor), self.units_of_spot(picked.head));
        Some([anchor, at, head, to])
    }

    /// Nodes outside of the document take the selection away.
    pub fn set_page_selection(&mut self, [anchor, at, head, to]: [u32; 4]) {
        match (self.spot_of_units([anchor, at]), self.spot_of_units([head, to])) {
            (Some(anchor), Some(head)) => {
                self.pick([anchor, head], Unit::Letter);
                // A script takes over from the mouse.
                if let Some(picked) = self.selection.picked.as_deref_mut() {
                    picked.drag = None;
                }
            }
            _ => self.clear_selection(),
        }
    }

    /// The boxes of the text between two places in the viewport, line by line.
    pub fn text_rects(&mut self, [start, at, end, to]: [u32; 4]) -> Vec<[f32; 4]> {
        self.update();
        let (Some(from), Some(to)) = (self.spot_of_units([start, at]), self.spot_of_units([end, to])) else { return Vec::new() };
        let mut found = Vec::new();
        self.texts(from, Some(to), |node, block, item| {
            found.push((block, item as u32, self.letters_between(node, block, item, from, to)));
            true
        });
        let mut out = Vec::new();
        for (block, item, [from, to]) in found {
            let matrix = self.to_viewport(block);
            let scroll = self.scroll_of(block);
            let parts: Vec<Placed> = self.lines_of(block).map_or_else(Vec::new, |ifc| ifc.placed.iter().filter(|p| p.item == item).copied().collect());
            for placed in parts {
                for [left, right] in self.spans(&placed, from, to) {
                    let (x, y) = (placed.x - scroll[0], placed.baseline - scroll[1]);
                    out.push(crate::paint::bounds(&matrix, [x + left, y - placed.ascent, x + right, y + placed.descent]));
                }
            }
        }
        out
    }
}

impl Placed {
    /// The letter where the part ends. A part without a width is an empty line, and its only letter is the line break.
    pub fn end(&self) -> u32 {
        if self.width > 0.0 { self.letters[1] } else { self.letters[0] }
    }
}

/// Text on its way to the clipboard. The rules are those of Chrome.
#[derive(Default)]
struct Copy {
    out: String,
    /// The last letter. Nothing after a picture or a control, which stand for something that is no letter.
    last: Option<char>,
    /// Something is there already, maybe only a picture.
    any: bool,
    /// The walk was in a text, maybe behind its last letter.
    started: bool,
    /// The last letter is a space that goes away at the end of a line.
    loose: bool,
    /// Where the last text ends.
    text_end: usize,
}

impl Copy {
    fn text(&mut self, letters: impl Iterator<Item = char>, collapses: bool) {
        let before = self.out.len();
        self.out.extend(letters);
        if self.out.len() > before {
            self.last = self.out.chars().next_back();
            self.any = true;
            self.loose = collapses && self.last == Some(' ');
            self.text_end = self.out.len();
        }
    }
    fn push(&mut self, c: char) {
        if std::mem::take(&mut self.loose) {
            self.out.pop();
        }
        self.out.push(c);
        self.last = Some(c);
        self.any = true;
    }
    fn line(&mut self) {
        self.push('\n');
    }
    fn tab(&mut self) {
        if self.any && self.last != Some('\n') {
            self.push('\t');
        }
    }
    fn object(&mut self) {
        (self.last, self.any, self.loose) = (None, true, false);
    }
    fn enter(&mut self) {
        if (self.any || self.started) && self.last != Some('\n') {
            // A line break alone does not count: what follows without a text or a picture adds no other one.
            let any = self.any;
            self.line();
            self.any = any;
        }
    }
    fn leave(&mut self, is_paragraph: bool) {
        if !self.any {
            return;
        }
        if self.last != Some('\n') {
            self.line();
        }
        if is_paragraph {
            self.line();
        }
    }
}
