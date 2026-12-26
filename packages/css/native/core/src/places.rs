//! Which rules match an element. Elements that the style sheet cannot tell apart share the answer.
//!
//! Such elements have the same place: the same tag, the same ids, classes, states and answers to attribute selectors, as
//! far as a rule asks for them, and a parent with the same place. A list of a thousand rows has a few places. The first
//! element of a place looks through all rules, and the second one writes down what it finds: the rules that match, and
//! the selectors that depend on more than the place, such as `:first-child`. Every element tests the latter by itself.
//!
//! A place is only right during one update of the styles: a change marks an element only when a rule can have another answer,
//! and other changes make another place too. So the numbers of the parents last for one update, `restyle_node` names the
//! element whose place counts, and all other calls look through the rules again.

use crate::dom::{match_simple, matches, matches_place, Element, NodeId, Tree, NONE};
use crate::engine::Engine;
use crate::quick::{QuickMap, QuickSet};
use crate::table::{reach, IndexedSelector, Reach, Selector};
use std::hash::{Hash, Hasher};
use std::rc::Rc;

/// Bytes of the places and their lists that the engine keeps. A page needs about 20 KB. When there is more, all of it goes:
/// numbers are never used again, so what elements still have of them is only a place that nobody else gets.
pub const LIMIT: usize = 1 << 20;
/// What an entry needs in its table and in the heap, besides the content of the lists.
const PLACE_BYTES: usize = 64;
const LIST_BYTES: usize = 128;

/// Layer, specificity and id of a rule that matches: the order of the cascade.
type Found = (u32, u32, u32);

/// Rule ids in cascade order, lowest priority first. The same rules are the same allocation, so the address is the key.
#[derive(Clone, Debug)]
pub struct RuleSet(Rc<[u32]>);

impl RuleSet {
    pub fn ids(&self) -> &[u32] {
        &self.0
    }
}
impl PartialEq for RuleSet {
    fn eq(&self, other: &RuleSet) -> bool {
        Rc::ptr_eq(&self.0, &other.0)
    }
}
impl Eq for RuleSet {}
impl Hash for RuleSet {
    fn hash<H: Hasher>(&self, state: &mut H) {
        Rc::as_ptr(&self.0).cast::<u32>().hash(state);
    }
}

struct Matched {
    sure: Box<[Found]>,
    /// Selectors that each element has to test.
    open: Box<[(Rc<Selector>, u32)]>,
    /// The rules when none of the open ones matches.
    rules: RuleSet,
}

/// The element that gets its style now.
struct Current {
    node: NodeId,
    place: u64,
    /// No element had this place before.
    fresh: bool,
}

#[derive(Default)]
pub struct Places {
    /// What a rule can see of an element, to the number of the place. Numbers are never used again.
    known: QuickMap<Box<[u32]>, u64>,
    last: u64,
    key: Vec<u32>,
    /// By place and pseudo element.
    matched: QuickMap<(u64, u8), Rc<Matched>>,
    /// Bytes of these two tables, about.
    held: usize,
    sets: QuickSet<Rc<[u32]>>,
    current: Option<Current>,
    /// Counts the updates of the styles.
    update: u32,
    /// Tests look through the rules also when a list is there, and compare.
    pub checked: bool,
}

impl Places {
    /// Everything can be different since the last update.
    pub(crate) fn next_update(&mut self) {
        self.update = self.update.checked_add(1).unwrap_or(1);
    }

    /// The number for `key`, and whether it is new.
    fn number(&mut self) -> (u64, bool) {
        if let Some(place) = self.known.get(&self.key[..]) {
            return (*place, false);
        }
        self.hold(PLACE_BYTES + std::mem::size_of_val(&self.key[..]));
        self.last += 1;
        self.known.insert(self.key[..].into(), self.last);
        (self.last, true)
    }

    /// Makes room for an entry with these bytes.
    fn hold(&mut self, bytes: usize) {
        if self.held + bytes > LIMIT {
            // New tables, because `clear` keeps the room of the old ones.
            (self.known, self.matched, self.held) = Default::default();
        }
        self.held += bytes;
    }

