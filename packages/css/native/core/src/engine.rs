//! The document: batched changes, restyle, box building.

use crate::atoms::{Atom, Atoms};
use crate::dom::{matches, state, Element, Kind, NodeId, Tree, NONE};
use crate::edit::Control;
use crate::handed::{Ask, Handed};
use crate::host::Host;
use crate::input::Input;
use crate::layout::{BoxState, Ifc};
use crate::looks::TOGGLE_SIZE;
use crate::motion::Effects;
use crate::paint::{Births, LateBoxes};
use crate::places::{Places, RuleSet};
use crate::quick::QuickMap;
use crate::style::{self, CalcPool, Cx, Outer, Prop, Style, Vars};
use crate::table::{media_matches, parse_inline, reach, Decl, HasSubject, MediaEnv, Reach, Sheet};
use crate::scroll::Scrolling;
use crate::caret::Caret;
use crate::select::Selection;
use crate::sight::Sights;
use crate::value::{self, Rgba, Tok, Toks, Unit};
use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use taffy::style::{Dimension, Display, LengthPercentageAuto, Style as TStyle};

pub struct Node {
    /// Id that the renderer uses; 0 for boxes that the engine made.
    pub public: u32,
    /// Event types that this node wants, for itself and what is below it.
    pub listens: u64,
    pub natural: Option<taffy::geometry::Size<f32>>,
    /// Bits of `hosted`.
    pub hosted: u8,
    /// Content size of a container, as the styles below it know it.
    pub measured: Option<[f32; 2]>,
    pub control: Option<Box<Control>>,
    pub kind: Kind,
    pub parent: NodeId,
    pub children: Vec<NodeId>,
    pub element: Option<Box<Element>>,
    pub text: Option<Rc<str>>,
    pub inline: Option<Rc<[Decl]>>,
    pub style: Rc<Style>,
    /// Running transitions and animations.
    pub effects: Option<Box<Effects>>,
    /// `::before`, `::after`, `::backdrop`.
    pub pseudos: [NodeId; 3],
    /// The box this node is laid out in: its layout parent, or the owner of its inline context.
    pub box_parent: NodeId,
    pub layout: Option<Box<BoxState>>,
    pub flags: u8,
    /// The place that the children have as their parent, and the number of the update that asked for it, 0 is none. See `places.rs`.
    pub place_below: u64,
    pub place_update: u32,
}

/// Elements inside elements. What is deeper has no box, because style and paint call themselves for each level. Chrome
/// stops at 512 when it reads a page.
pub const DEEPEST: usize = 256;
/// Bytes of the stack that a layout can use. Android gives the thread that draws about 1 MB, and scripts need some of it.
/// This is enough for 100 grids inside each other. A box that is deeper gets no size.
pub const LAYOUT_STACK: usize = 640 * 1024;

pub mod flag {
    /// Recompute this element.
    pub const STYLE: u8 = 1;
    /// Recompute this element and everything below it.
    pub const SUBTREE: u8 = 2;
    /// Something below needs a recompute.
    pub const BELOW: u8 = 4;
    /// The layout children must be collected again.
    pub const BOXES: u8 = 8;
    pub const LIVE: u8 = 16;
    pub const REPLACED: u8 = 32;
    /// In the top layer: a box of the root, above everything.
    pub const TOP: u8 = 64;
    /// On the list of what moves.
    pub const MOVING: u8 = 128;
}

/// Whether the slot of a node waits for another one. `NONE` is no slot.
pub fn is_gone(nodes: &[Node], node: NodeId) -> bool {
    nodes.get(node as usize).is_some_and(|slot| slot.flags & flag::LIVE == 0)
}

/// What the host shows in the content box of a node.
pub mod hosted {
    pub const PICTURE: u8 = 1;
    pub const CONTROL: u8 = 2;
}

#[derive(PartialEq, Eq, Hash)]
struct ShareKey {
    parent: usize,
    rules: RuleSet,
    /// Bits of the size of the container, for the `cq*` units.
    container: [u32; 2],
    pseudo: u8,
    /// Tag kind and size hints that change the result without a rule.
    extra: u64,
}

pub struct Env {
    pub width: f32,
    pub height: f32,
    pub dark: bool,
    pub reduced_motion: bool,
    pub hover: bool,
}

/// An entry of the string table of the change batches.
#[derive(Clone)]
pub struct Shared {
    pub text: Rc<str>,
    pub atom: Atom,
}

/// Family, weight, italic and language.
pub type FontKey = (Rc<str>, u16, bool, Rc<str>);

pub struct Engine {
    pub atoms: Atoms,
    strings: Vec<Shared>,
    pub sheet: Sheet,
    pub nodes: Vec<Node>,
    free: Vec<NodeId>,
    /// Boxes that are gone. To give their memory back takes longer than to take a page away, so it waits for `sweep`.
    old_boxes: Vec<Box<BoxState>>,
    /// Free nodes that still hold their attributes, text and style.
    old_nodes: Vec<NodeId>,
    /// Public ids from the renderer to node slots.
    pub ids: Vec<NodeId>,
    pub root: NodeId,
    pub env: Env,
    /// Physical pixels for each CSS pixel.
    pub pixel_ratio: f32,
    /// `env(safe-area-inset-*)`: top, right, bottom, left.
    safe_area: [f32; 4],
    pub calcs: Rc<RefCell<CalcPool>>,
    share: QuickMap<ShareKey, (Rc<Style>, Rc<Style>)>,
    pub(crate) handed: Handed,
    pub(crate) births: Births,
    pub places: Places,
    /// The style that `cascade` makes asked for an attribute, so it is only for this element.
    asked_attr: Cell<bool>,
    /// The names in every `attr()` that a style used so far.
    attrs_asked: RefCell<HashSet<Rc<str>>>,
    /// Elements with children that came or went since the last restyle, and the first child with another place.
    ordered_in: QuickMap<NodeId, usize>,
    /// Elements with a change in them since the last restyle, for `:has()`.
    pub changed_in: Vec<NodeId>,
    pub fonts: HashMap<FontKey, u32>,
    /// The fonts of the last texts, see `font_of`. Who takes something out of `fonts` has to empty this too.
    pub(crate) last_fonts: Vec<(FontKey, u32)>,
    pub host: Box<dyn Host>,
    pub rem: f32,
    /// `overflow` of `html` and `body`: the first that is set belongs to the page.
    pub page_overflow: [taffy::geometry::Point<taffy::style::Overflow>; 2],
    /// What the last paint drew as the background of the page, see `page_background`.
    pub canvas: (NodeId, Rgba),
    pub(crate) late: LateBoxes,
    pub scroll: Scrolling,
    pub sights: Sights,
    pub input: Input,
    pub(crate) selection: Selection,
    pub(crate) caret: Caret,
    /// Elements with a running transition or animation, and the time of the last frame.
    pub moving: Vec<NodeId>,
    /// Boxes that moved in the last frame where nobody sees them, so their items are behind.
    pub unseen: Vec<NodeId>,
    pub motion_now: f64,
    /// Every `<input>`, `<textarea>` and `<select>`.
    pub controls: Vec<NodeId>,
    /// Elements with a `container-type`.
    pub containers: Vec<NodeId>,
    /// Address on the stack where the layout began.
    pub stack: usize,
    /// The styles follow a layout that nobody has seen.
    pub settling: bool,
    pub layout_dirty: bool,
    pub paint_dirty: bool,
    /// A script changed the document after the last paint. It can be half done, so nothing may show that.
    pub draft: bool,
    /// A style with a counter was seen.
    pub uses_counters: bool,
    /// The numbers of list items, as they show.
    pub markers: QuickMap<NodeId, Rc<str>>,
    /// The list items with rules for `::marker`.
    pub(crate) marker_styles: QuickMap<NodeId, Rc<Style>>,
    /// Nodes that show an SVG document with animations, and when they were last drawn.
    pub moving_pictures: Vec<NodeId>,
    pub pictures_at: f64,
    blank: Rc<Style>,
    pub stats: Stats,
    /// Memory for lines, see `Engine::keep_lines`. As many as boxes with text were in each other.
    pub(crate) spare_lines: Vec<crate::layout::Lines>,
    /// The search for a baseline laid out a box again.
    pub(crate) boxes_moved: bool,
    /// Text that the last call through the C ABI returned.
    pub answer: String,
    /// What the last `vgcss_access_tree` returned.
    pub told: crate::access::AccessTree,
    pub names: Names,
    pub backdrops: crate::backdrop::Backdrops,
    /// Every `<symbol>` that ever had this id last. Who reads it checks the element.
    pub(crate) symbols: QuickMap<Atom, NodeId>,
    /// Drawings with a `<use>` of a symbol that is not in them.
    pub(crate) borrowers: Vec<NodeId>,
}

#[derive(Default, Clone, Copy)]
#[repr(C)]
pub struct Stats {
    pub styled: u32,
    pub shared: u32,
    pub boxes_built: u32,
    pub measured: u32,
    pub painted: u32,
    pub nodes: u32,
    /// Targets of an `IntersectionObserver` that were compared with their root.
    pub looked: u32,
}

pub const PAGE_VISIBLE: taffy::geometry::Point<taffy::style::Overflow> =
    taffy::geometry::Point { x: taffy::style::Overflow::Visible, y: taffy::style::Overflow::Visible };

