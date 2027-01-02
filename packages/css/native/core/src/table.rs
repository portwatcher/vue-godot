//! Reader of the compiler's binary rule table, and the rule index.

use crate::atoms::{Atom, Atoms};
use crate::style::Prop;
use crate::value::{has_var, tokenize, Toks};
use crate::quick::QuickMap;
use std::collections::HashMap;
use std::rc::Rc;

const VERSION: u32 = 1;

/// The element itself and the pseudo elements that a selector can name.
pub const PSEUDOS: usize = 14;

#[derive(Debug, Clone, PartialEq)]
pub enum Simple {
    Universal,
    Type(Atom),
    Id(Atom),
    Class(Atom),
    Attr { name: Atom, op: u8, ignore_case: bool, value: Rc<str> },
    State(u32),
    Is(Vec<Selector>),
    Not(Vec<Selector>),
    Has(Vec<Selector>),
    NthChild(i32, i32),
    NthLastChild(i32, i32),
    NthOfType(i32, i32),
    NthLastOfType(i32, i32),
    Root,
    Empty,
    Never,
    Dir(Rc<str>),
    Lang(Rc<str>),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Compound {
    /// Joins this compound to the next one (on its left): 0 none, 1 descendant, 2 child, 3 next, 4 later sibling.
    pub combinator: u8,
    pub simples: Vec<Simple>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Selector {
    pub pseudo: u8,
    pub specificity: u32,
    pub compounds: Vec<Compound>,
}

#[derive(Debug, Clone)]
pub struct Decl {
    pub prop: Prop,
    /// Set when `prop` is a custom property.
    pub name: Atom,
    pub value: Toks,
    pub has_var: bool,
    pub important: bool,
}

pub struct Rule {
    /// 0 for the user-agent sheet, layer order + 1 for author rules.
    pub layer: u32,
    pub media: u16,
    /// Index into `Sheet::containers`. 0 is no condition.
    pub container: u16,
    pub decls: Rc<[Decl]>,
    pub has_important: bool,
    pub has_content: bool,
}

pub struct IndexedSelector {
    pub rule: u32,
    pub selector: Rc<Selector>,
}

#[derive(Default)]
pub struct Buckets {
    pub ids: QuickMap<Atom, Vec<IndexedSelector>>,
    pub classes: QuickMap<Atom, Vec<IndexedSelector>>,
    pub types: QuickMap<Atom, Vec<IndexedSelector>>,
    pub other: Vec<IndexedSelector>,
}

pub struct Registered {
    pub inherits: bool,
    pub initial: Option<Toks>,
}

pub struct Keyframe {
    pub offset: f32,
    pub decls: Rc<[Decl]>,
}

/// What a change of a class, attribute or state can restyle.
pub mod reach {
    pub const SELF: u8 = 1;
    pub const DESCENDANTS: u8 = 2;
    /// All later siblings, with what is in them.
    pub const SIBLINGS: u8 = 4;
    pub const ANCESTORS: u8 = 8;
    /// Siblings of the element and of what is above it, also the earlier ones: `:has(+ x)`.
    pub const EARLIER: u8 = 16;
    /// The next element, with what is in it.
    pub const NEXT: u8 = 32;
    /// These can be a whole page, so the sheet knows of which elements they are true: `Reach::asked`.
    pub const WIDE: u8 = DESCENDANTS | SIBLINGS | NEXT;
}

/// What a change of one class, id, attribute or state can restyle.
#[derive(Default)]
pub struct Reach {
    /// All that a rule can ask for, from some element.
    pub ever: u8,
    /// For every element: all but the wide ones.
    pub always: u8,
    /// Indexes into `Sheet::asked`. The wide ones, for the elements that one of these selectors is about.
    pub asked: Vec<u32>,
}

/// The `:has()` around a selector.
#[derive(Clone, Copy)]
struct InHas {
    /// What the element that has it reaches.
    reached: u8,
    /// The selector stands in the list itself, not in an `:is()` or `:not()` there.
    listed: bool,
}

/// A part of a selector that is about one element, without `:has()`. While its answer stays the same, a change of the element
/// means nothing for what is beyond it.
#[derive(Debug, PartialEq)]
pub struct Asked {
    pub selector: Selector,
    pub reached: u8,
}

#[derive(Default)]
pub struct Sheet {
    pub rules: Vec<Rule>,
    /// Indexed by pseudo element: 0 element, 1 before, 2 after, 3 placeholder, 4 backdrop, those of `parts`, and 12 marker.
    pub buckets: [Buckets; PSEUDOS],
    pub media: Vec<Rc<str>>,
    pub media_on: Vec<bool>,
    /// `@container` conditions.
    pub containers: Vec<String>,
    pub registered: HashMap<Atom, Registered>,
    pub keyframes: HashMap<Atom, Vec<Keyframe>>,
    pub font_faces: Vec<Rc<[Decl]>>,
    pub class_reach: QuickMap<Atom, Reach>,
    pub id_reach: QuickMap<Atom, Reach>,
    pub attr_reach: QuickMap<Atom, Reach>,
    /// The different `Simple::Attr` about each attribute.
    pub attr_questions: QuickMap<Atom, Vec<Simple>>,
    pub state_reach: [Reach; 32],
    /// The same the other way round: the states whose change can restyle the element, and those for what is below it.
    pub states_of: [u32; 2],
    pub asked: Vec<Asked>,
    /// Reach of a change of an element's children (`:nth-child`, sibling combinators, `:has()`).
    pub structure_reach: u8,
    /// The elements whose place among their siblings means something for what is in them, without what asks for the place. All
    /// others only get a style of their own when a sibling comes or goes.
    pub structure_asked: Vec<Selector>,
    /// A rule counts siblings from the end, so a new one at the end changes all before it. `:last-child` alone does not.
    pub counts_back: bool,
    /// Reach of an element that becomes `:empty`, or stops being it.
    pub empty_reach: u8,
    pub has_subjects: Vec<HasSubject>,
    pub unknown: HashMap<Rc<str>, u32>,
}

struct Reader<'a> {
    data: &'a [u8],
    pos: usize,
    pool: Vec<Rc<str>>,
}

type Res<T> = Result<T, String>;

impl Reader<'_> {
    fn take<const N: usize>(&mut self) -> Res<[u8; N]> {
        let slice = self.data.get(self.pos..self.pos + N).ok_or("rule table is truncated")?;
        self.pos += N;
        slice.try_into().map_err(|_| "rule table is truncated".to_string())
    }
    fn u8(&mut self) -> Res<u8> {
        Ok(self.take::<1>()?[0])
    }
    fn u16(&mut self) -> Res<u16> {
        Ok(u16::from_le_bytes(self.take()?))
    }
    fn u32(&mut self) -> Res<u32> {
        Ok(u32::from_le_bytes(self.take()?))
    }
    fn str(&mut self) -> Res<Rc<str>> {
        let index = self.u32()? as usize;
        self.pool.get(index).cloned().ok_or_else(|| "rule table has a bad string index".to_string())
    }
    fn atom(&mut self, atoms: &mut Atoms) -> Res<Atom> {
        Ok(atoms.intern(&self.str()?))
    }

