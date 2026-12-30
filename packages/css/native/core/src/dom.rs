//! Elements and selector matching.

use crate::atoms::Atom;
use crate::table::{Selector, Simple};
use std::rc::Rc;

/// Bits of the element state word. Keep in step with `STATE_BITS` in `src/compiler/selectors.ts`.
pub mod state {
    pub const HOVER: u32 = 1 << 0;
    pub const ACTIVE: u32 = 1 << 1;
    pub const FOCUS: u32 = 1 << 2;
    pub const FOCUS_VISIBLE: u32 = 1 << 3;
    pub const FOCUS_WITHIN: u32 = 1 << 4;
    pub const DISABLED: u32 = 1 << 5;
    pub const CHECKED: u32 = 1 << 6;
    pub const INDETERMINATE: u32 = 1 << 7;
    pub const PLACEHOLDER_SHOWN: u32 = 1 << 8;
    pub const OPEN: u32 = 1 << 9;
    pub const INVALID: u32 = 1 << 10;
    pub const REQUIRED: u32 = 1 << 11;
    pub const READ_ONLY: u32 = 1 << 12;
    pub const MODAL: u32 = 1 << 13;
    pub const POPOVER_OPEN: u32 = 1 << 14;
    /// Script waits for a click on it. No selector asks for this, only a screen reader.
    pub const CLICKED_BY_SCRIPT: u32 = 1 << 15;
}

pub type NodeId = u32;
pub const NONE: NodeId = u32::MAX;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Element,
    Text,
    Comment,
    /// `::before` or `::after`.
    Pseudo,
    /// Wraps inline content next to block-level or flex items.
    Anonymous,
}

pub struct Element {
    pub tag: Atom,
    pub id: Atom,
    pub classes: Vec<Atom>,
    pub attrs: Vec<(Atom, Rc<str>)>,
    pub state: u32,
}

/// Read access that matching needs from the tree.
pub trait Tree {
    fn element(&self, node: NodeId) -> Option<&Element>;
    fn parent(&self, node: NodeId) -> NodeId;
    fn children(&self, node: NodeId) -> &[NodeId];
    fn is_text(&self, node: NodeId) -> bool;
    /// The nearest `lang` attribute.
    fn language(&self, node: NodeId) -> Option<&str>;
}

/// `zh` covers `zh-Hans` and `zh-CN`. `ranges` is lower case.
fn speaks(language: &str, ranges: &str) -> bool {
    let language = language.to_ascii_lowercase();
    ranges.split(',').any(|range| {
        language.strip_prefix(range.trim()).is_some_and(|rest| !language.is_empty() && !range.trim().is_empty() && (rest.is_empty() || rest.starts_with('-')))
    })
}

fn siblings<T: Tree>(tree: &T, node: NodeId) -> &[NodeId] {
    match tree.parent(node) {
        NONE => &[],
        parent => tree.children(parent),
    }
}

fn previous<T: Tree>(tree: &T, node: NodeId) -> Option<NodeId> {
    let list = siblings(tree, node);
    let at = list.iter().position(|n| *n == node)?;
    list[..at].iter().rev().copied().find(|n| tree.element(*n).is_some())
}

pub fn matches<T: Tree>(tree: &T, selector: &Selector, node: NodeId, scope: Option<NodeId>) -> bool {
    match_from::<T, false>(tree, selector, 0, node, scope) == Some(true)
}

/// The answer that holds for every element in the same place, see `places.rs`. `None` when it depends on more: on
/// siblings, on children or on the language.
pub fn matches_place<T: Tree>(tree: &T, selector: &Selector, node: NodeId) -> Option<bool> {
    match_from::<T, true>(tree, selector, 0, node, None)
}

/// Whether one of the answers is yes. `None` when nobody says yes, but somebody does not know, which only happens with `PLACE`.
fn any<const PLACE: bool>(answers: impl Iterator<Item = Option<bool>>) -> Option<bool> {
    let mut found = Some(false);
    for answer in answers {
        match answer {
            Some(true) => return answer,
            Some(false) => {}
            None if PLACE => found = None,
            None => {}
        }
    }
    found
}

/// With `PLACE`, `None` is the answer to everything that elements in the same place can have different.
fn match_from<T: Tree, const PLACE: bool>(tree: &T, selector: &Selector, at: usize, node: NodeId, scope: Option<NodeId>) -> Option<bool> {
    let compound = &selector.compounds[at];
    let last = at + 1 == selector.compounds.len();
    if last && scope.is_some() {
        return Some(scope == Some(node));
    }
    let mut sure = true;
    for simple in &compound.simples {
        match match_simple::<T, PLACE>(tree, simple, node) {
            Some(true) => {}
            Some(false) => return Some(false),
            None if PLACE => sure = false,
            None => return Some(false),
        }
    }
    let above = |node: NodeId| Some(tree.parent(node)).filter(|up| *up != NONE);
    let next = |other: NodeId| match_from::<T, PLACE>(tree, selector, at + 1, other, scope);
    let rest = match compound.combinator {
        _ if last => Some(true),
        1 => any::<PLACE>(std::iter::successors(above(node), |up| above(*up)).map(next)),
        2 => above(node).map_or(Some(false), next),
        3 | 4 if PLACE => None,
        3 => previous(tree, node).map_or(Some(false), next),
        4 => {
            let list = siblings(tree, node);
            let before = list.iter().position(|n| *n == node).unwrap_or(0);
            any::<PLACE>(list[..before].iter().rev().filter(|p| tree.element(**p).is_some()).map(|p| next(*p)))
        }
        _ => Some(false),
    };
    if sure || rest == Some(false) { rest } else { None }
}

