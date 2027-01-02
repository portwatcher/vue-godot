//! `visibility` and `pointer-events` of an element reach everything in it. A page sets them where it is covered or moves, above
//! thousands of elements. Those get their style with another value in it, without a look at their rules, and boxes that show
//! nothing stay as they were painted until they show again.

use std::collections::HashSet;
use std::rc::Rc;

use crate::dom::{NodeId, NONE};
use crate::engine::{flag, Engine};
use crate::quick::QuickMap;
use crate::style::{own, Style, Text};

/// What the change of an element asks of the elements in it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Ask {
    /// A new style for those that are marked.
    Marked,
    /// The `visibility` and the `pointer-events` of the parent. Nothing else of what they inherit changed.
    Handed,
    /// A new style for all.
    All,
}

/// Styles that differ only in what a parent hands down, by the address of the one and the values of the other.
#[derive(Default)]
pub struct Handed {
    styles: QuickMap<(usize, bool, bool), (Rc<Style>, Rc<Style>)>,
    /// Elements that can show in a parent that does not.
    islands: HashSet<NodeId>,
    /// Boxes that do not show, around one that does.
    around: HashSet<NodeId>,
}

impl Handed {
    /// Enough to hide a page and to show it again with the same styles.
    const MOST: usize = 2048;

    pub fn forget(&mut self) {
        self.styles.clear();
    }

    /// `style` with the values of `parent`, except those that the element sets itself.
    fn style(&mut self, style: &Rc<Style>, parent: &Text) -> Rc<Style> {
        let pick = |bit: u8, mine: bool, theirs: bool| if style.own & bit != 0 { mine } else { theirs };
        let visible = pick(own::VISIBILITY, style.text.visible, parent.visible);
        let pointer_events = pick(own::POINTER_EVENTS, style.text.pointer_events, parent.pointer_events);
        let was = (style.text.visible, style.text.pointer_events);
        if was == (visible, pointer_events) {
            return style.clone();
        }
        let key = (Rc::as_ptr(style) as usize, visible, pointer_events);
        if let Some((_, next)) = self.styles.get(&key) {
            return next.clone();
        }
        if self.styles.len() >= Self::MOST {
            self.styles.clear();
        }
        let mut next = (**style).clone();
        (next.text.visible, next.text.pointer_events) = (visible, pointer_events);
        let next = Rc::new(next);
        // The map holds both, so nothing else gets their addresses.
        self.styles.insert(key, (style.clone(), next.clone()));
        self.styles.insert((Rc::as_ptr(&next) as usize, was.0, was.1), (next.clone(), style.clone()));
        next
    }
}

impl Engine {
    /// What the elements in `node` have to do after its style changed.
    pub(crate) fn ask_below(old: &Style, next: &Style) -> Ask {
        let blockifies = |s: &Style| matches!(s.layout.display, taffy::Display::Flex | taffy::Display::Grid);
        // `direction` is inherited like a text, but it is a part of the layout for Taffy.
        if old.layout.direction != next.layout.direction || old.vars != next.vars || blockifies(old) != blockifies(next) {
            return Ask::All;
        }
        if old.text == next.text {
            return Ask::Marked;
        }
        let same = Text { visible: next.text.visible, pointer_events: next.text.pointer_events, ..old.text.clone() };
        if same == next.text { Ask::Handed } else { Ask::All }
    }

    /// Gives a node what its parent hands down. Returns what the nodes in it have to do.
    pub(crate) fn hand_down(&mut self, node: NodeId, parent: &Rc<Style>) -> Ask {
        let slot = &self.nodes[node as usize];
        let old = slot.style.clone();
        let base = slot.effects.as_deref().map_or_else(|| old.clone(), |e| e.base.clone());
        let next = self.handed.style(&base, &parent.text);
        let moves = slot.effects.is_some() || next.motion.is_some();
        let next = if moves { self.move_to(node, next) } else { next };
        if Rc::ptr_eq(&old, &next) {
            return Ask::Marked;
        }
        self.nodes[node as usize].style = next.clone();
        self.note_island(node);
        if moves {
            self.changed(node, &old, &next);
        } else {
            self.changed_hands(node, &old, &next);
        }
        let ask = Self::ask_below(&old, &next);
        self.hand_to_parts(node, &next);
        ask
    }

    /// The boxes that belong to an element, but are not in the document.
    pub(crate) fn hand_to_parts(&mut self, node: NodeId, style: &Rc<Style>) {
        for index in 0..self.nodes[node as usize].layout.as_deref().map_or(0, |l| l.anonymous.len()) {
            let Some(child) = self.nodes[node as usize].layout.as_deref().map(|l| l.anonymous[index]) else { break };
            self.nodes[child as usize].style = self.handed.style(&self.nodes[child as usize].style, &style.text);
        }
        for pseudo in self.nodes[node as usize].pseudos {
            if pseudo != NONE {
                self.hand_down(pseudo, style);
            }
        }
        if let Some(marker) = self.marker_styles.get_mut(&node) {
            *marker = self.handed.style(marker, &style.text);
            self.redraw(node);
        }
    }

    /// `changed`, where only these two values can be different.
    fn changed_hands(&mut self, node: NodeId, old: &Rc<Style>, next: &Rc<Style>) {
        if old.text.visible == next.text.visible {
            // It looks as before.
            if let Some(painted) = self.nodes[node as usize].layout.as_deref_mut().and_then(|l| l.painted.as_deref_mut()) {
                painted.follow(old, next);
            }
            return;
        }
        self.redraw_drawing(node);
        self.refresh_selection();
        self.paint_dirty = true;
        self.sights.stir();
    }

    /// Remembers an element that can show in a parent that does not.
    pub(crate) fn note_island(&mut self, node: NodeId) {
        let style = &self.nodes[node as usize].style;
        if style.text.visible && style.own & own::VISIBILITY != 0 {
            self.handed.islands.insert(node);
        }
    }

    /// Before a paint: finds the boxes that do not show and have one in them that does.
    pub(crate) fn find_islands(&mut self) {
        let mut handed = std::mem::take(&mut self.handed);
        let nodes = &self.nodes;
        let sets = |node: NodeId| nodes[node as usize].flags & flag::LIVE != 0 && nodes[node as usize].style.own & own::VISIBILITY != 0;
        handed.islands.retain(|node| sets(*node) && nodes[*node as usize].style.text.visible);
        handed.around.clear();
        let hides = |node: NodeId| node != NONE && !nodes[node as usize].style.text.visible;
        // On its way to another value, `visibility` is not the one of the parent either.
        let alone = |node: &&NodeId| hides(nodes[**node as usize].parent) && !hides(**node);
        for &node in handed.islands.iter().chain(&self.moving).filter(alone) {
            let mut up = node;
            while up != NONE {
                if hides(up) && !handed.around.insert(up) {
                    break;
                }
                let around = self.paint_parent(up);
                up = if around == NONE { nodes[up as usize].parent } else { around };
            }
        }
        self.handed = handed;
    }

    /// Whether neither the box nor anything in it shows.
    pub(crate) fn is_blank(&self, node: NodeId) -> bool {
        !self.nodes[node as usize].style.text.visible && !self.handed.around.contains(&node)
    }
}