    fn selector(&mut self, atoms: &mut Atoms) -> Res<Selector> {
        let pseudo = self.u8()?;
        let specificity = self.u32()?;
        let count = self.u8()?;
        let mut compounds = Vec::with_capacity(count as usize);
        for _ in 0..count {
            let combinator = self.u8()?;
            let simple_count = self.u8()?;
            let mut simples = Vec::with_capacity(simple_count as usize);
            for _ in 0..simple_count {
                simples.push(self.simple(atoms)?);
            }
            compounds.push(Compound { combinator, simples });
        }
        Ok(Selector { pseudo, specificity, compounds })
    }

    fn selectors(&mut self, atoms: &mut Atoms) -> Res<Vec<Selector>> {
        (0..self.u16()?).map(|_| self.selector(atoms)).collect()
    }

    fn nth(&mut self) -> Res<(i32, i32)> {
        Ok((self.u32()? as i32, self.u32()? as i32))
    }

    fn simple(&mut self, atoms: &mut Atoms) -> Res<Simple> {
        Ok(match self.u8()? {
            1 => Simple::Universal,
            2 => Simple::Type(self.atom(atoms)?),
            3 => Simple::Id(self.atom(atoms)?),
            4 => Simple::Class(self.atom(atoms)?),
            5 => Simple::Attr {
                name: self.atom(atoms)?,
                op: self.u8()?,
                ignore_case: self.u8()? != 0,
                value: self.str()?,
            },
            6 => Simple::State(self.u32()?),
            7 => Simple::Is(self.selectors(atoms)?),
            8 => Simple::Not(self.selectors(atoms)?),
            9 => Simple::Has(self.selectors(atoms)?),
            10 => self.nth().map(|(a, b)| Simple::NthChild(a, b))?,
            11 => self.nth().map(|(a, b)| Simple::NthLastChild(a, b))?,
            12 => self.nth().map(|(a, b)| Simple::NthOfType(a, b))?,
            13 => self.nth().map(|(a, b)| Simple::NthLastOfType(a, b))?,
            14 => Simple::Root,
            15 => Simple::Empty,
            16 => Simple::Never,
            17 => Simple::Dir(self.str()?),
            18 => Simple::Lang(self.str()?),
            other => return Err(format!("unknown selector opcode {other}")),
        })
    }