/// Whether the place of an element answers this, see `places.rs`. What is not in this list is asked again for each element.
fn is_of_place(simple: &Simple) -> bool {
    use Simple::*;
    matches!(simple, Universal | Type(_) | Id(_) | Class(_) | Attr { .. } | State(_) | Is(_) | Not(_) | Root | Never | Dir(_))
}

#[inline(always)]
pub(crate) fn match_simple<T: Tree, const PLACE: bool>(tree: &T, simple: &Simple, node: NodeId) -> Option<bool> {
    if PLACE && !is_of_place(simple) {
        return None;
    }
    let Some(element) = tree.element(node) else { return Some(false) };
    let nth = |a: i32, b: i32, same_type: bool, from_end: bool| {
        let counts = |n: &&NodeId| tree.element(**n).is_some_and(|e| !same_type || e.tag == element.tag);
        let list = siblings(tree, node);
        let position = if list.is_empty() {
            1
        } else if from_end {
            list.iter().rev().filter(counts).position(|n| *n == node).map_or(0, |p| p as i32 + 1)
        } else {
            list.iter().filter(counts).position(|n| *n == node).map_or(0, |p| p as i32 + 1)
        };
        let (a, past) = (i64::from(a), i64::from(position) - i64::from(b));
        if a == 0 { past == 0 } else { past % a == 0 && past / a >= 0 }
    };
    let one_of = |list: &[Selector]| any::<PLACE>(list.iter().map(|s| match_from::<T, PLACE>(tree, s, 0, node, None)));
    Some(match simple {
        Simple::Universal => true,
        Simple::Type(tag) => element.tag == *tag,
        Simple::Id(id) => element.id == *id,
        Simple::Class(class) => element.classes.contains(class),
        Simple::State(bits) => element.state & bits != 0,
        Simple::Attr { name, op, ignore_case, value } => {
            let Some((_, actual)) = element.attrs.iter().find(|(n, _)| n == name) else { return Some(false) };
            if *ignore_case {
                match_attr(*op, &actual.to_lowercase(), &value.to_lowercase())
            } else {
                match_attr(*op, actual, value)
            }
        }
        Simple::Is(list) => return one_of(list),
        Simple::Not(list) => return one_of(list).map(|found| !found),
        Simple::Has(list) => list.iter().any(|s| {
            // `+` and `~` look at later siblings, the others at descendants.
            let first = s.compounds.len().checked_sub(2).map_or(0, |i| s.compounds[i].combinator);
            if matches!(first, 3 | 4) {
                let list = siblings(tree, node);
                let at = list.iter().position(|n| *n == node).map_or(list.len(), |i| i + 1);
                list[at..].iter().any(|n| matches(tree, s, *n, Some(node)) || any_below(tree, s, *n, node))
            } else {
                any_below(tree, s, node, node)
            }
        }),
        Simple::NthChild(a, b) => nth(*a, *b, false, false),
        Simple::NthLastChild(a, b) => nth(*a, *b, false, true),
        Simple::NthOfType(a, b) => nth(*a, *b, true, false),
        Simple::NthLastOfType(a, b) => nth(*a, *b, true, true),
        Simple::Root => tree.parent(node) == NONE,
        Simple::Empty => !tree.children(node).iter().any(|n| tree.element(*n).is_some() || tree.is_text(*n)),
        Simple::Never => false,
        Simple::Dir(dir) => &**dir == "ltr",
        Simple::Lang(ranges) => tree.language(node).is_some_and(|language| speaks(language, ranges)),
    })
}

fn any_below<T: Tree>(tree: &T, selector: &Selector, node: NodeId, scope: NodeId) -> bool {
    let mut open = vec![node];
    while let Some(node) = open.pop() {
        for &child in tree.children(node) {
            if tree.element(child).is_some() {
                if matches(tree, selector, child, Some(scope)) {
                    return true;
                }
                open.push(child);
            }
        }
    }
    false
}

fn match_attr(op: u8, actual: &str, value: &str) -> bool {
    match op {
        0 => true,
        1 => actual == value,
        2 => !value.is_empty() && actual.split_ascii_whitespace().any(|w| w == value),
        3 => actual == value || (actual.starts_with(value) && actual.as_bytes().get(value.len()) == Some(&b'-')),
        4 => !value.is_empty() && actual.starts_with(value),
        5 => !value.is_empty() && actual.ends_with(value),
        // `str::contains` prepares its search first, which takes far longer than to look through a list of classes.
        _ => !value.is_empty() && actual.as_bytes().windows(value.len()).any(|part| part == value.as_bytes()),
    }
}
