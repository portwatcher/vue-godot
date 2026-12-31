//! Elements with `contenteditable`: the focus, the caret and its moves, and the text that the system sees.
//!
//! The document belongs to JavaScript, so nothing in here changes it. `@vue-godot/dom` does the edits, and asks for the next
//! place in the text. The caret is the selection of the page with both ends at the same place.

use crate::dom::{Kind, NodeId, NONE};
use crate::engine::Engine;
use crate::host::TextInput;
use crate::input::{Act, Align};
use crate::layout::{Ifc, Item};
use crate::paint::{bounds, unmapped};
use crate::select::{before_letter, Spot};

const BLINK_MS: f64 = 530.0;
/// A selection that changes in this time after a key is the work of that key.
const TYPING_MS: f64 = 300.0;
/// Further to the side than any text.
const FAR: f32 = 1e6;
/// How far apart the points are in which Up and Down look for a line.
const PROBE: f32 = 4.0;
/// Stands before the text for the system: Backspace at the start of a paragraph has to find something.
const START: char = '\n';

pub struct Caret {
    /// The block that draws it, and its place in there.
    place: Option<(NodeId, [f32; 4])>,
    off: bool,
    blink_from: f64,
    /// When the user typed last.
    typed: f64,
    /// When a key last typed or moved the caret.
    used: f64,
    /// Characters before the caret that the screen keyboard knows.
    known: usize,
    /// The system composes text.
    composes: bool,
}

impl Default for Caret {
    fn default() -> Self {
        Self { place: None, off: false, blink_from: 0.0, typed: f64::NEG_INFINITY, used: f64::NEG_INFINITY, known: 0, composes: false }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    Letter,
    Word,
    Line,
    LineEdge,
    End,
}

/// What stands in an editable element, in the order of the document.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stop {
    Text(NodeId),
    Break(NodeId),
    /// A picture, a control, or a part that the user cannot edit.
    Closed(NodeId),
    /// The start or the end of a block.
    Edge(NodeId),
}

impl Engine {
    // ------------------------------------------------------------ elements

    fn edit_flag(&self, node: NodeId) -> Option<bool> {
        self.nodes[node as usize].element.as_ref()?;
        let value = self.attribute(node, "contenteditable")?;
        match &*value.to_ascii_lowercase() {
            "" | "true" | "plaintext-only" => Some(true),
            "false" => Some(false),
            _ => None,
        }
    }

    /// The outermost element that makes this node editable.
    pub fn edit_host_of(&self, node: NodeId) -> Option<NodeId> {
        let (mut host, mut up) = (None, node);
        while up != NONE {
            match self.edit_flag(up) {
                Some(true) => host = Some(up),
                Some(false) => break,
                None => {}
            }
            up = self.nodes[up as usize].parent;
        }
        host
    }

    pub fn is_edit_host(&self, node: NodeId) -> bool {
        node != NONE && self.edit_flag(node) == Some(true) && self.edit_host_of(node) == Some(node)
    }

    /// The editable element with the focus.
    pub fn edited_host(&self) -> Option<NodeId> {
        Some(self.input.focused).filter(|node| self.is_edit_host(*node))
    }

    /// The end of the selection that moves, when the user can type there.
    fn edit_spot(&self) -> Option<Spot> {
        let host = self.edited_host()?;
        self.head().filter(|spot| self.edit_host_of(spot.node) == Some(host))
    }

    // --------------------------------------------------------------- focus

    pub fn start_page_editing(&mut self, node: NodeId) {
        if !self.is_edit_host(node) {
            return;
        }
        if self.head().is_none_or(|spot| self.edit_host_of(spot.node) != Some(node)) {
            if let Some(first) = self.edge_of(node, false) {
                self.put_caret(first);
            }
        }
        self.caret.typed = f64::NEG_INFINITY;
        self.refresh_selection();
        self.paint_dirty = true;
        self.report_page_text(true);
    }

    pub fn stop_page_editing(&mut self, node: NodeId) {
        if self.is_edit_host(node) {
            self.compose(String::new(), 0);
            self.end_page_editing(node);
        }
    }