    fn decls(&mut self, atoms: &mut Atoms, tokens: &mut HashMap<Rc<str>, Toks>, unknown: &mut HashMap<Rc<str>, u32>) -> Res<Rc<[Decl]>> {
        let count = self.u16()?;
        let mut out = Vec::with_capacity(count as usize);
        for _ in 0..count {
            let property = self.str()?;
            let text = self.str()?;
            let important = self.u8()? != 0;
            let value = tokens.entry(text.clone()).or_insert_with(|| tokenize(&text)).clone();
            let (prop, name) = if property.starts_with("--") {
                (Prop::Custom, atoms.intern(&property))
            } else {
                (Prop::parse(&property), 0)
            };
            if prop == Prop::Unknown {
                *unknown.entry(property).or_insert(0) += 1;
                continue;
            }
            out.push(Decl { prop, name, has_var: has_var(&value), value, important });
        }
        Ok(out.into())
    }
}

/// Parses `name: value; …` text of a `style` attribute.
pub fn parse_inline(text: &str, atoms: &mut Atoms) -> Rc<[Decl]> {
    let mut out = Vec::new();
    let (mut depth, mut quote, mut start) = (0i32, None::<char>, 0);
    let mut push = |part: &str| {
        let Some((name, value)) = part.split_once(':') else { return };
        let (name, mut value) = (name.trim(), value.trim());
        let important = value.ends_with("!important");
        if important {
            value = value[..value.len() - 10].trim_end();
        }
        let toks = tokenize(value);
        let (prop, custom) = if name.starts_with("--") {
            (Prop::Custom, atoms.intern(name))
        } else {
            (Prop::parse(&name.to_ascii_lowercase()), 0)
        };
        if prop != Prop::Unknown {
            out.push(Decl { prop, name: custom, has_var: has_var(&toks), value: toks, important });
        }
    };
    for (index, ch) in text.char_indices() {
        match (quote, ch) {
            (Some(q), c) if c == q => quote = None,
            (Some(_), _) => {}
            (None, '"' | '\'') => quote = Some(ch),
            (None, '(') => depth += 1,
            (None, ')') => depth -= 1,
            (None, ';') if depth == 0 => {
                push(&text[start..index]);
                start = index + 1;
            }
            _ => {}
        }
    }
    push(&text[start..]);
    out.into()
}