    fn set(&mut self, mut found: Vec<Found>) -> RuleSet {
        found.sort_unstable();
        // One rule can match through several of its selectors: the most specific one counts.
        let mut out: Vec<u32> = Vec::with_capacity(found.len());
        for (index, (_, _, rule)) in found.iter().enumerate() {
            if !found[index + 1..].iter().any(|(_, _, later)| later == rule) {
                out.push(*rule);
            }
        }
        if let Some(set) = self.sets.get(&out[..]) {
            return RuleSet(set.clone());
        }
        let set: Rc<[u32]> = out.into();
        self.sets.insert(set.clone());
        RuleSet(set)
    }

    /// Places that the engine knows.
    pub fn count(&self) -> usize {
        self.known.len()
    }

    pub fn set_count(&self) -> usize {
        self.sets.len()
    }

    /// Forgets the lists, for a change of what matches.
    pub fn forget_rules(&mut self) {
        // Only the places stay.
        self.held = self.known.keys().map(|key| PLACE_BYTES + std::mem::size_of_val(&key[..])).sum();
        self.matched.clear();
        self.sets.clear();
    }

    /// Forgets the places too, for another style sheet: it asks other questions.
    pub fn clear(&mut self) {
        (self.known, self.matched, self.held) = Default::default();
        self.sets.clear();
    }

    /// Bytes of the places and their lists, about.
    pub fn bytes(&self) -> usize {
        self.held
    }
}

impl Engine {
    /// The style of this element is computed now, so its place counts until `leave_place`.
    pub(crate) fn enter_place(&mut self, node: NodeId) {
        let above = self.place_below(self.nodes[node as usize].parent);
        let (place, fresh) = self.number_place(node, above, reach::SELF);
        self.places.current = Some(Current { node, place, fresh });
    }

    pub(crate) fn leave_place(&mut self) {
        self.places.current = None;
    }

    /// The place that the children of an element have as their parent. 0 is no parent.
    fn place_below(&mut self, node: NodeId) -> u64 {
        if node == NONE {
            return 0;
        }
        let slot = &self.nodes[node as usize];
        if slot.place_update == self.places.update {
            return slot.place_below;
        }
        let above = self.place_below(self.nodes[node as usize].parent);
        let (place, _) = self.number_place(node, above, reach::DESCENDANTS);
        let slot = &mut self.nodes[node as usize];
        (slot.place_below, slot.place_update) = (place, self.places.update);
        place
    }

    /// The place for rules with this reach. A class that only reaches siblings is no part of it.
    fn number_place(&mut self, node: NodeId, above: u64, wanted: u8) -> (u64, bool) {
        let mut key = std::mem::take(&mut self.places.key);
        key.clear();
        if let Some(element) = self.element(node) {
            let sheet = &self.sheet;
            let counts = |reach: Option<&Reach>| reach.is_some_and(|r| r.ever & wanted != 0);
            let id = if element.id != 0 && counts(sheet.id_reach.get(&element.id)) { element.id } else { 0 };
            key.extend([u32::from(wanted), above as u32, (above >> 32) as u32, element.tag, id, element.state & sheet.states_of[usize::from(wanted == reach::DESCENDANTS)], 0]);
            let start = key.len();
            key.extend(element.classes.iter().filter(|c| counts(sheet.class_reach.get(c))));
            key[start - 1] = (key.len() - start) as u32;
            for (name, _) in &element.attrs {
                if !counts(sheet.attr_reach.get(name)) {
                    continue;
                }
                let Some(questions) = sheet.attr_questions.get(name) else { continue };
                // The answers, not the value: `[href]` is the same for all links. Without a yes it is as if there was none.
                let start = key.len();
                key.push(*name);
                key.extend(questions.chunks(32).map(|part| {
                    let yes = |(bit, question)| u32::from(match_simple::<_, false>(self, question, node) == Some(true)) << bit;
                    part.iter().enumerate().map(yes).sum::<u32>()
                }));
                if key[start + 1..].iter().all(|word| *word == 0) {
                    key.truncate(start);
                }
            }
        }
        self.places.key = key;
        self.places.number()
    }