    pub fn end_page_editing(&mut self, node: NodeId) {
        if self.edit_flag(node) == Some(true) {
            self.refresh_selection();
            self.paint_dirty = true;
            self.host.text_input(&TextInput { active: false, restart: true, kind: 0, text: "", selection: [0; 2], caret: [0.0; 4] });
        }
    }

    /// A finger, or a press that only gave the focus, sets the caret.
    pub fn place_page_caret(&mut self, at: [f32; 2], count: u32) {
        let Some(spot) = self.spot_at(at) else { return };
        if self.edit_host_of(spot.node) != self.edited_host() {
            return;
        }
        if count < 2 {
            self.put_caret(spot);
        } else {
            self.pick_word(spot);
        }
        self.caret.typed = f64::NEG_INFINITY;
        self.report_page_text(true);
    }

    // --------------------------------------------------------------- typing

    /// A key that can move the caret.
    pub fn note_move(&mut self) {
        self.caret.used = self.input.now;
    }

    /// A key that types or deletes. The new place of the caret comes later, from the page.
    pub fn note_typing(&mut self, types: bool) {
        self.note_move();
        self.caret.typed = self.input.now;
        self.caret.known = if types { self.caret.known + 1 } else { self.caret.known.saturating_sub(1) };
    }

    /// UTF-16 units of the letter before the caret.
    pub fn units_before_caret(&mut self) -> usize {
        let Some(spot) = self.edit_spot() else { return 0 };
        let Some(before) = self.step_from(spot, Step::Letter, false, None) else { return 0 };
        if before.node != spot.node || self.nodes[spot.node as usize].kind != Kind::Text {
            return 0;
        }
        self.nodes[spot.node as usize].text.as_deref().and_then(|t| t.get(before.at..spot.at)).map_or(0, |t| t.encode_utf16().count())
    }

    /// The selection changed: the system learns the new place, and the page scrolls to it when a key did that.
    pub fn follow_page_caret(&mut self) {
        if self.edit_spot().is_none() {
            return;
        }
        let typed = self.input.now - self.caret.typed <= TYPING_MS;
        if self.input.now - self.caret.used <= TYPING_MS {
            self.reveal_page_caret();
        }
        self.report_page_text(!typed || self.caret.known == 0);
    }

    /// The system composes text (IME). The page shows it, so all of this is only told.
    pub fn compose_page(&mut self, node: NodeId, text: &str) {
        let was = std::mem::replace(&mut self.caret.composes, !text.is_empty());
        if text.is_empty() && !was {
            return;
        }
        self.note_move();
        self.caret.typed = self.input.now;
        let id = self.public(node);
        if !was {
            self.push_event("compositionstart", id, "\"data\":\"\",\"inputType\":\"\"", Act::None);
        }
        let kind = if text.is_empty() { "compositionend" } else { "compositionupdate" };
        self.push_event(kind, id, &Self::input_fields("insertCompositionText", text), Act::None);
    }

    fn reveal_page_caret(&mut self) {
        self.update();
        let Some((block, rect)) = self.edit_spot().and_then(|spot| self.caret_at(spot)) else { return };
        let rect = bounds(&self.to_viewport(block), [rect[0], rect[1], rect[0] + rect[2], rect[1] + rect[3]]);
        let from = if self.is_scroller(block) { block } else { self.scroller_of(block) };
        self.scroll_rect_into_view(rect, from, [Align::Nearest; 2], false);
    }

    /// Tells the system the paragraph, the kind of keyboard and the place of the caret.
    fn report_page_text(&mut self, restart: bool) {
        self.update();
        let Some(spot) = self.edit_spot() else { return };
        let caret = self.page_caret().unwrap_or_default();
        if !restart {
            self.host.text_input(&TextInput { active: true, restart: false, kind: 1, text: "", selection: [0; 2], caret });
            return;
        }
        let [before, after] = self.paragraph_around(spot);
        let text = format!("{START}{before}{after}");
        self.caret.known = before.chars().count() + 1;
        let at = self.caret.known as u32;
        self.host.text_input(&TextInput { active: true, restart: true, kind: 1, text: &text, selection: [at; 2], caret });
    }