pub struct Names {
    pub body: Atom,
    /// The `type` attribute.
    pub kind: Atom,
    pub input: Atom,
    pub progress: Atom,
    textarea: Atom,
    pub button: Atom,
    pub select: Atom,
    pub svg: Atom,
    pub symbol: Atom,
    pub fieldset: Atom,
    details: Atom,
    summary: Atom,
    pub legend: Atom,
    pub option: Atom,
    pub optgroup: Atom,
    /// `<ol>`, `<ul>` and `<menu>`.
    pub lists: [Atom; 3],
    li: Atom,
    class: Atom,
    lang: Atom,
    style: Atom,
    id: Atom,
    width: Atom,
    height: Atom,
    state_attrs: Vec<(Atom, u32)>,
    replaced: Vec<Atom>,
    pub br: Atom,
    pub img: Atom,
}

impl Tree for Engine {
    fn element(&self, node: NodeId) -> Option<&Element> {
        self.nodes[node as usize].element.as_deref()
    }
    fn parent(&self, node: NodeId) -> NodeId {
        self.nodes[node as usize].parent
    }
    fn children(&self, node: NodeId) -> &[NodeId] {
        &self.nodes[node as usize].children
    }
    fn language(&self, mut node: NodeId) -> Option<&str> {
        while node != NONE {
            let slot = &self.nodes[node as usize];
            if let Some((_, lang)) = slot.element.as_ref().and_then(|e| e.attrs.iter().find(|(name, _)| *name == self.names.lang)) {
                return Some(lang);
            }
            node = slot.parent;
        }
        None
    }
    fn is_text(&self, node: NodeId) -> bool {
        let node = &self.nodes[node as usize];
        node.kind == Kind::Text && node.text.as_deref().is_some_and(|t| !t.is_empty())
    }
}

/// What a style change needs next.
#[derive(Clone, Copy, PartialEq)]
enum Change {
    None,
    Paint,
    Layout,
    Boxes,
}

impl Engine {
    pub fn new(host: Box<dyn Host>) -> Engine {
        let mut atoms = Atoms::default();
        let mut a = |s: &str| atoms.intern(s);
        let names = Names {
            class: a("class"),
            lang: a("lang"),
            style: a("style"),
            id: a("id"),
            symbol: a("symbol"),
            width: a("width"),
            height: a("height"),
            br: a("br"),
            body: a("body"),
            kind: a("type"),
            input: a("input"),
            progress: a("progress"),
            textarea: a("textarea"),
            button: a("button"),
            select: a("select"),
            svg: a("svg"),
            fieldset: a("fieldset"),
            details: a("details"),
            summary: a("summary"),
            legend: a("legend"),
            option: a("option"),
            optgroup: a("optgroup"),
            lists: [a("ol"), a("ul"), a("menu")],
            li: a("li"),
            state_attrs: vec![
                (a("disabled"), state::DISABLED),
                (a("checked"), state::CHECKED),
                (a("open"), state::OPEN),
                (a("required"), state::REQUIRED),
                (a("readonly"), state::READ_ONLY),
            ],
            img: a("img"),
            replaced: ["img", "svg", "canvas", "video", "input", "textarea", "select", "progress", "godot-view"].iter().map(|s| a(s)).collect(),
        };
        Engine {
            atoms,
            strings: Vec::new(),
            sheet: Sheet::default(),
            nodes: Vec::new(),
            free: Vec::new(),
            old_boxes: Vec::new(),
            old_nodes: Vec::new(),
            ids: Vec::new(),
            root: NONE,
            env: Env { width: 412.0, height: 915.0, dark: false, reduced_motion: false, hover: false },
            pixel_ratio: 1.0,
            safe_area: [0.0; 4],
            calcs: Rc::default(),
            asked_attr: Cell::new(false),
            attrs_asked: RefCell::default(),
            share: QuickMap::default(),
            handed: Handed::default(),
            births: Births::default(),
            places: Places::default(),
            ordered_in: QuickMap::default(),
            changed_in: Vec::new(),
            fonts: HashMap::new(),
            last_fonts: Vec::new(),
            spare_lines: Vec::new(),
            host,
            rem: 16.0,
            page_overflow: [PAGE_VISIBLE; 2],
            canvas: (NONE, Rgba::TRANSPARENT),
            late: LateBoxes::default(),
            scroll: Scrolling::default(),
            sights: Sights::default(),
            input: Input::default(),
            selection: Selection::default(),
            caret: Caret::default(),
            moving: Vec::new(),
            unseen: Vec::new(),
            motion_now: 0.0,
            controls: Vec::new(),
            containers: Vec::new(),
            stack: 0,
            settling: false,
            layout_dirty: true,
            paint_dirty: true,
            draft: true,
            uses_counters: false,
            markers: QuickMap::default(),
            marker_styles: QuickMap::default(),
            moving_pictures: Vec::new(),
            pictures_at: 0.0,
            blank: Rc::new(style::initial(style::initial_text(), None)),
            stats: Stats::default(),
            boxes_moved: false,
            answer: String::new(),
            told: Default::default(),
            names,
            backdrops: Default::default(),
            symbols: QuickMap::default(),
            borrowers: Vec::new(),
        }
    }

    // ------------------------------------------------------------ changes

    pub fn load(&mut self, table: &[u8], user_agent: bool) -> Result<(), String> {
        self.sheet.load(table, user_agent, &mut self.atoms)?;
        self.update_media();
        Ok(())
    }

    /// Forgets the rules of every table. The nodes stay as they are, with their scroll positions, texts and the focus, and
    /// get their styles from the tables that come next.
    pub fn clear_tables(&mut self) {
        self.sheet = Sheet::default();
        self.update_media();
    }

    fn update_media(&mut self) {
        let env = MediaEnv {
            width: self.env.width,
            height: self.env.height,
            dark: self.env.dark,
            reduced_motion: self.env.reduced_motion,
            hover: self.env.hover,
        };
        self.sheet.media_on = self.sheet.media.iter().map(|m| media_matches(m, &env)).collect();
        self.places.clear();
        self.forget_shared();
        if self.root != NONE {
            self.mark(self.root, flag::SUBTREE);
        }
    }

    pub fn set_env(&mut self, env: Env) {
        self.env = env;
        self.layout_dirty = true;
        self.update_media();
        if self.root != NONE {
            self.dirty_layout(self.root);
        }
    }

    pub fn set_screen(&mut self, pixel_ratio: f32, safe_area: [f32; 4]) {
        if self.pixel_ratio != pixel_ratio {
            self.pixel_ratio = pixel_ratio;
            // Borders and baselines sit on pixels of the screen, so every size can change.
            for node in 0..self.nodes.len() as NodeId {
                self.forget_size(node);
            }
            self.layout_dirty = true;
            self.update_media();
            self.repaint();
        }
        if self.safe_area != safe_area {
            self.safe_area = safe_area;
            self.update_media();
        }
    }

    /// `None` when the number is not the next one or a known one.
    pub fn define_string(&mut self, index: u32, text: &str) -> Option<()> {
        let atom = self.atoms.intern(text);
        let entry = Shared { text: self.atoms.name(atom).clone(), atom };
        match (index as usize).cmp(&self.strings.len()) {
            std::cmp::Ordering::Less => self.strings[index as usize] = entry,
            std::cmp::Ordering::Equal => self.strings.push(entry),
            std::cmp::Ordering::Greater => return None,
        }
        Some(())
    }

    pub fn string(&self, index: u32) -> Option<Shared> {
        self.strings.get(index as usize).cloned()
    }

    pub fn alloc(&mut self, kind: Kind) -> NodeId {
        let node = Node {
            public: 0,
            listens: 0,
            natural: None,
            hosted: 0,
            measured: None,
            control: None,
            kind,
            parent: NONE,
            children: Vec::new(),
            element: None,
            text: None,
            inline: None,
            style: self.blank.clone(),
            effects: None,
            pseudos: [NONE; 3],
            box_parent: NONE,
            layout: None,
            flags: flag::LIVE | flag::SUBTREE | flag::BOXES,
            place_below: 0,
            place_update: 0,
        };
        match self.free.pop() {
            Some(slot) => {
                self.nodes[slot as usize] = node;
                slot
            }
            None => {
                self.nodes.push(node);
                self.nodes.len() as NodeId - 1
            }
        }
    }

    pub fn node_of(&self, id: u32) -> NodeId {
        self.ids.get(id as usize).copied().unwrap_or(NONE)
    }

    fn bind(&mut self, id: u32, node: NodeId) {
        if self.ids.len() <= id as usize {
            self.ids.resize(id as usize + 1, NONE);
        }
        self.ids[id as usize] = node;
        self.nodes[node as usize].public = id;
    }

    pub fn create_element(&mut self, id: u32, tag: &str) {
        let tag = self.atoms.intern(tag);
        self.create_element_of(id, tag);
    }

    pub fn create_element_of(&mut self, id: u32, tag: Atom) {
        let node = self.alloc(Kind::Element);
        if self.names.replaced.contains(&tag) {
            self.nodes[node as usize].flags |= flag::REPLACED;
        }
        self.nodes[node as usize].element =
            Some(Box::new(Element { tag, id: 0, classes: Vec::new(), attrs: Vec::new(), state: 0 }));
        if [self.names.input, self.names.textarea, self.names.select].contains(&tag) {
            self.nodes[node as usize].control = Some(Box::default());
            self.controls.push(node);
        }
        self.bind(id, node);
        self.follow_progress(node);
    }

    pub fn create_text(&mut self, id: u32, text: &str) {
        let node = self.alloc(Kind::Text);
        self.nodes[node as usize].text = Some(text.into());
        self.bind(id, node);
    }