impl Sheet {
    /// Adds a compiled table. `ua` marks the user-agent sheet.
    pub fn load(&mut self, data: &[u8], ua: bool, atoms: &mut Atoms) -> Res<()> {
        let mut r = Reader { data, pos: 0, pool: Vec::new() };
        if &r.take::<4>()? != b"VGCS" {
            return Err("not a compiled CSS table".into());
        }
        let version = r.u32()?;
        if version != VERSION {
            return Err(format!("CSS table version {version}, engine needs {VERSION}: rebuild the app"));
        }
        for _ in 0..r.u32()? {
            let length = r.u32()? as usize;
            let bytes = data.get(r.pos..r.pos + length).ok_or("rule table is truncated")?;
            r.pos += length;
            r.pool.push(std::str::from_utf8(bytes).map_err(|e| e.to_string())?.into());
        }
        let mut tokens = HashMap::new();
        let mut unknown = std::mem::take(&mut self.unknown);
        for _ in 0..r.u32()? {
            let name = r.atom(atoms)?;
            let inherits = r.u8()? != 0;
            let has_initial = r.u8()? != 0;
            let initial = r.str()?;
            self.registered.insert(name, Registered { inherits, initial: has_initial.then(|| tokenize(&initial)) });
        }
        for _ in 0..r.u32()? {
            let name = r.atom(atoms)?;
            let mut frames = Vec::new();
            for _ in 0..r.u16()? {
                let offset = f32::from_le_bytes(r.take()?);
                frames.push(Keyframe { offset, decls: r.decls(atoms, &mut tokens, &mut unknown)? });
            }
            frames.sort_by(|a, b| a.offset.total_cmp(&b.offset));
            self.keyframes.insert(name, frames);
        }
        for _ in 0..r.u32()? {
            let mut ignored = HashMap::new();
            let face = r.decls(atoms, &mut tokens, &mut ignored)?;
            self.font_faces.push(face);
        }
        for _ in 0..r.u32()? {
            let layer = r.u16()?;
            let media = r.str()?;
            let container = r.str()?.replace("inline-size", "width").replace("block-size", "height");
            let mut selectors = r.selectors(atoms)?;
            // A newer compiler can name pseudo elements that this engine does not have.
            selectors.retain(|s| usize::from(s.pseudo) < PSEUDOS);
            let decls = r.decls(atoms, &mut tokens, &mut unknown)?;
            if decls.is_empty() || selectors.is_empty() {
                continue;
            }
            let media = match self.media.iter().position(|m| *m == media) {
                Some(index) => index,
                None => {
                    self.media.push(media);
                    self.media_on.push(true);
                    self.media.len() - 1
                }
            } as u16;
            if self.containers.is_empty() {
                self.containers.push(String::new());
            }
            let container = self.containers.iter().position(|c| *c == container).unwrap_or_else(|| {
                self.containers.push(container);
                self.containers.len() - 1
            }) as u16;
            let rule = self.rules.len() as u32;
            self.rules.push(Rule {
                layer: if ua { 0 } else { u32::from(layer) + 1 },
                media,
                container,
                has_important: decls.iter().any(|d| d.important),
                has_content: decls.iter().any(|d| d.prop == Prop::Content),
                decls,
            });
            for selector in selectors {
                self.record_reach(&selector, reach::SELF, &[], None, None);
                self.index(rule, Rc::new(selector));
            }
        }
        self.unknown = unknown;
        Ok(())
    }

    fn index(&mut self, rule: u32, selector: Rc<Selector>) {
        let bucket = &mut self.buckets[usize::from(selector.pseudo)];
        let entry = || IndexedSelector { rule, selector: selector.clone() };
        let mut keys = Vec::new();
        if selector.compounds.first().is_some_and(|c| compound_keys(c, &mut keys)) {
            for key in keys {
                match key {
                    Key::Id(a) => bucket.ids.entry(a).or_default().push(entry()),
                    Key::Class(a) => bucket.classes.entry(a).or_default().push(entry()),
                    Key::Type(a) => bucket.types.entry(a).or_default().push(entry()),
                }
            }
        } else {
            bucket.other.push(entry());
        }
    }