    fn paragraph_around(&self, spot: Spot) -> [String; 2] {
        let mut out = [String::new(), String::new()];
        let Some(host) = self.edit_host_of(spot.node) else { return out };
        let stops = self.stops_in(host);
        let at = self.stop_index(&stops, spot);
        let text = |node: NodeId| self.nodes[node as usize].text.as_deref().unwrap_or_default();
        for stop in stops[..at].iter().rev() {
            match *stop {
                Stop::Text(node) => out[0].insert_str(0, text(node)),
                _ => break,
            }
        }
        for stop in &stops[at..] {
            match *stop {
                Stop::Text(node) if node == spot.node => {
                    out[0].push_str(text(node).get(..spot.at).unwrap_or_default());
                    out[1].push_str(text(node).get(spot.at..).unwrap_or_default());
                }
                Stop::Text(node) => out[1].push_str(text(node)),
                _ => break,
            }
        }
        out
    }

    // --------------------------------------------------------------- places

    /// The caret of an editable element in the viewport.
    pub fn page_caret(&mut self) -> Option<[f32; 4]> {
        let spot = self.edit_spot()?;
        self.caret_rect_at(spot)
    }

    pub fn caret_rect_at(&mut self, spot: Spot) -> Option<[f32; 4]> {
        self.update();
        let (block, [x, y, w, h]) = self.caret_at(spot)?;
        let scroll = self.scroll_of(block);
        let (x, y) = (x - scroll[0], y - scroll[1]);
        Some(bounds(&self.to_viewport(block), [x, y, x + w, y + h]))
    }

    /// The block that shows a place, and where the caret stands in its border box.
    fn caret_at(&mut self, spot: Spot) -> Option<(NodeId, [f32; 4])> {
        if self.nodes[spot.node as usize].kind == Kind::Text {
            if let Some(found) = self.caret_in_text(spot) {
                return Some(found);
            }
            let parent = self.nodes[spot.node as usize].parent;
            if parent == NONE {
                return None;
            }
            let at = self.index_in(parent, spot.node);
            return self.caret_beside(parent, at, spot.node);
        }
        self.caret_beside(spot.node, spot.at, NONE)
    }

    fn caret_in_text(&mut self, spot: Spot) -> Option<(NodeId, [f32; 4])> {
        let (block, item) = self.item_of_text(spot.node, 0)?;
        let ifc = self.lines_of(block)?;
        let letters = self.letters_of(ifc, item);
        let letter = letters.partition_point(|l| l[0] < spot.at) as u32;
        let own = ifc.placed.iter().filter(|p| p.item as usize == item);
        let placed = own.clone().rfind(|p| p.letters[0] <= letter).or_else(|| own.clone().next()).copied()?;
        let inside = letter.clamp(placed.letters[0], placed.end()) - placed.letters[0];
        let x = if inside == 0 || placed.seg == 0 { 0.0 } else { self.host.caret_x(placed.seg, inside) };
        Some((block, [placed.x + x, placed.baseline - placed.ascent, 1.0, placed.ascent + placed.descent]))
    }

    /// Between two children. `skip` is one of them that does not show.
    fn caret_beside(&mut self, parent: NodeId, at: usize, skip: NodeId) -> Option<(NodeId, [f32; 4])> {
        let children = self.nodes[parent as usize].children.clone();
        let at = at.min(children.len());
        for &next in children[at..].iter().filter(|n| **n != skip) {
            if let Some(found) = self.caret_edge(next, false) {
                return Some(found);
            }
        }
        for &before in children[..at].iter().rev().filter(|n| **n != skip) {
            if let Some(found) = self.caret_edge(before, true) {
                return Some(found);
            }
        }
        let mut block = parent;
        while block != NONE && self.nodes[block as usize].layout.is_none() {
            block = self.nodes[block as usize].parent;
        }
        (block != NONE).then(|| (block, self.empty_line(block, 0)))
    }