    pub fn create_comment(&mut self, id: u32) {
        let node = self.alloc(Kind::Comment);
        self.bind(id, node);
    }

    pub fn set_root(&mut self, id: u32) {
        let old = self.root;
        self.root = self.node_of(id);
        if old == self.root {
            return;
        }
        // Also when the old root went into another element, and there was none for a while.
        self.clear_selection();
        if old != NONE {
            self.forget_subtree(old);
            self.drop_boxes(old);
        }
        if self.root != NONE {
            // The document has nothing above it.
            if self.detach(self.root) {
                self.drop_boxes(self.root);
            }
            self.mark(self.root, flag::SUBTREE);
            self.dirty_boxes(self.root);
        }
        self.layout_dirty = true;
    }

    pub fn insert(&mut self, child: u32, parent: u32, before: u32) {
        let (child, parent, before) = (self.node_of(child), self.node_of(parent), self.node_of(before));
        if child == NONE || parent == NONE || self.nodes[parent as usize].kind != Kind::Element {
            return;
        }
        // A node cannot go into its own subtree.
        let mut up = parent;
        while up != NONE {
            if up == child {
                return;
            }
            up = self.nodes[up as usize].parent;
        }
        let stays = self.nodes[child as usize].parent == parent;
        self.detach(child);
        if child == self.root {
            self.root = NONE;
        }
        let list = &mut self.nodes[parent as usize].children;
        // Most nodes go to the end, and a list can be long.
        let at = if before == NONE { list.len() } else { list.iter().position(|n| *n == before).unwrap_or(list.len()) };
        list.insert(at, child);
        self.nodes[child as usize].parent = parent;
        self.follow_child(parent, child, at, true);
        self.follow_document(parent);
        // A move below the same parent changes a style only where a rule looks at the order.
        if !stays {
            // The boxes of the old place know nothing of the new one.
            self.drop_boxes(child);
            self.mark(child, flag::SUBTREE);
        }
        self.structure_changed(parent, at);
    }

    fn structure_changed(&mut self, parent: NodeId, at: usize) {
        self.dirty_boxes(parent);
        self.redraw_drawing(parent);
        let list = &self.nodes[parent as usize].children;
        let content = list.iter().filter(|n| self.element(**n).is_some() || self.is_text(**n)).take(2).count();
        // With one child it was empty before, or it is a child that stays.
        if content < 2 {
            self.invalidate(parent, self.sheet.empty_reach);
        }
        let reached = self.sheet.structure_reach;
        if reached & reach::SIBLINGS != 0 && self.nodes[parent as usize].flags & flag::SUBTREE == 0 {
            // `:last-child` looks forward, so the previous element can change too. There can be text between.
            let list = &self.nodes[parent as usize].children;
            let from = if self.sheet.counts_back { 0 } else { list[..at].iter().rposition(|n| self.element(*n).is_some()).unwrap_or(at) };
            self.ordered_in.entry(parent).and_modify(|first| *first = from.min(*first)).or_insert(from);
            self.mark(parent, flag::BELOW);
        }
        if reached & reach::ANCESTORS != 0 {
            self.note_change(parent);
        }
    }

    /// Marks the siblings of what came and went since the last call. Later changes that move them begin further up.
    fn mark_siblings(&mut self) {
        for (parent, from) in std::mem::take(&mut self.ordered_in) {
            for index in from..self.nodes[parent as usize].children.len() {
                let sibling = self.nodes[parent as usize].children[index];
                if self.element(sibling).is_none() || self.nodes[sibling as usize].flags & flag::SUBTREE != 0 {
                    continue;
                }
                let deep = self.sheet.structure_asked.iter().any(|s| matches(self, s, sibling, None));
                self.mark(sibling, if deep { flag::SUBTREE } else { flag::STYLE });
            }
        }
    }

    /// Something in `parent` came, went or changed, so a `:has()` above can have another answer.
    fn note_change(&mut self, parent: NodeId) {
        if parent != NONE && self.changed_in.last() != Some(&parent) {
            self.changed_in.push(parent);
        }
    }

    /// Marks every element whose `:has()` can have another answer after the changes since the last call. A page comes in
    /// thousands of steps, so this looks at each element once and not at each step.
    fn mark_subjects(&mut self) {
        let subjects = std::mem::take(&mut self.sheet.has_subjects);
        let earlier = subjects.iter().any(|s| s.earlier);
        let mut seen = HashSet::new();
        for from in std::mem::take(&mut self.changed_in) {
            let mut up = from;
            while up != NONE && seen.insert(up) {
                self.mark_subject(up, &subjects, false);
                for index in 0..if earlier { self.nodes[up as usize].children.len() } else { 0 } {
                    self.mark_subject(self.nodes[up as usize].children[index], &subjects, true);
                }
                up = self.nodes[up as usize].parent;
            }
        }
        self.sheet.has_subjects = subjects;
    }

    /// Which of these parts of selectors are about `node` as it is now. A change restyles something beyond the element only where
    /// the answer is another one after it.
    fn answers(&self, node: NodeId, asked: &[u32]) -> Vec<bool> {
        asked.iter().map(|index| matches(self, &self.sheet.asked[*index as usize].selector, node, None)).collect()
    }

    fn reach_of(&self, node: NodeId, asked: &[u32], before: &[bool]) -> u8 {
        asked.iter().zip(before).map(|(index, was)| (&self.sheet.asked[*index as usize], was)).fold(0, |reached, (part, was)| {
            let more = reached | part.reached != reached && matches(self, &part.selector, node, None) != *was;
            if more { reached | part.reached } else { reached }
        })
    }

    /// The same as `asked_for` for a change of these states.
    fn asked_for_states(&self, node: NodeId, changed: u32) -> (u8, Vec<u32>) {
        let (mut always, mut asked, marked) = (0, Vec::new(), self.is_marked(node));
        for (_, reach) in self.sheet.state_reach.iter().enumerate().filter(|(bit, _)| changed & (1 << bit) != 0) {
            always |= reach.always;
            if !marked {
                asked.extend_from_slice(&reach.asked);
            }
        }
        (always, asked)
    }

    /// What a change of this attribute restyles for every element, and the parts of selectors that ask for it.
    fn asked_for(&self, node: NodeId, name: Atom, classes: &[Atom], id: Atom) -> (u8, Vec<u32>) {
        let (mut always, mut asked, marked) = (0, Vec::new(), self.is_marked(node));
        let mut note = |reach: Option<&Reach>| {
            let Some(reach) = reach else { return };
            always |= reach.always;
            if !marked {
                asked.extend_from_slice(&reach.asked);
            }
        };
        note(self.sheet.attr_reach.get(&name));
        if let Some(element) = self.element(node) {
            if name == self.names.class {
                let old = &element.classes;
                for class in old.iter().filter(|c| !classes.contains(c)).chain(classes.iter().filter(|c| !old.contains(c))) {
                    note(self.sheet.class_reach.get(class));
                }
            }
            if name == self.names.id {
                note(self.sheet.id_reach.get(&element.id));
                note(self.sheet.id_reach.get(&id));
            }
        }
        (always, asked)
    }

    /// Whether the element, what is in it and what comes after it are marked already, as in a page that is being built.
    fn is_marked(&self, node: NodeId) -> bool {
        let slot = &self.nodes[node as usize];
        slot.flags & flag::SUBTREE != 0 && (slot.parent == NONE || self.nodes[slot.parent as usize].flags & flag::SUBTREE != 0)
    }

    fn mark_subject(&mut self, node: NodeId, subjects: &[HasSubject], earlier: bool) {
        // A new element is marked already, with everything below it.
        let known = if self.nodes[node as usize].flags & flag::SUBTREE != 0 { reach::SELF | reach::DESCENDANTS } else { 0 };
        let mut reached = known;
        for subject in subjects.iter().filter(|s| s.earlier == earlier) {
            if reached | subject.reached != reached && matches(self, &subject.selector, node, None) {
                reached |= subject.reached;
            }
        }
        self.invalidate(node, reached & !known);
    }

    fn detach(&mut self, node: NodeId) -> bool {
        let parent = self.nodes[node as usize].parent;
        self.forget_subtree(node);
        if parent == NONE {
            return false;
        }
        let list = &mut self.nodes[parent as usize].children;
        let at = list.iter().position(|n| *n == node).unwrap_or(0);
        list.remove(at);
        self.follow_child(parent, node, at, false);
        self.nodes[node as usize].parent = NONE;
        self.follow_document(parent);
        self.structure_changed(parent, at);
        true
    }

    /// Removes and frees a subtree.
    pub fn remove(&mut self, id: u32) {
        let node = self.node_of(id);
        if node != NONE {
            self.detach(node);
            self.release(node);
        }
    }

    /// Takes a subtree out of the document and keeps it, so that it can be inserted again.
    pub fn take_out(&mut self, id: u32) {
        let node = self.node_of(id);
        if node != NONE {
            self.detach(node);
            self.drop_boxes(node);
            if node == self.root {
                self.root = NONE;
                self.layout_dirty = true;
            }
        }
    }

    /// Drops every box of a subtree that left its place. Inline elements have none, but what is in them can.
    fn drop_boxes(&mut self, node: NodeId) {
        let mut open = vec![node];
        while let Some(node) = open.pop() {
            self.drop_box(node);
            let slot = &self.nodes[node as usize];
            open.extend(slot.children.iter().chain(slot.pseudos.iter().filter(|p| **p != NONE)));
        }
    }