    /// The rules for an element (`pseudo` 0) or one of its pseudo elements.
    pub(crate) fn rules_of(&mut self, node: NodeId, pseudo: u8) -> RuleSet {
        let place = match &self.places.current {
            Some(c) if c.node == node && (!c.fresh || self.places.checked) => c.place,
            _ => {
                let found = self.look_through(node, pseudo);
                return self.places.set(found);
            }
        };
        let matched = match self.places.matched.get(&(place, pseudo)) {
            Some(matched) => matched.clone(),
            None => {
                let matched = Rc::new(self.match_place(node, pseudo));
                let lists = std::mem::size_of_val(&matched.sure[..]) + std::mem::size_of_val(&matched.open[..]);
                self.places.hold(LIST_BYTES + lists);
                self.places.matched.insert((place, pseudo), matched.clone());
                matched
            }
        };
        let mut more = matched.open.iter().filter(|(selector, rule)| self.fits(selector, *rule, node, pseudo)).peekable();
        let rules = if more.peek().is_none() {
            matched.rules.clone()
        } else {
            let more: Vec<Found> = more.map(|(selector, rule)| self.found(selector, *rule)).collect();
            self.places.set(matched.sure.iter().copied().chain(more).collect())
        };
        if self.places.checked {
            let found = self.look_through(node, pseudo);
            assert_eq!(rules, self.places.set(found), "the rules of the place are not those of node {node}, pseudo element {pseudo}");
        }
        rules
    }

    fn found(&self, selector: &Selector, rule: u32) -> Found {
        (self.sheet.rules[rule as usize].layer, selector.specificity, rule)
    }

    fn fits(&self, selector: &Selector, rule: u32, node: NodeId, pseudo: u8) -> bool {
        let container = self.sheet.rules[rule as usize].container;
        matches(self, selector, node, None) && (container == 0 || self.container_holds(container, node, pseudo))
    }

    /// Hands out the selectors that can match an element, without those of a `@media` that does not hold.
    fn candidates(&self, element: &Element, pseudo: u8, mut see: impl FnMut(&IndexedSelector)) {
        let buckets = &self.sheet.buckets[pseudo as usize];
        let mut look = |list: Option<&Vec<IndexedSelector>>| {
            for entry in list.into_iter().flatten() {
                if self.sheet.media_on[self.sheet.rules[entry.rule as usize].media as usize] {
                    see(entry);
                }
            }
        };
        if element.id != 0 {
            look(buckets.ids.get(&element.id));
        }
        for class in &element.classes {
            look(buckets.classes.get(class));
        }
        look(buckets.types.get(&element.tag));
        look(Some(&buckets.other));
    }

    fn look_through(&self, node: NodeId, pseudo: u8) -> Vec<Found> {
        let mut found = Vec::with_capacity(32);
        if let Some(element) = self.element(node) {
            self.candidates(element, pseudo, |entry| {
                if self.fits(&entry.selector, entry.rule, node, pseudo) {
                    found.push(self.found(&entry.selector, entry.rule));
                }
            });
        }
        found
    }

    fn match_place(&mut self, node: NodeId, pseudo: u8) -> Matched {
        let (mut sure, mut open) = (Vec::new(), Vec::new());
        if let Some(element) = self.element(node) {
            self.candidates(element, pseudo, |entry| {
                // The size of a container is not a part of the place.
                let depends = self.sheet.rules[entry.rule as usize].container != 0;
                match matches_place(self, &entry.selector, node) {
                    Some(false) => {}
                    Some(true) if !depends => sure.push(self.found(&entry.selector, entry.rule)),
                    _ => open.push((entry.selector.clone(), entry.rule)),
                }
            });
        }
        let rules = self.places.set(sure.clone());
        Matched { sure: sure.into(), open: open.into(), rules }
    }
}