    /// In front of a node, or behind it.
    fn caret_edge(&mut self, node: NodeId, behind: bool) -> Option<(NodeId, [f32; 4])> {
        let slot = &self.nodes[node as usize];
        match slot.kind {
            Kind::Text => {
                let at = if behind { slot.text.as_deref().map_or(0, str::len) } else { 0 };
                self.caret_in_text(Spot { node, at })
            }
            Kind::Element if self.is_br(node) => self.caret_at_break(node, behind),
            Kind::Element if self.is_object(node) || self.edit_flag(node) == Some(false) => {
                let [left, top, width, height] = self.rect(node)?;
                let mut block = slot.box_parent;
                while block != NONE && self.nodes[block as usize].layout.is_none() {
                    block = self.nodes[block as usize].parent;
                }
                if block == NONE {
                    return None;
                }
                let [x, y] = unmapped(&self.to_viewport(block), [if behind { left + width } else { left }, top])?;
                let scroll = self.scroll_of(block);
                Some((block, [x + scroll[0], y + scroll[1], 1.0, height]))
            }
            Kind::Element if slot.style.outer != crate::style::Outer::None => {
                let at = if behind { slot.children.len() } else { 0 };
                self.caret_beside(node, at, NONE)
            }
            _ => None,
        }
    }

    fn caret_at_break(&mut self, node: NodeId, behind: bool) -> Option<(NodeId, [f32; 4])> {
        let mut block = self.nodes[node as usize].box_parent;
        if block == NONE || self.nodes[block as usize].layout.is_none() {
            block = self.nodes[node as usize].parent;
            while block != NONE && self.nodes[block as usize].layout.is_none() {
                block = self.nodes[block as usize].parent;
            }
        }
        if block == NONE {
            return None;
        }
        let number = self.breaks_before(block, node);
        let Some(ifc) = self.lines_of(block) else { return Some((block, self.empty_line(block, 0))) };
        let is_break = |(_, item): &(usize, &Item)| **item == Item::Break;
        let Some(mut item) = ifc.items.iter().enumerate().filter(is_break).nth(number).map(|(i, _)| i) else {
            return Some((block, self.empty_line(block, 0)));
        };
        if behind {
            item += 1;
        }
        // What stands beside the place in the same line.
        let near = if behind { ifc.items[item..].iter().find(is_thing) } else { ifc.items[..item].iter().rev().find(is_thing) };
        match near {
            Some(&Item::Text(text)) if self.nodes[text as usize].kind == Kind::Text => self.caret_edge(text, !behind),
            Some(&Item::Atom(atom)) if self.nodes[atom as usize].kind == Kind::Element => self.caret_edge(atom, !behind),
            _ => Some((block, self.empty_line(block, item))),
        }
    }

    /// The breaks in a block before this one.
    fn breaks_before(&self, block: NodeId, until: NodeId) -> usize {
        fn count(engine: &Engine, node: NodeId, until: NodeId, out: &mut usize) -> bool {
            for &child in &engine.nodes[node as usize].children {
                if child == until {
                    return true;
                }
                if engine.is_br(child) {
                    *out += 1;
                } else if engine.nodes[child as usize].layout.is_none() && count(engine, child, until, out) {
                    return true;
                }
            }
            false
        }
        let mut out = 0;
        count(self, self.element_of(block), until, &mut out);
        out
    }

    /// The caret in a line without a text, in front of this item of the block.
    fn empty_line(&mut self, block: NodeId, item: usize) -> [f32; 4] {
        let style = self.nodes[block as usize].style.clone();
        let (above, below, ascent, descent) = self.text_extent(&style);
        let [left, top, width, _] = self.content_box(block);
        let (mut breaks, mut from) = (0, None);
        if let Some(ifc) = self.lines_of(block) {
            for (index, thing) in ifc.items[..item.min(ifc.items.len())].iter().enumerate().rev() {
                from = self.bottom_of(ifc, index, thing);
                if from.is_some() {
                    break;
                }
                breaks += usize::from(*thing == Item::Break);
            }
        }
        let lines = if from.is_some() { breaks.saturating_sub(1) } else { breaks };
        let y = from.unwrap_or(top) + lines as f32 * (above + below) + above - ascent;
        let x = left + style.text.align.shift(width - 1.0);
        [x, y, 1.0, ascent + descent]
    }

