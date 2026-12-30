//! `counter()` and `counters()`: numbers that follow the order of the document.

use crate::dom::{Kind, NodeId, NONE};
use crate::engine::{Engine, DEEPEST};
use crate::lists;
use crate::style::Outer;
use crate::value::Tok;
use std::rc::Rc;

type Name = Rc<str>;

/// What a style says about counters.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Counters {
    pub reset: Vec<(Name, i32)>,
    pub increment: Vec<(Name, i32)>,
    pub set: Vec<(Name, i32)>,
    /// The `content`, if it has a counter.
    pub content: Vec<Part>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Part {
    Text(Rc<str>),
    /// The innermost counter of this name, or all of them with a text in between.
    Counter { name: Name, between: Option<Rc<str>>, look: Rc<str> },
}

/// Changes a part of a shared value and drops the value when nothing is left.
pub fn change(slot: &mut Option<Rc<Counters>>, edit: impl FnOnce(&mut Counters)) {
    let mut next = slot.as_deref().cloned().unwrap_or_default();
    edit(&mut next);
    *slot = (next != Counters::default()).then(|| Rc::new(next));
}

/// `name 2 other`, or `none`.
pub fn list(toks: &[Tok], default: i32) -> Option<Vec<(Name, i32)>> {
    let mut out: Vec<(Name, i32)> = Vec::new();
    for tok in toks {
        match tok {
            Tok::Ident(name) if &**name == "none" => {}
            Tok::Ident(name) => out.push((name.clone(), default)),
            Tok::Num(value) => out.last_mut()?.1 = *value as i32,
            _ => return None,
        }
    }
    Some(out)
}

/// The parts of a `content` with a counter, else nothing.
pub fn content(toks: &[Tok]) -> Vec<Part> {
    let mut out = Vec::new();
    for tok in toks.iter().take_while(|t| **t != Tok::Slash) {
        match tok {
            Tok::Str(text) => out.push(Part::Text(text.clone())),
            Tok::Func(name, args) if matches!(&**name, "counter" | "counters") => {
                let mut args = args.iter().filter(|t| **t != Tok::Comma);
                let Some(Tok::Ident(counter)) = args.next() else { continue };
                let between = if &**name == "counters" { args.next().and_then(|t| if let Tok::Str(text) = t { Some(text.clone()) } else { None }) } else { None };
                let look = args.next().and_then(|t| if let Tok::Ident(look) = t { Some(look.clone()) } else { None });
                out.push(Part::Counter { name: counter.clone(), between, look: look.unwrap_or_else(|| "decimal".into()) });
            }
            _ => {}
        }
    }
    if out.iter().any(|p| matches!(p, Part::Counter { .. })) { out } else { Vec::new() }
}

/// A number in a counter style. Those that are not here, or cannot show the number, use digits.
pub(crate) fn number(value: i32, look: &str) -> String {
    let letters = |first: u8| {
        let (mut rest, mut out) = (value, Vec::new());
        while rest > 0 {
            out.push(char::from(first + ((rest - 1) % 26) as u8));
            rest = (rest - 1) / 26;
        }
        out.iter().rev().collect::<String>()
    };
    let roman = || {
        const SIGNS: [(i32, &str); 13] = [
            (1000, "m"), (900, "cm"), (500, "d"), (400, "cd"), (100, "c"), (90, "xc"), (50, "l"), (40, "xl"), (10, "x"), (9, "ix"), (5, "v"), (4, "iv"), (1, "i"),
        ];
        let (mut rest, mut out) = (value, String::new());
        for (worth, sign) in SIGNS {
            while rest >= worth {
                out.push_str(sign);
                rest -= worth;
            }
        }
        out
    };
    match look {
        "none" => String::new(),
        "decimal-leading-zero" if (0..10).contains(&value) => format!("0{value}"),
        "lower-alpha" | "lower-latin" if value > 0 => letters(b'a'),
        "upper-alpha" | "upper-latin" if value > 0 => letters(b'A'),
        "lower-roman" if (1..4000).contains(&value) => roman(),
        "upper-roman" if (1..4000).contains(&value) => roman().to_ascii_uppercase(),
        _ => value.to_string(),
    }
}

/// A counter with the depth of the element that made it.
struct Live {
    name: Name,
    value: i32,
    depth: usize,
}

impl Engine {
    /// Writes the numbers into the pseudo elements. Runs before the boxes of a new layout are built.
    pub fn count(&mut self) {
        if self.uses_counters && self.root != NONE {
            self.count_in(self.root, 0, &mut Vec::new(), &mut lists::outermost());
        }
    }

    fn count_in(&mut self, node: NodeId, depth: usize, live: &mut Vec<Live>, items: &mut lists::Counting) {
        let slot = &self.nodes[node as usize];
        if slot.style.outer == Outer::None || depth > DEEPEST || !matches!(slot.kind, Kind::Element | Kind::Pseudo) {
            return;
        }
        if let Some(counters) = slot.style.counters.clone() {
            for (name, value) in &counters.reset {
                // A sibling can have made one already.
                match live.iter_mut().rev().find(|c| c.name == *name).filter(|c| c.depth == depth) {
                    Some(old) => old.value = *value,
                    None => live.push(Live { name: name.clone(), value: *value, depth }),
                }
            }
            for (list, adds) in [(&counters.increment, true), (&counters.set, false)] {
                for (name, value) in list {
                    match live.iter_mut().rev().find(|c| c.name == *name) {
                        Some(counter) => counter.value = if adds { counter.value.saturating_add(*value) } else { *value },
                        None => live.push(Live { name: name.clone(), value: *value, depth }),
                    }
                }
            }
            if slot.kind == Kind::Pseudo && !counters.content.is_empty() {
                self.write(node, &counters.content, live);
            }
        }
        if self.nodes[node as usize].kind != Kind::Element {
            return;
        }
        if self.nodes[node as usize].style.list_item {
            self.count_item(node, items);
        }
        let mut own = self.open_list(node);
        let items = own.as_mut().unwrap_or(items);
        let [before, after, _] = self.nodes[node as usize].pseudos;
        if before != NONE {
            self.count_in(before, depth + 1, live, items);
        }
        for index in 0..self.nodes[node as usize].children.len() {
            self.count_in(self.nodes[node as usize].children[index], depth + 1, live, items);
        }
        if after != NONE {
            self.count_in(after, depth + 1, live, items);
        }
        // What the children made ends here.
        live.retain(|c| c.depth <= depth);
    }

    fn write(&mut self, node: NodeId, parts: &[Part], live: &[Live]) {
        let mut out = String::new();
        for part in parts {
            match part {
                Part::Text(text) => out.push_str(text),
                Part::Counter { name, between, look } => {
                    let mut values = live.iter().filter(|c| c.name == *name).map(|c| number(c.value, look));
                    match between {
                        Some(between) if live.iter().any(|c| c.name == *name) => out.push_str(&values.collect::<Vec<_>>().join(between)),
                        _ => out.push_str(&values.next_back().unwrap_or_else(|| number(0, look))),
                    }
                }
            }
        }
        if self.nodes[node as usize].text.as_deref() != Some(&*out) {
            self.nodes[node as usize].text = Some(out.into());
            let parent = self.nodes[node as usize].parent;
            self.dirty_boxes(node);
            self.dirty_boxes(parent);
        }
    }
}