    /// Frees a subtree. A list instead of a call for each level: a document can be deeper than the stack.
    pub fn release(&mut self, node: NodeId) {
        let mut open = vec![node];
        let (mut moving, mut controls) = (false, false);
        while let Some(node) = open.pop() {
            let slot = &self.nodes[node as usize];
            if slot.flags & flag::LIVE != 0 {
                moving |= slot.flags & flag::MOVING != 0;
                controls |= slot.control.is_some();
                self.release_one(node, &mut open);
            }
        }
        // The slots go to other nodes soon, so no list may hold their numbers. One look for all: most of these lists are short, and
        // a page that goes has thousands of nodes.
        let nodes = &self.nodes;
        if moving {
            self.moving.retain(|n| !is_gone(nodes, *n));
            self.unseen.retain(|n| !is_gone(nodes, *n));
        }
        if controls {
            self.controls.retain(|n| !is_gone(nodes, *n));
        }
        self.containers.retain(|n| !is_gone(nodes, *n));
        self.forget_sights();
        self.forget_scroll();
        self.forget_gestures();
        self.forget_spots();
    }

    fn release_one(&mut self, node: NodeId, open: &mut Vec<NodeId>) {
        if !self.markers.is_empty() {
            self.markers.remove(&node);
        }
        if !self.marker_styles.is_empty() {
            self.marker_styles.remove(&node);
        }
        if self.root == node {
            self.root = NONE;
            self.layout_dirty = true;
        }
        let slot = &mut self.nodes[node as usize];
        slot.flags = 0;
        slot.effects = None;
        self.release_control(node);
        let slot = &mut self.nodes[node as usize];
        let public = std::mem::take(&mut slot.public);
        let holds = std::mem::take(&mut slot.hosted) != 0;
        open.extend(slot.children.drain(..).chain(slot.pseudos.into_iter().filter(|p| *p != NONE)));
        if public != 0 {
            self.ids[public as usize] = NONE;
        }
        if holds {
            self.host.let_go(public);
        }
        // A node that left this subtree a moment ago can still have its box in here.
        self.drop_box(node);
        self.free.push(node);
        self.old_nodes.push(node);
    }

    /// Gives back the memory of up to `most` boxes, and of as many nodes, that are gone. Returns how many wait at most.
    pub fn sweep(&mut self, most: usize) -> usize {
        self.old_boxes.truncate(self.old_boxes.len().saturating_sub(most));
        let rest = self.old_nodes.len().saturating_sub(most);
        for node in self.old_nodes.drain(rest..) {
            let slot = &mut self.nodes[node as usize];
            // It can be another node again.
            if slot.flags & flag::LIVE == 0 {
                (slot.element, slot.text, slot.inline, slot.children) = (None, None, None, Vec::new());
                slot.style = self.blank.clone();
            }
        }
        self.old_boxes.len().max(self.old_nodes.len())
    }

    pub fn set_text(&mut self, id: u32, text: &str) {
        let node = self.node_of(id);
        if node == NONE || self.nodes[node as usize].element.is_some() {
            return;
        }
        let old = self.nodes[node as usize].text.replace(text.into());
        self.follow_text_change(node);
        let parent = self.nodes[node as usize].parent;
        if parent != NONE {
            if old.is_none_or(|t| t.is_empty()) != text.is_empty() {
                self.invalidate(parent, self.sheet.empty_reach);
            }
            self.dirty_boxes(parent);
            self.follow_document(parent);
        }
    }

    pub fn set_attribute(&mut self, id: u32, name: &str, value: Option<&str>) {
        let name = self.atoms.intern(name);
        self.set_attribute_of(id, name, value.map(Into::into));
    }

    pub fn set_attribute_of(&mut self, id: u32, name: Atom, shared: Option<Rc<str>>) {
        let value = shared.as_deref();
        let node = self.node_of(id);
        if node == NONE || self.nodes[node as usize].element.is_none() {
            return;
        }
        let mut classes: Vec<Atom> = Vec::new();
        if name == self.names.class {
            for word in value.unwrap_or("").split_ascii_whitespace() {
                let atom = self.atoms.intern(word);
                if !classes.contains(&atom) {
                    classes.push(atom);
                }
            }
        }
        let is_id = name == self.names.id;
        let id_atom = if is_id { self.atoms.intern(value.unwrap_or("")) } else { 0 };
        let (mut reached, asked) = self.asked_for(node, name, &classes, id_atom);
        let before = self.answers(node, &asked);
        if self.attrs_asked.borrow().contains(&**self.atoms.name(name)) {
            reached |= reach::SELF;
        }
        if name == self.names.style {
            self.nodes[node as usize].inline =
                value.filter(|v| !v.trim().is_empty()).map(|v| parse_inline(v, &mut self.atoms));
            reached |= reach::SELF;
        }
        if name == self.names.width || name == self.names.height {
            reached |= reach::SELF;
            if self.shows_alt(node) {
                // The ratio is not in the style.
                self.dirty_layout(node);
            }
        }
        if name == self.names.lang {
            reached |= reach::SELF | reach::DESCENDANTS;
        }
        if let Some((_, bit)) = self.names.state_attrs.iter().find(|(n, _)| *n == name) {
            let bit = *bit;
            self.set_state(id, bit, value.is_some());
            if bit == state::OPEN && self.element(node).is_some_and(|e| e.tag == self.names.details) {
                self.dirty_boxes(node);
            }
        }
        // `start`, `reversed` and `value` give other numbers.
        if self.uses_counters && self.element(node).is_some_and(|e| e.tag == self.names.li || self.names.lists.contains(&e.tag)) {
            self.layout_dirty = true;
        }
        let Some(element) = self.nodes[node as usize].element.as_mut() else { return };
        if is_id {
            element.id = id_atom;
            if element.tag == self.names.symbol {
                self.symbols.insert(id_atom, node);
            }
        }
        if name == self.names.class {
            element.classes = classes;
        }
        element.attrs.retain(|(n, _)| *n != name);
        if let Some(value) = &shared {
            element.attrs.push((name, value.clone()));
        }
        self.invalidate(node, reached | self.reach_of(node, &asked, &before));
        if name == self.names.kind && self.nodes[node as usize].control.is_some() {
            // Check boxes and radio buttons can have `::before` and `::after`, like a plain box.
            let is_input = self.element(node).is_some_and(|e| e.tag == self.names.input);
            let plain = is_input && matches!(value, Some("checkbox" | "radio"));
            let flags = &mut self.nodes[node as usize].flags;
            *flags = if plain { *flags & !flag::REPLACED } else { *flags | flag::REPLACED };
            self.mark(node, flag::STYLE);
            self.dirty_boxes(node);
            self.redraw(node);
        }
        if self.is_drawing(node) {
            self.mark(node, flag::STYLE);
            self.dirty_layout(node);
        }
        self.redraw_drawing(node);
        self.follow_document(node);
        if self.parts_of(node).is_some() {
            self.follow_progress(node);
            self.redraw(node);
        }
        if self.nodes[node as usize].control.is_some() {
            self.refresh_control(node);
            if matches!(&**self.atoms.name(name), "rows" | "cols" | "size") {
                self.dirty_layout(node);
            }
        }
    }

    pub fn set_state(&mut self, id: u32, bits: u32, on: bool) {
        let node = self.node_of(id);
        if node != NONE {
            self.set_state_of(node, bits, on);
        }
    }

    pub fn set_state_of(&mut self, node: NodeId, bits: u32, on: bool) {
        let Some(old) = self.element(node).map(|e| e.state) else { return };
        let next = if on { old | bits } else { old & !bits };
        let (reached, asked) = self.asked_for_states(node, old ^ next);
        let before = self.answers(node, &asked);
        if let Some(element) = self.nodes[node as usize].element.as_mut() {
            element.state = next;
        }
        self.invalidate(node, reached | self.reach_of(node, &asked, &before));
        self.follow_look(node, old ^ next);
    }

    fn invalidate(&mut self, node: NodeId, reached: u8) {
        if reached & reach::DESCENDANTS != 0 {
            self.mark(node, flag::SUBTREE);
        } else if reached & reach::SELF != 0 {
            self.mark(node, flag::STYLE);
        }
        let parent = self.nodes[node as usize].parent;
        if reached & (reach::SIBLINGS | reach::NEXT) != 0 && parent != NONE {
            let list = &self.nodes[parent as usize].children;
            for index in list.iter().position(|n| *n == node).map_or(0, |at| at + 1)..list.len() {
                let sibling = self.nodes[parent as usize].children[index];
                if self.element(sibling).is_none() {
                    continue;
                }
                self.mark(sibling, flag::SUBTREE);
                if reached & reach::SIBLINGS == 0 {
                    break;
                }
            }
        }
        if reached & reach::ANCESTORS != 0 {
            self.note_change(parent);
        }
    }

    pub fn mark(&mut self, node: NodeId, bits: u8) {
        self.nodes[node as usize].flags |= bits;
        let mut up = self.nodes[node as usize].parent;
        while up != NONE && self.nodes[up as usize].flags & flag::BELOW == 0 {
            self.nodes[up as usize].flags |= flag::BELOW;
            up = self.nodes[up as usize].parent;
        }
    }

    // ------------------------------------------------------------ restyle

    pub fn restyle(&mut self) {
        if self.root == NONE {
            // The next root gets every style anew.
            self.changed_in.clear();
            self.ordered_in.clear();
            return;
        }
        self.mark_siblings();
        self.mark_subjects();
        // Most of the shared styles belong to a page that is gone.
        if self.share.len().max(self.places.set_count()) > 4096.max(2 * (self.nodes.len() - self.free.len())) {
            self.forget_shared();
        }
        self.sweep_calcs();
        let blank = self.blank.clone();
        self.places.next_update();
        self.restyle_node(self.root, &blank, Ask::Marked, 0);
    }