    fn bottom_of(&self, ifc: &Ifc, index: usize, item: &Item) -> Option<f32> {
        match *item {
            Item::Text(_) => ifc.placed.iter().filter(|p| p.item as usize == index).map(|p| p.line[1]).reduce(f32::max),
            Item::Atom(atom) => self.nodes[atom as usize].layout.as_deref().map(|l| l.layout.location.y + l.layout.size.height),
            _ => None,
        }
    }

    // ----------------------------------------------------------------- steps

    fn stops_in(&self, host: NodeId) -> Vec<Stop> {
        fn collect(engine: &Engine, node: NodeId, out: &mut Vec<Stop>) {
            for &child in &engine.nodes[node as usize].children {
                let slot = &engine.nodes[child as usize];
                match slot.kind {
                    Kind::Text => out.push(Stop::Text(child)),
                    Kind::Element if slot.style.outer == crate::style::Outer::None => {}
                    Kind::Element if engine.is_br(child) => out.push(Stop::Break(child)),
                    Kind::Element => {
                        let block = engine.has_lines(child);
                        if block {
                            out.push(Stop::Edge(child));
                        }
                        if engine.is_object(child) || engine.edit_flag(child) == Some(false) {
                            out.push(Stop::Closed(child));
                        } else {
                            collect(engine, child, out);
                        }
                        if block {
                            out.push(Stop::Edge(child));
                        }
                    }
                    _ => {}
                }
            }
        }
        let mut out = Vec::new();
        collect(self, host, &mut out);
        out
    }

    /// The first stop that is not before a place.
    fn stop_index(&self, stops: &[Stop], spot: Spot) -> usize {
        if let Some(own) = stops.iter().position(|s| *s == Stop::Text(spot.node)) {
            return own;
        }
        let mut open = Vec::new();
        stops.iter().position(|stop| {
            let (Stop::Text(node) | Stop::Break(node) | Stop::Closed(node) | Stop::Edge(node)) = *stop;
            let Some([front, back]) = self.beside(node) else { return false };
            let ends = matches!(stop, Stop::Edge(_)) && open.last() == Some(&node);
            if ends {
                open.pop();
                // The end of a block is behind all that is in it.
                return self.is_before(spot, back);
            }
            if matches!(stop, Stop::Edge(_)) {
                open.push(node);
            }
            !self.is_before(front, spot)
        }).unwrap_or(stops.len())
    }

    /// The places between the letters of a text, as bytes. Letters of several characters stay whole.
    fn places_in(&mut self, node: NodeId, words: bool) -> Vec<usize> {
        let Some((block, item)) = self.item_of_text(node, 0) else { return Vec::new() };
        let Some(ifc) = self.lines_of(block) else { return Vec::new() };
        let (letters, text) = (self.letters_of(ifc, item), ifc.text_of(item).to_string());
        if letters.is_empty() {
            return Vec::new();
        }
        let mut ends = if words { self.words(&text) } else { self.host.breaks(&text, false) };
        ends.insert(0, 0);
        ends.push(letters.len() as u32);
        ends.dedup();
        ends.into_iter().map(|end| before_letter(&letters, end as usize)).collect()
    }

    /// The first or the last place in an element.
    fn edge_of(&self, node: NodeId, last: bool) -> Option<Spot> {
        let stops = self.stops_in(node);
        let mut near = if last { stops.len() } else { 0 };
        while let Some(Stop::Edge(_)) = if last { near.checked_sub(1).and_then(|i| stops.get(i)) } else { stops.get(near) } {
            near = if last { near - 1 } else { near + 1 };
        }
        let stop = if last { near.checked_sub(1).and_then(|i| stops.get(i)) } else { stops.get(near) };
        match stop {
            Some(Stop::Text(text)) => Some(Spot { node: *text, at: if last { self.nodes[*text as usize].text.as_deref().map_or(0, str::len) } else { 0 } }),
            Some(Stop::Break(it)) => self.beside(*it).map(|b| b[0]),
            Some(Stop::Closed(it)) => self.beside(*it).map(|b| b[usize::from(last)]),
            _ => Some(self.deepest(node)),
        }
    }