    /// Notes what each part of a selector asks. When it stands in `:is()`, `:not()` or `:has()`, `base` is what the part
    /// around it reaches. In the first two its first compound is about the same element: `outer` holds what else is asked of
    /// that one, and `whole` is the index of the part around it. `has` is about the `:has()` around all of it.
    fn record_reach(&mut self, selector: &Selector, base: u8, outer: &[Simple], whole: Option<u32>, has: Option<InHas>) {
        let mut reached = base;
        for (index, compound) in selector.compounds.iter().enumerate() {
            if index > 0 {
                // `combinator` is stored on the right-hand compound. The nearest one says where everything further right is.
                let joined = selector.compounds[index - 1].combinator;
                let beside = matches!(joined, 3 | 4);
                reached = match has {
                    // Every element that the list of `:has()` names is in the one that has it, or beside it. `mark_subjects`
                    // finds that one, and only that one can have another answer.
                    Some(has) if has.listed => base,
                    // In an `:is()` of that list, this part can also be about an element around that one, or about itself.
                    Some(has) => (reached | has.reached) & !reach::SELF | if beside { reach::SIBLINGS } else { reach::DESCENDANTS },
                    None if joined == 3 && reached & (reach::SIBLINGS | reach::NEXT) == 0 => reach::NEXT,
                    None if beside => reach::SIBLINGS,
                    None => reach::DESCENDANTS,
                };
                if beside {
                    self.structure_reach |= reach::SIBLINGS;
                }
            }
            if has.is_none() && index > 0 && !matches!(selector.compounds[index - 1].combinator, 3 | 4) {
                self.ask_structure(&selector.compounds[index..]);
            }
            let plain = |c: &Compound| c.simples.iter().filter(|s| !s.has_has()).cloned().collect::<Vec<_>>();
            let around = |own: &Compound| {
                let mut plain = plain(own);
                if index == 0 {
                    plain.extend_from_slice(outer);
                }
                plain
            };
            let part = match whole.filter(|_| index == 0) {
                None if reached & reach::WIDE != 0 => Some(self.ask(plain(compound), reached)),
                whole => whole,
            };
            for simple in &compound.simples {
                match simple {
                    Simple::Class(a) => self.class_reach.entry(*a).or_default().add(reached, part),
                    Simple::Id(a) => self.id_reach.entry(*a).or_default().add(reached, part),
                    Simple::Attr { name, .. } => {
                        self.attr_reach.entry(*name).or_default().add(reached, part);
                        let questions = self.attr_questions.entry(*name).or_default();
                        if !questions.contains(simple) {
                            questions.push(simple.clone());
                        }
                    }
                    Simple::State(bits) => {
                        for (states, wanted) in self.states_of.iter_mut().zip([reach::SELF, reach::DESCENDANTS]) {
                            *states |= if reached & wanted != 0 { *bits } else { 0 };
                        }
                        for bit in 0..32 {
                            if bits & (1 << bit) != 0 {
                                self.state_reach[bit].add(reached, part);
                            }
                        }
                    }
                    Simple::Is(list) | Simple::Not(list) => {
                        let around = around(compound);
                        for inner in list {
                            self.record_reach(inner, reached, &around, part, has.map(|has| InHas { listed: false, ..has }));
                        }
                    }
                    Simple::Has(list) => {
                        let mut up = reach::ANCESTORS;
                        for inner in list {
                            let first = inner.compounds.len().checked_sub(2).map_or(0, |i| inner.compounds[i].combinator);
                            if matches!(first, 3 | 4) {
                                up |= reach::EARLIER;
                            }
                            self.record_reach(inner, up, &[], None, Some(InHas { reached, listed: true }));
                        }
                        self.structure_reach |= up;
                        let mut compounds = vec![Compound { combinator: compound.combinator, simples: around(compound) }];
                        compounds.extend(selector.compounds[index + 1..].iter().map(|c| Compound { combinator: c.combinator, simples: plain(c) }));
                        let subject = HasSubject {
                            selector: Selector { pseudo: 0, specificity: 0, compounds },
                            reached: reached & (reach::SELF | reach::WIDE),
                            earlier: up & reach::EARLIER != 0,
                        };
                        if !self.has_subjects.contains(&subject) {
                            self.has_subjects.push(subject);
                        }
                    }
                    Simple::NthChild(..) | Simple::NthLastChild(..) | Simple::NthOfType(..) | Simple::NthLastOfType(..) => {
                        self.structure_reach |= reach::SIBLINGS;
                        self.counts_back |= matches!(simple, Simple::NthLastChild(..) | Simple::NthLastOfType(..)) && *simple != Simple::NthLastChild(0, 1);
                    }
                    Simple::Empty => self.empty_reach |= reached,
                    _ => {}
                }
            }
        }
    }