    /// The key of a shared style is the address of its rules, so both go together.
    fn forget_shared(&mut self) {
        self.share.clear();
        self.handed.forget();
        self.places.forget_rules();
    }

    /// Forgets the `calc()` values that no style has. Movements and changing styles make new ones all the time.
    fn sweep_calcs(&mut self) {
        let calcs = self.calcs.clone();
        if !calcs.borrow().is_full() {
            return;
        }
        self.forget_shared();
        let mut seen: HashSet<*const Style> = HashSet::new();
        let mut used = HashSet::new();
        for node in &self.nodes {
            for style in std::iter::once(&node.style).chain(node.effects.iter().flat_map(|e| e.styles())) {
                if seen.insert(Rc::as_ptr(style)) {
                    style::calcs_of(&style.layout, &mut |h| {
                        used.insert(h);
                    });
                }
            }
            if let Some(limits) = node.layout.as_deref().and_then(|l| l.limits.as_deref()) {
                style::calcs_of(limits, &mut |h| {
                    used.insert(h);
                });
            }
        }
        calcs.borrow_mut().sweep(&used);
    }

    fn restyle_node(&mut self, node: NodeId, parent_style: &Rc<Style>, ask: Ask, depth: usize) {
        let flags = self.nodes[node as usize].flags;
        if ask == Ask::Marked && flags & (flag::STYLE | flag::SUBTREE | flag::BELOW) == 0 {
            return;
        }
        self.nodes[node as usize].flags &= !(flag::STYLE | flag::SUBTREE | flag::BELOW);
        let kind = self.nodes[node as usize].kind;
        if kind != Kind::Element {
            // Text takes the parent's style; only the inherited part matters.
            self.nodes[node as usize].style = parent_style.clone();
            return;
        }
        let mut deep = flags & flag::SUBTREE != 0;
        let mut below = if deep { Ask::All } else { Ask::Marked };
        if ask == Ask::All || flags & (flag::STYLE | flag::SUBTREE) != 0 {
            let old = self.nodes[node as usize].style.clone();
            self.enter_place(node);
            let next = self.compute(node, parent_style, 0).unwrap_or_else(|| self.blank.clone());
            let next = self.move_to_page(node, next);
            let next = if self.nodes[node as usize].flags & flag::TOP != 0 { Self::lifted(next) } else { next };
            let next = if depth < DEEPEST { next } else { Rc::new(Style { outer: Outer::None, ..(*next).clone() }) };
            let next = self.move_to(node, next);
            if !Rc::ptr_eq(&old, &next) {
                below = below.max(Self::ask_below(&old, &next));
                self.changed(node, &old, &next);
                if old.text != next.text {
                    self.restyle_anonymous(node, &old, &next);
                }
            }
            self.nodes[node as usize].style = next;
            self.note_island(node);
            self.note_container(node);
            if node == self.root {
                let rem = self.nodes[node as usize].style.text.size;
                if rem != self.rem {
                    self.rem = rem;
                    self.forget_shared();
                    // Also below an element that has the same style as before.
                    (deep, below) = (true, Ask::All);
                }
            }
            self.restyle_pseudos(node);
            if self.nodes[node as usize].style.list_item || !self.marker_styles.is_empty() {
                self.restyle_marker(node);
            }
            self.leave_place();
            // The rules of the parts can change without the style of the control.
            if self.parts_of(node).is_some() {
                self.redraw(node);
            }
        } else if ask == Ask::Handed {
            below = self.hand_down(node, parent_style);
        }
        if depth >= DEEPEST {
            return;
        }
        let style = self.nodes[node as usize].style.clone();
        for index in 0..self.nodes[node as usize].children.len() {
            let child = self.nodes[node as usize].children[index];
            if deep {
                self.nodes[child as usize].flags |= flag::SUBTREE;
            }
            self.restyle_node(child, &style, below, depth + 1);
        }
    }

    /// The `body` of the page, if it has one.
    pub fn body(&self) -> NodeId {
        let is_body = |n: &&NodeId| self.nodes[**n as usize].element.as_ref().is_some_and(|e| e.tag == self.names.body);
        let children = self.nodes.get(self.root as usize).map_or(&[][..], |root| &root.children);
        children.iter().find(is_body).copied().unwrap_or(NONE)
    }

    /// The background of `html`, or else of `body`, belongs to the whole page. Without one the node is `NONE`.
    pub fn page_background(&self) -> (NodeId, Rgba) {
        let shown = |node: NodeId| self.nodes.get(node as usize).map(|n| (node, n.style.background)).filter(|(_, color)| color.a > 0.0);
        shown(self.root).or_else(|| shown(self.body())).unwrap_or((NONE, Rgba::TRANSPARENT))
    }

    /// `overflow` of `html`, or else of `body`, belongs to the whole page.
    fn move_to_page(&mut self, node: NodeId, style: Rc<Style>) -> Rc<Style> {
        let is_body = self.nodes[node as usize].parent == self.root
            && self.nodes[node as usize].element.as_ref().is_some_and(|e| e.tag == self.names.body);
        if node != self.root && !is_body {
            return style;
        }
        let mut own = (*style).clone();
        let slot = usize::from(is_body);
        if slot == 0 || self.page_overflow[0] == PAGE_VISIBLE {
            self.page_overflow[slot] = std::mem::replace(&mut own.layout.overflow, PAGE_VISIBLE);
            own.clips = false;
        }
        Rc::new(own)
    }

    /// A box in the top layer is always out of flow.
    fn lifted(style: Rc<Style>) -> Rc<Style> {
        if style.outer == Outer::None || style.layout.position.is_out_of_flow() {
            return style;
        }
        let mut own = (*style).clone();
        own.layout.position = taffy::style::Position::Fixed;
        own.outer = Outer::Block;
        Rc::new(own)
    }

    /// Boxes of the top layer, in paint order.
    fn top_boxes(&self) -> Vec<NodeId> {
        let shown = |n: &NodeId| *n != NONE && self.nodes[*n as usize].style.outer != Outer::None;
        self.input.top.iter().flat_map(|t| [self.nodes[t.node as usize].pseudos[2], t.node]).filter(shown).collect()
    }

    /// Anonymous boxes hold the inherited values of their owner.
    pub fn restyle_anonymous(&mut self, node: NodeId, old: &Style, next: &Style) {
        let anonymous = self.nodes[node as usize].layout.as_ref().map(|l| l.anonymous.clone()).unwrap_or_default();
        for child in anonymous {
            self.nodes[child as usize].style = Self::anonymous_style(next);
            if !old.text.same_layout(&next.text) {
                self.forget_size(child);
            }
        }
    }

    /// Whether a box out of the flow that was inline-level is next to the blocks of `node`, in no line.
    fn has_loose_inline(&self, node: NodeId) -> bool {
        let boxes = self.nodes[node as usize].layout.as_ref().map_or(&[][..], |l| &l.boxes);
        boxes.iter().any(|&n| self.nodes[n as usize].style.was_inline)
    }

    fn anonymous_style(owner: &Style) -> Rc<Style> {
        let mut style = style::initial(owner.text.clone(), None);
        style.outer = Outer::Block;
        Rc::new(style)
    }

    pub fn placeholder_style(&mut self, node: NodeId) -> Option<Rc<Style>> {
        let own = self.nodes[node as usize].style.clone();
        self.compute(node, &own, 3)
    }

    pub fn restyle_pseudos(&mut self, node: NodeId) {
        let host_style = self.nodes[node as usize].style.clone();
        let on_top = self.nodes[node as usize].flags & flag::TOP != 0 && host_style.outer != Outer::None;
        for slot in 0..3 {
            let backdrop = slot == 2;
            let style = if backdrop {
                if on_top { self.compute(node, &host_style, 4) } else { None }
            } else {
                self.compute(node, &host_style, slot as u8 + 1).filter(|s| s.content.is_some())
            };
            let style = style.filter(|s| s.outer != Outer::None);
            let owner = if backdrop { self.root } else { node };
            let old = self.nodes[node as usize].pseudos[slot];
            match (style, old) {
                (None, NONE) => {}
                (None, old) => {
                    self.nodes[node as usize].pseudos[slot] = NONE;
                    self.release(old);
                    self.dirty_boxes(owner);
                }
                (Some(style), old) => {
                    let pseudo = if old == NONE { self.alloc(Kind::Pseudo) } else { old };
                    let before = self.nodes[pseudo as usize].style.clone();
                    self.nodes[pseudo as usize].parent = node;
                    let style = self.move_to(pseudo, style);
                    // `count` writes the numbers, and only when a layout comes: keep the old ones until then.
                    let counts = style.counters.as_deref().is_some_and(|c| !c.content.is_empty());
                    if !counts || old == NONE {
                        self.nodes[pseudo as usize].text = if backdrop { Some("".into()) } else { style.content.clone() };
                    }
                    self.nodes[pseudo as usize].flags &= !(flag::STYLE | flag::SUBTREE);
                    if backdrop {
                        self.nodes[pseudo as usize].flags |= flag::TOP;
                    }
                    self.nodes[node as usize].pseudos[slot] = pseudo;
                    if old == NONE {
                        self.dirty_boxes(owner);
                    } else {
                        self.changed(pseudo, &before, &style);
                    }
                    self.nodes[pseudo as usize].style = style;
                    self.note_island(pseudo);
                }
            }
        }
    }