    /// The start of the first block in a block that has no text.
    fn deepest(&self, node: NodeId) -> Spot {
        let inner = self.nodes[node as usize].children.iter().find(|n| self.nodes[**n as usize].kind == Kind::Element && !self.is_object(**n) && !self.is_br(**n));
        inner.map_or(Spot { node, at: 0 }, |inner| self.deepest(*inner))
    }

    /// The place that a key moves to from another one. `goal` is the column that Up and Down keep, in the viewport.
    pub fn step_from(&mut self, from: Spot, step: Step, forward: bool, goal: Option<f32>) -> Option<Spot> {
        self.update();
        let host = self.edit_host_of(from.node).unwrap_or(self.root);
        match step {
            Step::Letter => self.step_letter(host, from, forward),
            Step::Word => self.step_word(host, from, forward),
            // As in Chrome, the first line goes to its start and the last one to its end.
            Step::Line => self.step_page_line(host, from, forward, goal).or_else(|| self.step_from(from, Step::LineEdge, forward, None)),
            Step::LineEdge => {
                let (block, rect) = self.caret_at(from)?;
                let at = [if forward { FAR } else { -FAR }, rect[1] + rect[3] / 2.0];
                self.spot_in_lines(block, at).or(Some(from))
            }
            Step::End => self.edge_of(host, forward),
        }
    }

    fn step_letter(&mut self, host: NodeId, from: Spot, forward: bool) -> Option<Spot> {
        let stops = self.stops_in(host);
        let at = self.stop_index(&stops, from);
        if stops.get(at) == Some(&Stop::Text(from.node)) {
            let places = self.places_in(from.node, false);
            let next = if forward { places.into_iter().find(|p| *p > from.at) } else { places.into_iter().rev().find(|p| *p < from.at) };
            if let Some(next) = next {
                return Some(Spot { node: from.node, at: next });
            }
        }
        let own = usize::from(forward && stops.get(at) == Some(&Stop::Text(from.node)));
        let rest: Vec<Stop> = if forward { stops[(at + own).min(stops.len())..].to_vec() } else { stops[..at].iter().rev().copied().collect() };
        let mut crossed = false;
        let mut empty = None;
        for (index, stop) in rest.iter().enumerate() {
            match *stop {
                Stop::Edge(block) => {
                    // A block without anything in it is a place too.
                    if crossed && empty == Some(block) && self.nodes[block as usize].children.is_empty() {
                        return Some(Spot { node: block, at: 0 });
                    }
                    crossed = true;
                    empty = Some(block);
                    continue;
                }
                Stop::Text(node) => {
                    let places = self.places_in(node, false);
                    let (first, second) = if forward { (places.first(), places.get(1)) } else { (places.last(), places.iter().rev().nth(1)) };
                    if let Some(at) = if crossed { first } else { second } {
                        return Some(Spot { node, at: *at });
                    }
                }
                Stop::Break(node) => {
                    let [front, back] = self.beside(node)?;
                    if crossed || !forward {
                        return Some(front);
                    }
                    // The last break of a block makes no line.
                    if !matches!(rest.get(index + 1), None | Some(Stop::Edge(_))) {
                        return Some(back);
                    }
                }
                Stop::Closed(node) => {
                    let [front, back] = self.beside(node)?;
                    return Some(if crossed == forward { front } else { back });
                }
            }
            empty = None;
        }
        None
    }

    fn step_word(&mut self, host: NodeId, from: Spot, forward: bool) -> Option<Spot> {
        let mut spot = from;
        for _ in 0..2 {
            if self.nodes[spot.node as usize].kind == Kind::Text {
                let (block, item) = self.item_of_text(spot.node, 0)?;
                let ifc = self.lines_of(block)?;
                let (letters, text) = (self.letters_of(ifc, item), ifc.text_of(item).to_string());
                let words = self.words(&text);
                let place = letters.partition_point(|l| l[0] < spot.at) as u32;
                let next = if forward {
                    words.chunks_exact(2).map(|w| w[1]).find(|end| *end > place)
                } else {
                    words.chunks_exact(2).rev().map(|w| w[0]).find(|start| *start < place)
                };
                let edge = if forward { letters.len() as u32 } else { 0 };
                if let Some(next) = next.or((place != edge).then_some(edge)) {
                    return Some(Spot { node: spot.node, at: before_letter(&letters, next as usize) });
                }
            }
            let next = self.step_letter(host, spot, forward)?;
            if next.node != spot.node && self.nodes[next.node as usize].kind != Kind::Text {
                return Some(next);
            }
            spot = next;
        }
        Some(spot)
    }