    /// Notes the element of the first compound, if its answer depends on its siblings.
    fn ask_structure(&mut self, compounds: &[Compound]) {
        if !matches!(compounds[0].combinator, 3 | 4) && !compounds[0].simples.iter().any(Simple::is_structural) {
            return;
        }
        let plain = |c: &Compound| c.simples.iter().filter(|s| !s.has_has() && !s.is_structural()).cloned().collect();
        let end = compounds.iter().position(|c| matches!(c.combinator, 3 | 4)).map_or(compounds.len(), |at| at + 1);
        let compounds = compounds[..end].iter().map(|c| Compound { combinator: c.combinator, simples: plain(c) }).collect();
        let selector = Selector { pseudo: 0, specificity: 0, compounds };
        if !self.structure_asked.contains(&selector) {
            self.structure_asked.push(selector);
        }
    }

    /// The index of a part of a selector.
    fn ask(&mut self, simples: Vec<Simple>, reached: u8) -> u32 {
        let selector = Selector { pseudo: 0, specificity: 0, compounds: vec![Compound { combinator: 0, simples }] };
        let next = Asked { selector, reached: reached & reach::WIDE };
        let index = self.asked.iter().position(|a| *a == next).unwrap_or_else(|| {
            self.asked.push(next);
            self.asked.len() - 1
        });
        index as u32
    }
}

impl Reach {
    fn add(&mut self, reached: u8, part: Option<u32>) {
        self.ever |= reached;
        self.always |= reached & !reach::WIDE;
        if let Some(part) = part.filter(|p| !self.asked.contains(p)) {
            self.asked.push(part);
        }
    }
}

/// The element that a `:has()` asks about, with everything that the selector wants of it except the `:has()`.
#[derive(Debug, PartialEq)]
pub struct HasSubject {
    pub selector: Selector,
    /// What the answer changes, seen from this element.
    pub reached: u8,
    /// The answer depends on later siblings: `:has(+ x)`.
    pub earlier: bool,
}

impl Simple {
    /// Whether the answer depends on the siblings of an element.
    fn is_structural(&self) -> bool {
        match self {
            Simple::NthChild(..) | Simple::NthLastChild(..) | Simple::NthOfType(..) | Simple::NthLastOfType(..) => true,
            Simple::Is(list) | Simple::Not(list) => {
                list.iter().flat_map(|s| &s.compounds).any(|c| matches!(c.combinator, 3 | 4) || c.simples.iter().any(Simple::is_structural))
            }
            _ => false,
        }
    }

    fn has_has(&self) -> bool {
        match self {
            Simple::Has(_) => true,
            Simple::Is(list) | Simple::Not(list) => list.iter().any(|s| s.compounds.iter().any(|c| c.simples.iter().any(Simple::has_has))),
            _ => false,
        }
    }
}

enum Key {
    Id(Atom),
    Class(Atom),
    Type(Atom),
}

/// Index keys of a compound: any element that matches has at least one of them.
fn compound_keys(compound: &Compound, out: &mut Vec<Key>) -> bool {
    for simple in &compound.simples {
        if let Simple::Id(a) = simple {
            out.push(Key::Id(*a));
            return true;
        }
    }
    for simple in &compound.simples {
        if let Simple::Class(a) = simple {
            out.push(Key::Class(*a));
            return true;
        }
    }
    for simple in &compound.simples {
        if let Simple::Is(list) = simple {
            let mark = out.len();
            if !list.is_empty() && list.iter().all(|s| s.compounds.first().is_some_and(|c| compound_keys(c, out))) {
                return true;
            }
            out.truncate(mark);
        }
    }
    for simple in &compound.simples {
        if let Simple::Type(a) = simple {
            out.push(Key::Type(*a));
            return true;
        }
    }
    false
}

/// Evaluates media query lists against the host. `&&` joins the lists of nested `@media` rules.
pub fn media_matches(query: &str, env: &MediaEnv) -> bool {
    query.trim().is_empty()
        || query.split("&&").all(|list| top_level_commas(list).any(|part| media_condition(&mut part.trim(), env)))
}

fn top_level_commas(list: &str) -> impl Iterator<Item = &str> {
    let mut depth = 0;
    list.split(move |c| {
        depth += i32::from(c == '(') - i32::from(c == ')');
        c == ',' && depth == 0
    })
}