    pub fn changed(&mut self, node: NodeId, old: &Style, next: &Style) {
        let change = if old.outer != next.outer
            || old.was_inline != next.was_inline
            || old.floats != next.floats
            || old.layout.display != next.layout.display
            || old.layout.position.is_out_of_flow() != next.layout.position.is_out_of_flow()
            || old.content != next.content
            || old.counters != next.counters
            || old.order != next.order
            || old.text.case != next.text.case
            || old.text.preserve != next.text.preserve
            || (old.list_item || next.list_item) && old.marker() != next.marker()
            // An anonymous box holds the text.
            || (matches!(next.layout.display, Display::Flex | Display::Grid)
                && (self.nodes[node as usize].kind == Kind::Pseudo || self.shows_alt(node))
                && !old.same_layout(next))
            // An empty line begins elsewhere now, and a box that stands in none gets one. See `collect_boxes`.
            || (next.text.align.moves() && !old.text.align.moves() && self.has_loose_inline(node))
            // The run list of the block holds the margins and paddings of its inline elements.
            || (self.nodes[node as usize].layout.is_none() && old.layout != next.layout)
        {
            Change::Boxes
        } else if !old.same_layout(next) {
            Change::Layout
        } else if old.text.visible != next.text.visible || !std::ptr::eq(old, next) {
            Change::Paint
        } else {
            Change::None
        };
        if !matches!(change, Change::None) {
            self.redraw_drawing(node);
        }
        if old.text.is_selectable() != next.text.is_selectable() {
            self.refresh_selection();
        }
        match change {
            Change::None => {}
            Change::Paint => {
                self.paint_dirty = true;
                // It can be a transform.
                self.sights.stir();
            }
            Change::Layout => self.dirty_layout(node),
            Change::Boxes => {
                self.dirty_boxes(node);
                let parent = self.nodes[node as usize].parent;
                if parent != NONE {
                    self.dirty_boxes(parent);
                }
            }
        }
    }

    /// Collects the layout children of `node` again before the next layout.
    pub fn dirty_boxes(&mut self, node: NodeId) {
        let mut owner = node;
        // `display: contents` and inline elements have no box: their nearest box collects for them.
        while owner != NONE && self.nodes[owner as usize].layout.is_none() && self.nodes[owner as usize].parent != NONE {
            self.nodes[owner as usize].flags |= flag::BOXES;
            owner = self.nodes[owner as usize].parent;
        }
        if owner != NONE {
            self.nodes[owner as usize].flags |= flag::BOXES;
            self.dirty_layout(owner);
        }
        self.layout_dirty = true;
    }

    /// Drops cached sizes from `node` up to the root.
    pub fn dirty_layout(&mut self, node: NodeId) {
        self.layout_dirty = true;
        let mut up = node;
        while up != NONE {
            let slot = &self.nodes[up as usize];
            let (parent, wrapper, anonymous) = (slot.parent, slot.box_parent, slot.kind == Kind::Anonymous);
            self.forget_size(up);
            // `box_parent` can be out of date: until the next layout, and in a text without a box for longer. The document tree is
            // always right, so climb that one, and take the anonymous boxes along the way. The number of one that is gone can
            // belong to another box by now, and that one has to stay as it is, because nothing would lay it out again.
            let wrapped = wrapper != NONE && self.nodes[wrapper as usize].kind == Kind::Anonymous && self.is_inside(up, self.nodes[wrapper as usize].box_parent);
            if wrapped {
                self.forget_size(wrapper);
            }
            up = if anonymous { wrapper } else { parent };
        }
    }

    fn forget_size(&mut self, node: NodeId) {
        if let Some(state) = self.nodes[node as usize].layout.as_mut() {
            state.forget();
            if let Some(ifc) = state.ifc.as_mut() {
                ifc.stale = true;
            }
        }
    }

    // ------------------------------------------------------------ cascade

    /// Computed style of an element (`pseudo` 0) or one of its pseudo elements.
    pub fn compute(&mut self, node: NodeId, parent: &Rc<Style>, pseudo: u8) -> Option<Rc<Style>> {
        self.stats.styled += 1;
        let matched = self.rules_of(node, pseudo);
        if pseudo != 0 && matched.ids().is_empty() {
            return None;
        }
        // `::before` and `::after` make no box without a `content`, and a reset gives every element rules for them.
        if matches!(pseudo, 1 | 2) && !matched.ids().iter().any(|r| self.sheet.rules[*r as usize].has_content) {
            return None;
        }
        let inline = if pseudo == 0 { self.nodes[node as usize].inline.clone() } else { None };
        let alt = pseudo == 0 && self.shows_alt(node);
        let replaced = pseudo == 0 && (alt || self.nodes[node as usize].flags & flag::REPLACED != 0);
        let mut hints = if replaced { self.size_hints(node) } else { [None; 3] };
        if alt {
            // `layout_alt` uses the ratio: the text can need more room than it gives.
            hints[2] = None;
        }
        let container = self.container_size(node, pseudo);
        let key = ShareKey {
            container: container.map(f32::to_bits),
            parent: Rc::as_ptr(parent) as usize,
            rules: matched,
            pseudo,
            extra: u64::from(replaced) | hints.iter().fold(0u64, |h, v| h.wrapping_mul(1_000_003) ^ u64::from(v.map_or(1, f32::to_bits))) << 1,
        };
        let own_language = pseudo == 0 && self.nodes[node as usize].element.as_ref().is_some_and(|e| e.attrs.iter().any(|(name, _)| *name == self.names.lang));
        // The root is a block without a word in the style sheet, unlike its children with the same style.
        let sharable = inline.is_none() && !alt && !own_language && node != self.root;
        if sharable {
            if let Some((_, style)) = self.share.get(&key) {
                self.stats.shared += 1;
                return Some(style.clone());
            }
        }
        let decls: Vec<(Rc<[Decl]>, bool)> =
            key.rules.ids().iter().map(|r| &self.sheet.rules[*r as usize]).map(|r| (r.decls.clone(), r.has_important)).collect();
        self.asked_attr.set(false);
        let mut style = self.cascade(node, parent, key.rules.ids(), &decls, inline.as_deref(), pseudo, replaced && !alt, hints, container);
        // What does not fit into a picture is cut off, also when it is a text.
        style.clips |= alt;
        if alt && style.outer == Outer::Inline && style.layout.display == Display::Block {
            // An inline box has no size of its own, also not from the attributes.
            style.layout.size = taffy::geometry::Size::auto();
        }
        let style = Rc::new(style);
        self.uses_counters |= style.counters.is_some() || crate::lists::counts(&style);
        // Every element with this key asks for the same attributes, so none of them finds a style here.
        if sharable && !self.asked_attr.get() {
            self.share.insert(key, (parent.clone(), style.clone()));
        }
        Some(style)
    }

    /// `width` and `height` attributes act as presentational hints. The third value is the ratio of the sides.
    pub(crate) fn size_hints(&self, node: NodeId) -> [Option<f32>; 3] {
        let Some(element) = self.element(node) else { return [None; 3] };
        let [width, height] = [self.names.width, self.names.height].map(|name| {
            let (_, value) = element.attrs.iter().find(|(n, _)| *n == name)?;
            value.trim_end_matches("px").parse::<f32>().ok()
        });
        let ratio = |w: f32, h: f32| (w > 0.0 && h > 0.0).then(|| w / h);
        let ratio = match (self.nodes[node as usize].natural, width, height) {
            // The size of a text control does not come from a picture.
            _ if self.nodes[node as usize].control.is_some() => None,
            (Some(natural), ..) if !self.shows_alt(node) => ratio(natural.width, natural.height),
            (_, Some(w), Some(h)) => ratio(w, h),
            // The view box of a drawing helps out where an attribute is missing.
            _ if self.is_drawing(node) => self.view_box(node).and_then(|b| ratio(b[2], b[3])),
            _ => None,
        };
        [width, height, ratio]
    }