    fn step_page_line(&mut self, host: NodeId, from: Spot, down: bool, goal: Option<f32>) -> Option<Spot> {
        let rect = self.caret_rect_at(from)?;
        let [_, top, _, height] = self.rect(host)?;
        let x = goal.unwrap_or(rect[0]);
        let middle = rect[1] + rect[3] / 2.0;
        let scroll = self.scroll_of(host);
        let (start, end) = (top - scroll[1], top - scroll[1] + self.content_extent(host)[1].max(height));
        let mut y = if down { rect[1] + rect[3] + 1.0 } else { rect[1] - 1.0 };
        while y > start - PROBE && y < end + PROBE {
            let point = self.point_in_box([x, y], &self.to_viewport(host), host)?;
            let spot = self.spot_in(host, point);
            if self.edit_host_of(spot.node) == Some(host) || host == self.root {
                if let Some(found) = self.caret_rect_at(spot) {
                    let other = found[1] + found[3] / 2.0;
                    let far = rect[3].min(found[3]) / 2.0;
                    if if down { other - middle >= far } else { middle - other >= far } {
                        return Some(self.empty_line_between(host, [middle, other], far).unwrap_or(spot));
                    }
                }
            }
            y += if down { PROBE } else { -PROBE };
        }
        None
    }

    /// The place in the first line on the way from one height to another that has only a break. No point leads there.
    fn empty_line_between(&mut self, host: NodeId, [from, to]: [f32; 2], far: f32) -> Option<Spot> {
        let mut found: Option<(f32, Spot)> = None;
        for stop in self.stops_in(host) {
            let Stop::Break(node) = stop else { continue };
            let Some([spot, _]) = self.beside(node) else { continue };
            let Some(rect) = self.caret_rect_at(spot) else { continue };
            let way = (rect[1] + rect[3] / 2.0 - from) * (to - from).signum();
            if way >= far && way <= (to - from).abs() - far && found.is_none_or(|(least, _)| way < least) {
                found = Some((way, spot));
            }
        }
        found.map(|(_, spot)| spot)
    }

    // ----------------------------------------------------------------- paint

    /// Before a paint, when something moved: draws the blocks again that lose or get the caret.
    pub fn refresh_page_caret(&mut self) {
        let shows = self.edit_spot().filter(|_| !self.has_selection());
        let next = shows.and_then(|spot| self.caret_at(spot));
        if next == self.caret.place {
            return;
        }
        for (block, _) in self.caret.place.into_iter().chain(next) {
            if self.nodes.get(block as usize).is_some_and(|n| n.layout.is_some()) {
                self.redraw(block);
            }
        }
        self.caret.place = next;
        self.caret.off = false;
        self.caret.blink_from = self.input.now;
    }

    pub fn blink_page_caret(&mut self) {
        let Some((block, _)) = self.caret.place else { return };
        let off = ((self.input.now - self.caret.blink_from) / BLINK_MS) as i64 % 2 != 0;
        if std::mem::replace(&mut self.caret.off, off) != off && self.nodes[block as usize].layout.is_some() {
            self.redraw(block);
        }
    }

    pub fn draw_page_caret(&mut self, node: NodeId, item: u32) {
        let Some((_, rect)) = self.caret.place.filter(|(block, _)| *block == node && !self.caret.off) else { return };
        let owner = self.head().map_or(node, |spot| self.element_of(spot.node));
        let text = &self.nodes[owner as usize].style.text;
        let color = text.caret.unwrap_or(text.color).clamped();
        self.host.draw_rect(item, rect, color);
    }
}

/// Something that stands in a line, or the end of the line.
fn is_thing(item: &&Item) -> bool {
    !matches!(item, Item::Opening | Item::Closing)
}