fn take_word(rest: &mut &str, word: &str) -> bool {
    let Some(after) = rest.trim_start().strip_prefix(word) else { return false };
    if after.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '-') {
        return false;
    }
    *rest = after.trim_start();
    true
}

/// `not all and (…)`, `(…) and (…)`, `(…) or (…)`.
fn media_condition(rest: &mut &str, env: &MediaEnv) -> bool {
    let mut result = media_operand(rest, env);
    loop {
        if take_word(rest, "and") {
            result &= media_operand(rest, env);
        } else if take_word(rest, "or") {
            result |= media_operand(rest, env);
        } else {
            return result;
        }
    }
}

fn media_operand(rest: &mut &str, env: &MediaEnv) -> bool {
    if take_word(rest, "not") {
        // Before a media type, `not` belongs to the whole query.
        return !if rest.starts_with('(') { media_operand(rest, env) } else { media_condition(rest, env) };
    }
    take_word(rest, "only");
    if !rest.starts_with('(') {
        let end = rest.find(|c: char| !c.is_ascii_alphanumeric() && c != '-').unwrap_or(rest.len());
        let (kind, after) = rest.split_at(end);
        *rest = after;
        return matches!(kind, "all" | "screen");
    }
    let mut depth = 0;
    let end = rest.find(|c| {
        depth += i32::from(c == '(') - i32::from(c == ')');
        depth == 0
    });
    let (group, after) = rest.split_at(end.unwrap_or(rest.len()));
    *rest = after.get(1..).unwrap_or("");
    let mut inner = group[1..].trim();
    if inner.starts_with('(') || inner.starts_with("not ") || inner.starts_with("not(") {
        return media_condition(&mut inner, env);
    }
    media_feature(inner, env)
}

pub struct MediaEnv {
    pub width: f32,
    pub height: f32,
    pub dark: bool,
    pub reduced_motion: bool,
    pub hover: bool,
}

fn media_feature(inner: &str, env: &MediaEnv) -> bool {
    if let Some((name, value)) = inner.split_once(':') {
        let (name, value) = (name.trim(), value.trim());
        let px = || media_px(value);
        return match name {
            "min-width" => env.width >= px(),
            "max-width" => env.width <= px(),
            "width" => env.width == px(),
            "min-height" => env.height >= px(),
            "max-height" => env.height <= px(),
            "prefers-color-scheme" => (value == "dark") == env.dark,
            "prefers-reduced-motion" => (value == "reduce") == env.reduced_motion,
            "hover" | "any-hover" => (value == "hover") == env.hover,
            "pointer" | "any-pointer" => (value == "fine") == env.hover,
            "orientation" => (value == "landscape") == (env.width > env.height),
            _ => false,
        };
    }
    // Range syntax: `width >= 40rem`, `40rem <= width < 60rem`.
    let is_op = |c: char| matches!(c, '<' | '>' | '=');
    let mut words: Vec<&str> = Vec::with_capacity(5);
    let mut rest = inner.trim();
    while !rest.is_empty() {
        let op = rest.starts_with(is_op);
        let end = rest.find(|c| is_op(c) != op).unwrap_or(rest.len());
        words.push(rest[..end].trim());
        rest = rest[end..].trim_start();
    }
    let side = |word: &str| match word {
        "width" => env.width,
        "height" => env.height,
        other => media_px(other),
    };
    let holds = |a: &str, op: &str, b: &str| {
        let (a, b) = (side(a), side(b));
        match op {
            ">=" => a >= b,
            "<=" => a <= b,
            ">" => a > b,
            "<" => a < b,
            _ => a == b,
        }
    };
    match words[..] {
        [a, op, b] => holds(a, op, b),
        [a, op, b, op2, c] => holds(a, op, b) && holds(b, op2, c),
        _ => false,
    }
}

fn media_px(text: &str) -> f32 {
    let split = text.find(|c: char| c.is_ascii_alphabetic()).unwrap_or(text.len());
    let value: f32 = text[..split].parse().unwrap_or(0.0);
    match &text[split..] {
        "rem" | "em" => value * 16.0,
        _ => value,
    }
}