    #[allow(clippy::too_many_arguments)]
    fn cascade(
        &mut self,
        node: NodeId,
        parent: &Rc<Style>,
        rules: &[u32],
        decls: &[(Rc<[Decl]>, bool)],
        inline: Option<&[Decl]>,
        pseudo: u8,
        replaced: bool,
        hints: [Option<f32>; 3],
        container: [f32; 2],
    ) -> Style {
        // Normal declarations rise through the layers; important ones fall.
        let mut order: Vec<&Decl> = Vec::with_capacity(64);
        for (list, _) in decls {
            order.extend(list.iter().filter(|d| !d.important));
        }
        order.extend(inline.into_iter().flatten().filter(|d| !d.important));
        if decls.iter().any(|(_, important)| *important) || inline.is_some_and(|l| l.iter().any(|d| d.important)) {
            let mut important: Vec<(i64, usize)> = decls
                .iter()
                .enumerate()
                .filter(|(_, (_, important))| *important)
                .map(|(index, _)| (-i64::from(self.sheet.rules[rules[index] as usize].layer), index))
                .collect();
            important.sort_unstable();
            for (_, index) in important {
                order.extend(decls[index].0.iter().filter(|d| d.important));
            }
            order.extend(inline.into_iter().flatten().filter(|d| d.important));
        }

        let vars = self.custom_properties(node, parent, &order);
        let mut style = style::initial(parent.text.clone(), vars.0.clone());
        style.layout.direction = parent.layout.direction;
        if let Some((_, lang)) = self.nodes[node as usize].element.as_ref().and_then(|e| e.attrs.iter().find(|(name, _)| *name == self.names.lang)) {
            style.text.lang = lang.clone();
        }
        let mut units = self.units(parent.text.size, container);
        let is_root = pseudo == 0 && node == self.root;
        for (hint, size) in hints.iter().zip([true, false]) {
            if let Some(v) = hint {
                let value = taffy::style::Dimension::length(*v);
                if size { style.layout.size.width = value } else { style.layout.size.height = value }
            }
        }
        let calcs = self.calcs.clone();
        let mut calcs = calcs.borrow_mut();
        // Font size first (`em`), then colour (`currentcolor`), then the rest.
        for pass in 0..3 {
            for decl in &order {
                let wanted = match decl.prop {
                    Prop::Custom => continue,
                    Prop::FontSize | Prop::Font => 0,
                    Prop::Color | Prop::Direction => 1,
                    _ => 2,
                };
                // `font` also sets the line height, so it counts again in its place among the rest.
                let again = pass == 2 && matches!(decl.prop, Prop::Font | Prop::FontSize);
                if wanted != pass && !again {
                    continue;
                }
                if is_root {
                    // The root gives `rem` its size, so its own font size counts from the initial one.
                    units.rem = if wanted == 0 { parent.text.size } else { style.text.size };
                }
                let resolved: Vec<Tok>;
                let toks: &[Tok] = if decl.has_var {
                    match value::substitute(&decl.value, &mut |f, name| self.lookup(node, vars.0.as_deref(), vars.1, f, name)) {
                        Some(list) => {
                            resolved = list;
                            &resolved
                        }
                        // Invalid at computed-value time behaves as `unset`.
                        None => {
                            let unset = [Tok::Ident("unset".into())];
                            let mut cx = Cx { units, parent, calcs: &mut calcs, atoms: &self.atoms };
                            style::apply(&mut style, decl.prop, &unset, &mut cx);
                            continue;
                        }
                    }
                } else {
                    &decl.value
                };
                let mut cx = Cx { units, parent, calcs: &mut calcs, atoms: &self.atoms };
                style::apply(&mut style, decl.prop, toks, &mut cx);
            }
            if pass == 0 {
                units.em = style.text.size;
            }
            if pass == 1 {
                style.border_color = [style.text.color; 4];
                style.outline_color = style.text.color;
            }
        }
        // A picture out of the flow that has two sizes of its own needs no ratio, and Taffy would carry `max-width` over to
        // its height. Percentages count from a known height there.
        let sized = style.layout.position.is_out_of_flow()
            && [style.layout.size.width, style.layout.size.height].iter().all(|v| {
                let raw = v.into_raw();
                raw.tag() == taffy::CompactLength::LENGTH_TAG || raw.uses_percentage()
            });
        if style.layout.aspect_ratio.is_none() && !sized {
            style.layout.aspect_ratio = hints[2];
        }
        if pseudo == 0 && self.element(node).is_some_and(|e| e.tag == self.names.progress) {
            let looks = |d: &Decl| ["border", "background"].iter().any(|p| d.prop.name().starts_with(p));
            let by_page = |index: usize| self.sheet.rules[rules[index] as usize].layer > 0;
            // Browsers give up the look of the system also where the page sets the border to nothing, as Tailwind does.
            style.plain |= inline.is_some_and(|l| l.iter().any(looks))
                || decls.iter().enumerate().any(|(index, (list, _))| by_page(index) && list.iter().any(looks));
        }
        // Controls fill the area of a grid and the space between two insets as other boxes do, and pictures keep their size.
        let fills = style.layout.position.is_out_of_flow() || parent.layout.display == Display::Grid;
        let control = self.nodes[node as usize].control.is_some();
        style.layout.item_is_replaced = replaced && !(fills && control);
        style.layout.item_is_compressible_replaced = replaced;
        // A control with a width in percent shrinks in a flex row. Taffy asks for this property only in blocks and grids.
        let size = &style.layout.size.width;
        if pseudo == 0 && control && parent.layout.display == Display::Flex && style.layout.min_size.width.is_auto() && size.into_raw().uses_percentage() {
            style.layout.min_size.width = LengthPercentageAuto::length(0.0);
        }
        let in_rows = matches!(parent.layout.display, Display::Flex | Display::Grid);
        style::finish(&mut style, in_rows || is_root, self.pixel_ratio);
        let toggles = pseudo == 0 && !style.plain && self.toggle(node).is_some();
        if toggles {
            let TStyle { size, min_size, .. } = &mut style.layout;
            for (size, least) in [(size.width, &mut min_size.width), (size.height, &mut min_size.height)] {
                if size.is_auto() && least.is_auto() {
                    *least = LengthPercentageAuto::length(TOGGLE_SIZE);
                }
            }
        }
        // A button as a block is as wide as its content, also as a flex box or a grid. So is a check box.
        let is_button = pseudo == 0 && self.element(node).is_some_and(|e| e.tag == self.names.button);
        if (is_button || toggles) && !in_rows && style.outer == Outer::Block && !style.layout.position.is_out_of_flow() && style.layout.size.width.is_auto() {
            style.layout.size.width = Dimension::fit_content();
        }
        style
    }

    /// The element's custom properties, and whether it has a level of its own.
    fn custom_properties(&self, node: NodeId, parent: &Rc<Style>, order: &[&Decl]) -> (Option<Rc<Vars>>, bool) {
        let mut own: Vec<(Atom, &Toks, bool)> = Vec::new();
        for decl in order.iter().filter(|d| d.prop == Prop::Custom) {
            match own.iter_mut().find(|(n, ..)| *n == decl.name) {
                Some(entry) => *entry = (decl.name, &decl.value, decl.has_var),
                None => own.push((decl.name, &decl.value, decl.has_var)),
            }
        }
        if own.is_empty() {
            return (parent.vars.clone(), false);
        }
        own.sort_unstable_by_key(|(name, ..)| *name);
        let mut done: Vec<Option<Option<Toks>>> = vec![None; own.len()];
        for index in 0..own.len() {
            self.resolve_custom(node, parent, &own, &mut done, &mut vec![false; own.len()], index);
        }
        let own = own.iter().zip(done).map(|((name, ..), value)| (*name, value.flatten())).collect();
        (Some(Rc::new(Vars { parent: parent.vars.clone(), own })), true)
    }

    fn resolve_custom(
        &self,
        node: NodeId,
        parent: &Rc<Style>,
        own: &[(Atom, &Toks, bool)],
        done: &mut Vec<Option<Option<Toks>>>,
        visiting: &mut Vec<bool>,
        index: usize,
    ) -> Option<Toks> {
        if let Some(value) = &done[index] {
            return value.clone();
        }
        // A cycle makes every property in it invalid.
        if visiting[index] {
            return None;
        }
        visiting[index] = true;
        let (name, toks, has_var) = own[index];
        let value = if let [Tok::Ident(word)] = &toks[..] {
            match &**word {
                "initial" => self.sheet.registered.get(&name).and_then(|r| r.initial.clone()),
                "inherit" | "unset" => parent.vars.as_ref().and_then(|v| v.find(name)).cloned().flatten(),
                _ => Some(toks.clone()),
            }
        } else if !has_var {
            Some(toks.clone())
        } else {
            value::substitute(toks, &mut |function, key| {
                let atom = self.atoms.get(key);
                match atom.and_then(|a| own.binary_search_by_key(&a, |(n, ..)| *n).ok()) {
                    Some(other) if function == "var" => self.resolve_custom(node, parent, own, done, visiting, other),
                    _ => self.lookup(node, parent.vars.as_deref(), false, function, key),
                }
            })
            .map(Into::into)
        };
        visiting[index] = false;
        done[index] = Some(value.clone());
        value
    }

    pub fn lookup(&self, node: NodeId, vars: Option<&Vars>, own_level: bool, function: &str, key: &str) -> Option<Toks> {
        if function == "env" {
            let side = ["safe-area-inset-top", "safe-area-inset-right", "safe-area-inset-bottom", "safe-area-inset-left"].iter().position(|n| *n == key)?;
            return Some(Rc::new([Tok::Dim(self.safe_area[side], Unit::Px)]));
        }
        if function == "attr" {
            self.asked_attr.set(true);
            if !self.attrs_asked.borrow().contains(key) {
                self.attrs_asked.borrow_mut().insert(key.into());
            }
        }
        let atom = self.atoms.get(key)?;
        if function == "attr" {
            let (_, value) = self.element(node)?.attrs.iter().find(|(n, _)| *n == atom)?;
            return Some(Rc::new([Tok::Str(value.clone())]));
        }
        if function != "var" {
            return None;
        }
        let registered = self.sheet.registered.get(&atom);
        let found = match (registered, vars) {
            // A non-inherited property is visible only where it is declared.
            (Some(r), Some(vars)) if !r.inherits => {
                if own_level { vars.own.binary_search_by_key(&atom, |(n, _)| *n).ok().map(|i| &vars.own[i].1) } else { None }
            }
            (_, Some(vars)) => vars.find(atom),
            (_, None) => None,
        };
        match found {
            Some(value) => value.clone(),
            None => registered.and_then(|r| r.initial.clone()),
        }
    }

    // ------------------------------------------------------------ boxes

    pub fn is_br(&self, node: NodeId) -> bool {
        self.element(node).is_some_and(|e| e.tag == self.names.br)
    }

    /// The only child of a closed `<details>` that shows, its first `<summary>`, or `NONE` when it has none. A rule cannot hide a
    /// text, and one with `:first-of-type` would look at the siblings of every new node of a document.
    pub fn only_child(&self, node: NodeId) -> Option<NodeId> {
        let has_tag = |node: NodeId, tag: Atom| self.element(node).is_some_and(|e| e.tag == tag);
        if !has_tag(node, self.names.details) || self.has_state(node, state::OPEN) {
            return None;
        }
        Some(self.nodes[node as usize].children.iter().copied().find(|n| has_tag(*n, self.names.summary)).unwrap_or(NONE))
    }

    /// Flat list of the nodes that make boxes or inline content under `node`.
    pub fn flat_children(&self, node: NodeId, out: &mut Vec<NodeId>) {
        let slot = &self.nodes[node as usize];
        if slot.pseudos[0] != NONE {
            out.push(slot.pseudos[0]);
        }
        let only = self.only_child(node);
        for &child in &slot.children {
            let child_slot = &self.nodes[child as usize];
            match child_slot.kind {
                Kind::Comment => {}
                _ if only.is_some_and(|only| only != child) => {}
                Kind::Text => out.push(child),
                // The root collects the top layer.
                _ if child_slot.flags & flag::TOP != 0 => {}
                _ => match child_slot.style.outer {
                    Outer::None => {}
                    Outer::Contents => self.flat_children(child, out),
                    _ => out.push(child),
                },
            }
        }
        if slot.pseudos[1] != NONE {
            out.push(slot.pseudos[1]);
        }
    }

    pub fn ensure_box(&mut self, node: NodeId, parent: NodeId) {
        let slot = &mut self.nodes[node as usize];
        slot.box_parent = parent;
        if slot.layout.is_none() {
            slot.layout = Some(Box::new(BoxState { hoisted_by: NONE, legend: NONE, ..BoxState::default() }));
            slot.flags |= flag::BOXES;
        }
    }

    /// Removes the box of `node` and the boxes below it. The nodes stay.
    pub fn drop_box(&mut self, node: NodeId) {
        if let Some(state) = self.nodes[node as usize].layout.take() {
            // The parent goes first: Godot looks for a child in the list of its parent, one by one.
            for item in [state.sleeve.as_ref().map_or(0, |s| s.item), state.item, state.parts, state.front] {
                if item != 0 {
                    self.host.free_item(item);
                }
            }
            for &child in &state.boxes {
                if self.nodes[child as usize].box_parent == node && self.nodes[child as usize].kind != Kind::Anonymous {
                    self.drop_box(child);
                }
            }
            for &anonymous in &state.anonymous {
                self.drop_box(anonymous);
            }
            if let Some(ifc) = &state.ifc {
                self.free_text(ifc);
            }
            for &anonymous in &state.anonymous {
                // Its run list points at nodes that somebody else owns.
                self.nodes[anonymous as usize].children.clear();
                self.release(anonymous);
            }
            self.old_boxes.push(state);
        }
        self.nodes[node as usize].box_parent = NONE;
    }

    /// Builds the layout children of `node`, and of everything below that changed.
    pub fn build_boxes(&mut self, node: NodeId) {
        if self.nodes[node as usize].flags & flag::BOXES != 0 {
            self.nodes[node as usize].flags &= !flag::BOXES;
            self.stats.boxes_built += 1;
            self.collect_boxes(node);
        }
        let count = match self.nodes[node as usize].layout.as_deref() {
            // A change drops the sizes of every box around it, so nothing changed in a box that still knows its size.
            Some(state) if state.cache.is_empty() => state.boxes.len(),
            _ => 0,
        };
        for index in 0..count {
            let child = self.nodes[node as usize].layout.as_ref().map_or(NONE, |l| l.boxes[index]);
            if child != NONE {
                self.build_boxes(child);
            }
        }
    }

    fn collect_boxes(&mut self, node: NodeId) {
        let Some(state) = self.nodes[node as usize].layout.as_mut() else { return };
        let before = std::mem::take(&mut state.boxes);
        let mut spare = std::mem::take(&mut state.anonymous);
        let old = state.ifc.take();
        let kind = self.nodes[node as usize].kind;
        let mut boxes = Vec::new();
        let mut used = Vec::new();
        let mut ifc: Option<Ifc> = None;
        let mut legend = NONE;
        if self.nodes[node as usize].flags & flag::REPLACED == 0 {
            let mut flat = Vec::new();
            match kind {
                // The run list of an anonymous box is set by its owner.
                Kind::Anonymous => flat = self.nodes[node as usize].children.clone(),
                Kind::Pseudo => {}
                Kind::Element if self.shows_alt(node) => {}
                _ => self.flat_children(node, &mut flat),
            }
            // The first block `<legend>` of a `<fieldset>` is no part of its content.
            if self.element(node).is_some_and(|e| e.tag == self.names.fieldset) {
                let at = flat.iter().position(|n| {
                    let style = &self.nodes[*n as usize].style;
                    self.element(*n).is_some_and(|e| e.tag == self.names.legend) && style.outer == Outer::Block && !style.floats && !style.layout.position.is_out_of_flow()
                });
                legend = at.map_or(NONE, |at| flat.remove(at));
            }
            let style = self.nodes[node as usize].style.clone();
            // A marker inside is the start of the first line.
            if kind == Kind::Element && !self.shows_alt(node) && style.marker().is_some_and(|m| m.inside) {
                flat.insert(0, node);
            }
            let items = matches!(style.layout.display, Display::Flex | Display::Grid) && kind != Kind::Anonymous;
            let own_text = kind == Kind::Pseudo || self.shows_alt(node);
            // The text of a flex or grid box is an item, also where the text is no node.
            let wraps = own_text && items && self.nodes[node as usize].text.as_deref().is_some_and(|t| !t.is_empty());
            if wraps {
                flat.push(node);
            }
            let wrapped = kind == Kind::Anonymous && flat.first() == Some(&self.nodes[node as usize].box_parent);
            if wrapped {
                ifc = Some(self.gather(node, &flat, &mut boxes));
            } else if own_text && !wraps {
                ifc = Some(self.gather(node, &[node], &mut boxes));
            } else {
                let blocky = |e: &Engine, n: NodeId| {
                    let s = &e.nodes[n as usize];
                    s.kind != Kind::Text && s.style.outer == Outer::Block && !s.style.layout.position.is_out_of_flow()
                };
                let top = if node == self.root { self.top_boxes() } else { Vec::new() };
                let mixed = items || !top.is_empty() || flat.iter().any(|n| blocky(self, *n));
                if mixed {
                    let mut run: Vec<NodeId> = Vec::new();
                    let visible = |e: &Engine, run: &[NodeId]| {
                        run.iter().any(|n| {
                            let s = &e.nodes[*n as usize];
                            s.kind != Kind::Text || s.text.as_deref().is_some_and(|t| !t.trim().is_empty() || s.style.text.preserve && !t.is_empty())
                        })
                    };
                    let mut flush = |e: &mut Engine, run: &mut Vec<NodeId>, boxes: &mut Vec<NodeId>| {
                        if visible(e, run) {
                            let anonymous = spare.pop().unwrap_or_else(|| e.alloc(Kind::Anonymous));
                            used.push(anonymous);
                            e.ensure_box(anonymous, node);
                            let slot = &mut e.nodes[anonymous as usize];
                            let own = Self::anonymous_style(&style);
                            if *slot.style != *own {
                                slot.style = own;
                            }
                            slot.children = std::mem::take(run);
                            slot.flags |= flag::BOXES;
                            if let Some(state) = slot.layout.as_mut() {
                                state.forget();
                            }
                            boxes.push(anonymous);
                        }
                        run.clear();
                    };
                    for child in flat {
                        let slot = &self.nodes[child as usize];
                        let is_box = slot.kind != Kind::Text && child != node;
                        let outside = is_box && slot.style.layout.position.is_out_of_flow();
                        let own_box = is_box && (items || slot.style.outer == Outer::Block || outside);
                        // It ends no line, and its place is next to the content before it. An empty line can have its start elsewhere.
                        if outside && !items && (visible(self, &run) || slot.style.was_inline && style.text.align.moves()) {
                            run.push(child);
                        } else if own_box {
                            flush(self, &mut run, &mut boxes);
                            self.ensure_box(child, node);
                            boxes.push(child);
                        } else {
                            run.push(child);
                        }
                    }
                    flush(self, &mut run, &mut boxes);
                    for child in top {
                        self.ensure_box(child, node);
                        boxes.push(child);
                    }
                    if items && boxes.iter().any(|n| self.nodes[*n as usize].style.order != 0) {
                        boxes.sort_by_key(|n| self.nodes[*n as usize].style.order);
                    }
                } else if !flat.is_empty() {
                    ifc = Some(self.gather(node, &flat, &mut boxes));
                }
            }
        }
        if legend != NONE {
            self.ensure_box(legend, node);
            boxes.push(legend);
        }
        for gone in before {
            let slot = &self.nodes[gone as usize];
            if !boxes.contains(&gone) && slot.kind != Kind::Anonymous && slot.layout.is_some() && slot.box_parent == node {
                self.drop_box(gone);
            }
        }
        for anonymous in spare {
            // Its run list points at real nodes: they stay, without the boxes they had in it.
            self.drop_box(anonymous);
            self.nodes[anonymous as usize].children.clear();
            self.release(anonymous);
        }
        if let Some(old) = old {
            self.free_text(&old);
        }
        if let Some(state) = self.nodes[node as usize].layout.as_mut() {
            state.boxes = boxes;
            state.legend = legend;
            state.anonymous = used;
            state.ifc = ifc.map(Box::new);
            state.forget();
            state.version += 1;
        }
    }
}
