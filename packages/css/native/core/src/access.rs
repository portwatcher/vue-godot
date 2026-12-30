//! What a screen reader knows of the document: roles, names, states and places. Made only while one asks for it.

use crate::atoms::Atom;
use crate::dom::{state, Kind, NodeId, Tree, NONE};
use crate::engine::{flag, Engine};
use crate::input::Align;
use crate::parts::Parts;
use crate::style::Outer;
use std::cell::{OnceCell, RefCell};
use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};

/// Numbers of Godot's `AccessibilityServer.AccessibilityRole`.
pub mod role {
    pub const AUDIO: u32 = 2;
    pub const VIDEO: u32 = 3;
    pub const STATIC_TEXT: u32 = 4;
    pub const CONTAINER: u32 = 5;
    pub const PANEL: u32 = 6;
    pub const BUTTON: u32 = 7;
    pub const LINK: u32 = 8;
    pub const CHECK_BOX: u32 = 9;
    pub const RADIO_BUTTON: u32 = 10;
    pub const CHECK_BUTTON: u32 = 11;
    pub const SCROLL_VIEW: u32 = 13;
    pub const SPLITTER: u32 = 14;
    pub const SLIDER: u32 = 15;
    pub const SPIN_BUTTON: u32 = 16;
    pub const PROGRESS: u32 = 17;
    pub const TEXT_FIELD: u32 = 18;
    pub const MULTILINE_TEXT_FIELD: u32 = 19;
    pub const COLOR_PICKER: u32 = 20;
    pub const TABLE: u32 = 21;
    pub const CELL: u32 = 22;
    pub const ROW: u32 = 23;
    pub const ROW_GROUP: u32 = 24;
    pub const ROW_HEADER: u32 = 25;
    pub const COLUMN_HEADER: u32 = 26;
    pub const TREE: u32 = 27;
    pub const TREE_ITEM: u32 = 28;
    pub const LIST: u32 = 29;
    pub const LIST_ITEM: u32 = 30;
    pub const LIST_BOX: u32 = 31;
    pub const OPTION: u32 = 32;
    pub const TAB_BAR: u32 = 33;
    pub const TAB: u32 = 34;
    pub const TAB_PANEL: u32 = 35;
    pub const MENU_BAR: u32 = 36;
    pub const MENU: u32 = 37;
    pub const MENU_ITEM: u32 = 38;
    pub const MENU_ITEM_CHECK_BOX: u32 = 39;
    pub const MENU_ITEM_RADIO: u32 = 40;
    pub const IMAGE: u32 = 41;
    pub const DIALOG: u32 = 44;
    pub const TOOLTIP: u32 = 45;
    pub const REGION: u32 = 46;
}

/// Bits of `AccessNode::flags`.
pub mod access {
    pub const DISABLED: u32 = 1;
    /// `CHECKED` says something.
    pub const CHECKABLE: u32 = 1 << 1;
    pub const CHECKED: u32 = 1 << 2;
    pub const SELECTABLE: u32 = 1 << 3;
    pub const SELECTED: u32 = 1 << 4;
    pub const EXPANDABLE: u32 = 1 << 5;
    pub const EXPANDED: u32 = 1 << 6;
    pub const MODAL: u32 = 1 << 7;
    pub const REQUIRED: u32 = 1 << 8;
    pub const READ_ONLY: u32 = 1 << 9;
    pub const BUSY: u32 = 1 << 10;
    /// What is outside of the box does not show.
    pub const CLIPS: u32 = 1 << 11;
    /// `numbers` says something.
    pub const NUMERIC: u32 = 1 << 12;
    pub const MULTIPLE: u32 = 1 << 13;
    pub const FOCUSABLE: u32 = 1 << 14;
    pub const CLICKABLE: u32 = 1 << 15;
    /// The user can change `numbers`.
    pub const ADJUSTABLE: u32 = 1 << 16;
    pub const EDITABLE: u32 = 1 << 17;
}

/// What an assistive tool asks for.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum AccessAction<'a> {
    Click,
    Focus,
    Blur,
    Increment,
    Decrement,
    SetNumber(f64),
    SetText(&'a str),
    /// A part of the scroll port on each axis.
    ScrollBy([f32; 2]),
    ScrollTo([f32; 2]),
    ShowIt,
}

/// Places of the texts in `AccessNode::texts`.
pub mod text {
    pub const NAME: usize = 0;
    pub const DESCRIPTION: usize = 1;
    pub const VALUE: usize = 2;
    pub const PLACEHOLDER: usize = 3;
    pub const LANGUAGE: usize = 4;
    pub const ROLE: usize = 5;
    pub const URL: usize = 6;
    pub const COUNT: usize = 7;
}

#[derive(Debug, Clone, Default, PartialEq)]
#[repr(C)]
pub struct AccessNode {
    /// The same number means that nothing of the node changed, apart from what is below it.
    pub hash: u64,
    /// Value, minimum, maximum and step.
    pub numbers: [f64; 4],
    pub id: u32,
    /// 0 for one that is in no other.
    pub parent: u32,
    pub role: u32,
    pub flags: u32,
    /// In the viewport.
    pub rect: [f32; 4],
    /// Scroll position of each axis, and the largest one.
    pub scroll: [f32; 4],
    /// Start and length in the text of the tree, in bytes. See `text`.
    pub texts: [[u32; 2]; text::COUNT],
    /// Place in the list from 0, and how many there are. -1 is unknown.
    pub place: [i32; 2],
    /// `aria-level`, or the level of a heading.
    pub level: u32,
    /// 1 polite, 2 assertive.
    pub live: u32,
    /// Number of Godot's `AccessibilityPopupType` and 1, or 0.
    pub popup: u32,
    pub unused: u32,
}

/// Parents come before their children, and those are in the order in which they are read.
#[derive(Default)]
pub struct AccessTree {
    pub nodes: Vec<AccessNode>,
    pub text: String,
}

impl AccessTree {
    pub fn text_of(&self, node: &AccessNode, which: usize) -> &str {
        let [start, length] = node.texts[which];
        &self.text[start as usize..(start + length) as usize]
    }
    fn write(&mut self, node: &mut AccessNode, which: usize, value: &str) {
        node.texts[which] = [self.text.len() as u32, value.len() as u32];
        self.text.push_str(value);
    }
}

/// Text next to each other, which is read as one.
#[derive(Default)]
struct Passage {
    /// The first text node.
    id: u32,
    text: String,
    rect: Option<[f32; 4]>,
}

/// What `walk` hands down.
#[derive(Clone, Copy)]
struct Inside {
    parent: u32,
    /// The name of an element around has the text already, so only what the user can work with is told.
    named: bool,
    /// Script waits for a click on an element around.
    clicked: bool,
}

struct Reader<'a> {
    engine: &'a Engine,
    tree: AccessTree,
    by_id: OnceCell<HashMap<Atom, NodeId>>,
    labels: OnceCell<HashMap<NodeId, Vec<NodeId>>>,
    /// The places of the items of the lists that were asked for.
    lists: RefCell<HashMap<NodeId, HashMap<NodeId, i32>>>,
}

fn joined(a: Option<[f32; 4]>, b: Option<[f32; 4]>) -> Option<[f32; 4]> {
    let (Some(a), Some(b)) = (a, b) else { return a.or(b) };
    let (x, y) = (a[0].min(b[0]), a[1].min(b[1]));
    Some([x, y, (a[0] + a[2]).max(b[0] + b[2]) - x, (a[1] + a[3]).max(b[1] + b[3]) - y])
}

fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The role in `role`. `Some(0)` is `none` and `presentation`.
fn role_named(name: &str) -> Option<u32> {
    Some(match name {
        "none" | "presentation" | "generic" => 0,
        "alert" | "status" | "log" | "timer" | "marquee" | "group" | "radiogroup" | "toolbar" => role::CONTAINER,
        "alertdialog" | "dialog" => role::DIALOG,
        "banner" | "complementary" | "contentinfo" | "form" | "main" | "navigation" | "region" | "search" | "article" | "feed" | "figure" => role::REGION,
        "button" => role::BUTTON,
        "cell" | "gridcell" => role::CELL,
        "checkbox" => role::CHECK_BOX,
        "columnheader" => role::COLUMN_HEADER,
        "combobox" => role::BUTTON,
        "directory" | "list" => role::LIST,
        "grid" | "table" | "treegrid" => role::TABLE,
        "heading" => role::STATIC_TEXT,
        "img" | "image" => role::IMAGE,
        "link" => role::LINK,
        "listbox" => role::LIST_BOX,
        "listitem" => role::LIST_ITEM,
        "menu" => role::MENU,
        "menubar" => role::MENU_BAR,
        "menuitem" => role::MENU_ITEM,
        "menuitemcheckbox" => role::MENU_ITEM_CHECK_BOX,
        "menuitemradio" => role::MENU_ITEM_RADIO,
        "option" => role::OPTION,
        "progressbar" | "meter" => role::PROGRESS,
        "radio" => role::RADIO_BUTTON,
        "row" => role::ROW,
        "rowgroup" => role::ROW_GROUP,
        "rowheader" => role::ROW_HEADER,
        "searchbox" | "textbox" => role::TEXT_FIELD,
        "separator" => role::SPLITTER,
        "slider" | "scrollbar" => role::SLIDER,
        "spinbutton" => role::SPIN_BUTTON,
        "switch" => role::CHECK_BUTTON,
        "tab" => role::TAB,
        "tablist" => role::TAB_BAR,
        "tabpanel" => role::TAB_PANEL,
        "tooltip" => role::TOOLTIP,
        "tree" => role::TREE,
        "treeitem" => role::TREE_ITEM,
        _ => return None,
    })
}

/// One item for a screen reader, with the text of all that is in it as its name.
fn is_named_by_content(role: u32) -> bool {
    use role::*;
    matches!(
        role,
        STATIC_TEXT | BUTTON | LINK | CHECK_BOX | RADIO_BUTTON | CHECK_BUTTON | TREE_ITEM | OPTION | TAB | MENU_ITEM | MENU_ITEM_CHECK_BOX | MENU_ITEM_RADIO | TOOLTIP
    )
}

/// The user works with it.
fn is_widget(role: u32) -> bool {
    use role::*;
    matches!(
        role,
        BUTTON | LINK | CHECK_BOX | RADIO_BUTTON | CHECK_BUTTON | SLIDER | SPIN_BUTTON | TEXT_FIELD | MULTILINE_TEXT_FIELD | COLOR_PICKER | TREE_ITEM | OPTION | TAB | MENU_ITEM
            | MENU_ITEM_CHECK_BOX | MENU_ITEM_RADIO
    )
}

/// Nothing below it is told.
fn is_closed(role: u32) -> bool {
    use role::*;
    matches!(role, IMAGE | SLIDER | SPIN_BUTTON | PROGRESS | TEXT_FIELD | MULTILINE_TEXT_FIELD | COLOR_PICKER | SPLITTER | AUDIO | VIDEO)
}

impl Reader<'_> {
    fn attribute(&self, node: NodeId, name: &str) -> Option<&str> {
        let atom = self.engine.atoms.get(name)?;
        self.engine.element(node)?.attrs.iter().find(|(n, _)| *n == atom).map(|(_, v)| &**v)
    }

    fn said(&self, node: NodeId, name: &str) -> Option<&str> {
        self.attribute(node, name).map(str::trim).filter(|v| !v.is_empty())
    }

    fn says(&self, node: NodeId, name: &str) -> bool {
        self.attribute(node, name) == Some("true")
    }

    /// Script waits for a click on it. One on the page is for everything in it.
    fn is_clicked(&self, node: NodeId) -> bool {
        node != self.engine.root && self.tag(node) != "body" && self.engine.has_state(node, state::CLICKED_BY_SCRIPT)
    }

    fn number(&self, node: NodeId, name: &str) -> Option<f64> {
        self.said(node, name)?.parse::<f64>().ok().filter(|v| v.is_finite())
    }

    fn tag(&self, node: NodeId) -> &str {
        self.engine.element(node).map_or("", |e| self.engine.atoms.name(e.tag))
    }

    /// Neither the element nor anything in it is told.
    fn is_left_out(&self, node: NodeId) -> bool {
        self.engine.nodes[node as usize].style.outer == Outer::None || self.says(node, "aria-hidden") || self.attribute(node, "inert").is_some()
    }

    fn is_visible(&self, node: NodeId) -> bool {
        self.engine.nodes[node as usize].style.text.visible
    }

    fn role_of(&self, node: NodeId) -> u32 {
        let chosen = self.said(node, "role").and_then(|names| names.split_ascii_whitespace().find_map(|name| role_named(&name.to_ascii_lowercase())));
        if let Some(chosen) = chosen {
            // A control stays one.
            if chosen != 0 || !is_widget(self.own_role(node)) {
                let own = self.own_role(node);
                return if matches!(own, role::TEXT_FIELD | role::MULTILINE_TEXT_FIELD) { own } else { chosen };
            }
        }
        self.own_role(node)
    }

    fn own_role(&self, node: NodeId) -> u32 {
        match self.tag(node) {
            "a" | "area" => if self.attribute(node, "href").is_some() || self.is_clicked(node) { role::LINK } else { 0 },
            "article" | "aside" | "main" | "nav" => role::REGION,
            "section" | "form" => if self.is_labelled(node) { role::REGION } else { 0 },
            "audio" => role::AUDIO,
            "button" | "select" | "summary" => role::BUTTON,
            "dialog" => role::DIALOG,
            "fieldset" | "details" | "output" => role::CONTAINER,
            "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => role::STATIC_TEXT,
            "hr" => role::SPLITTER,
            "img" => if self.attribute(node, "alt").is_some_and(|alt| alt.trim().is_empty()) && !self.is_labelled(node) { 0 } else { role::IMAGE },
            "svg" | "canvas" => role::IMAGE,
            "input" => match &*self.attribute(node, "type").unwrap_or("text").to_ascii_lowercase() {
                "hidden" => 0,
                "button" | "submit" | "reset" | "image" | "file" => role::BUTTON,
                "checkbox" => role::CHECK_BOX,
                "radio" => role::RADIO_BUTTON,
                "range" => role::SLIDER,
                "color" => role::COLOR_PICKER,
                _ => role::TEXT_FIELD,
            },
            "li" => role::LIST_ITEM,
            "ul" | "ol" | "menu" => role::LIST,
            "option" => role::OPTION,
            "progress" | "meter" => role::PROGRESS,
            "table" => role::TABLE,
            "tbody" | "thead" | "tfoot" => role::ROW_GROUP,
            "td" => role::CELL,
            "th" => if self.attribute(node, "scope") == Some("row") { role::ROW_HEADER } else { role::COLUMN_HEADER },
            "tr" => role::ROW,
            "textarea" => role::MULTILINE_TEXT_FIELD,
            "video" => role::VIDEO,
            _ => 0,
        }
    }

    fn is_labelled(&self, node: NodeId) -> bool {
        self.said(node, "aria-label").is_some() || self.said(node, "aria-labelledby").is_some()
    }

    // -------------------------------------------------------------- names

    fn live_nodes(&self) -> impl Iterator<Item = NodeId> + '_ {
        let nodes = &self.engine.nodes;
        (0..nodes.len() as NodeId).filter(|n| nodes[*n as usize].flags & flag::LIVE != 0 && nodes[*n as usize].element.is_some())
    }

    fn by_id(&self, id: &str) -> Option<NodeId> {
        let atom = self.engine.atoms.get(id)?;
        let map = self.by_id.get_or_init(|| {
            let mut map = HashMap::new();
            for node in self.live_nodes() {
                let id = self.engine.element(node).map_or(0, |e| e.id);
                if id != 0 && self.engine.is_inside(node, self.engine.root) {
                    map.entry(id).or_insert(node);
                }
            }
            map
        });
        map.get(&atom).copied()
    }

    /// The text of the elements in a list of ids.
    fn text_by_ids(&self, node: NodeId, name: &str) -> Option<String> {
        let ids = self.said(node, name)?;
        let texts: Vec<String> = ids.split_ascii_whitespace().filter_map(|id| self.by_id(id)).map(|n| self.label_text(n)).filter(|t| !t.is_empty()).collect();
        Some(texts.join(" ")).filter(|t| !t.is_empty())
    }

    fn label_text(&self, node: NodeId) -> String {
        if let Some(label) = self.said(node, "aria-label") {
            return label.to_string();
        }
        self.content(node, NONE)
    }

    fn labels_of(&self, control: NodeId) -> &[NodeId] {
        let map = self.labels.get_or_init(|| {
            let mut map: HashMap<NodeId, Vec<NodeId>> = HashMap::new();
            for label in self.live_nodes().filter(|n| self.tag(*n) == "label") {
                let control = match self.said(label, "for") {
                    Some(id) => self.by_id(id),
                    None => self.first_control(label),
                };
                if let Some(control) = control {
                    map.entry(control).or_default().push(label);
                }
            }
            map
        });
        map.get(&control).map_or(&[], |labels| labels)
    }

    fn first_control(&self, node: NodeId) -> Option<NodeId> {
        self.engine.children(node).iter().find_map(|&child| {
            if matches!(self.tag(child), "button" | "input" | "select" | "textarea" | "progress") { Some(child) } else { self.first_control(child) }
        })
    }

    /// The text in an element, without what is in `except`.
    fn content(&self, node: NodeId, except: NodeId) -> String {
        let mut out = String::new();
        self.gather(node, except, &mut out);
        one_line(&out)
    }

    fn gather(&self, node: NodeId, except: NodeId, out: &mut String) {
        let only = self.engine.only_child(node);
        for &child in self.engine.children(node) {
            if child == except || only.is_some_and(|only| only != child) {
                continue;
            }
            let slot = &self.engine.nodes[child as usize];
            match slot.kind {
                Kind::Text if self.is_visible(node) => out.push_str(slot.text.as_deref().unwrap_or_default()),
                Kind::Element if !self.is_left_out(child) => {
                    let apart = slot.layout.is_some() || slot.style.outer == Outer::Block || self.engine.is_br(child);
                    if apart {
                        out.push(' ');
                    }
                    match self.said(child, "aria-label") {
                        Some(label) => out.push_str(label),
                        None => match self.tag(child) {
                            "img" => out.push_str(self.attribute(child, "alt").unwrap_or_default()),
                            "svg" => out.push_str(&self.title_of(child)),
                            "input" | "textarea" | "select" => {}
                            _ => self.gather(child, except, out),
                        },
                    }
                    if apart {
                        out.push(' ');
                    }
                }
                _ => {}
            }
        }
    }

    /// The `<title>` of a drawing.
    fn title_of(&self, svg: NodeId) -> String {
        let title = self.engine.children(svg).iter().find(|n| self.tag(**n) == "title");
        let texts = title.map_or(&[][..], |n| self.engine.children(*n));
        one_line(&texts.iter().filter_map(|n| self.engine.nodes[*n as usize].text.as_deref()).collect::<String>())
    }

    /// The name, and whether it comes from `title`.
    fn name_of(&self, node: NodeId, role: u32) -> (String, bool) {
        if let Some(text) = self.text_by_ids(node, "aria-labelledby") {
            return (text, false);
        }
        if let Some(text) = self.said(node, "aria-label") {
            return (one_line(text), false);
        }
        let tag = self.tag(node);
        let mut name = String::new();
        if matches!(tag, "input" | "select" | "textarea" | "progress" | "meter" | "button") {
            name = self.labels_of(node).iter().map(|label| self.content(*label, node)).filter(|t| !t.is_empty()).collect::<Vec<_>>().join(" ");
        }
        if name.is_empty() {
            name = match tag {
                "img" => one_line(self.attribute(node, "alt").unwrap_or_default()),
                "svg" => self.title_of(node),
                "input" => match (role, self.attribute(node, "type").map(str::to_ascii_lowercase).as_deref()) {
                    (role::BUTTON, Some("image")) => one_line(self.attribute(node, "alt").unwrap_or_default()),
                    (role::BUTTON, _) => one_line(self.attribute(node, "value").unwrap_or_default()),
                    _ => String::new(),
                },
                "fieldset" => {
                    let legend = self.engine.children(node).iter().find(|n| self.tag(**n) == "legend");
                    legend.map_or_else(String::new, |n| self.content(*n, NONE))
                }
                "select" => String::new(),
                _ if is_named_by_content(role) => self.content(node, NONE),
                _ => String::new(),
            };
        }
        if name.is_empty() && matches!(role, role::TEXT_FIELD | role::MULTILINE_TEXT_FIELD) {
            name = one_line(self.said(node, "placeholder").or(self.said(node, "aria-placeholder")).unwrap_or_default());
        }
        if name.is_empty() {
            if let Some(title) = self.said(node, "title") {
                return (one_line(title), true);
            }
        }
        (name, false)
    }

    // --------------------------------------------------------------- tree

    /// Something in it is for the user to work with.
    fn has_widget(&self, node: NodeId) -> bool {
        self.engine.children(node).iter().any(|&child| {
            self.engine.element(child).is_some() && !self.is_left_out(child) && (is_widget(self.role_of(child)) || self.engine.is_focusable(child) || self.has_widget(child))
        })
    }

    fn area(&self, node: NodeId) -> Option<[f32; 4]> {
        self.engine.rect(node).or_else(|| {
            let boxes = self.engine.children(node).iter().filter(|n| self.engine.nodes[**n as usize].style.outer != Outer::None);
            boxes.fold(None, |all, n| joined(all, self.area(*n)))
        })
    }

    fn end_passage(&mut self, passage: &mut Passage, inside: Inside) {
        let Passage { id, text, rect } = std::mem::take(passage);
        let text = one_line(&text);
        // A sign between two words, such as a dot, says nothing on its own.
        if id == 0 || !text.chars().any(char::is_alphanumeric) {
            return;
        }
        let mut node = AccessNode { id, parent: inside.parent, role: role::STATIC_TEXT, rect: rect.unwrap_or_default(), place: [-1; 2], ..Default::default() };
        node.flags = if inside.clicked { access::CLICKABLE } else { 0 };
        self.tree.write(&mut node, text::NAME, &text);
        self.push(node);
    }

    fn push(&mut self, mut node: AccessNode) {
        let mut hasher = DefaultHasher::new();
        node.numbers.map(f64::to_bits).hash(&mut hasher);
        (node.parent, node.role, node.flags, node.place, node.level, node.live, node.popup).hash(&mut hasher);
        (node.rect.map(f32::to_bits), node.scroll.map(f32::to_bits)).hash(&mut hasher);
        for which in 0..text::COUNT {
            self.tree.text_of(&node, which).hash(&mut hasher);
        }
        node.hash = hasher.finish();
        self.tree.nodes.push(node);
    }

    fn walk(&mut self, node: NodeId, inside: Inside, passage: &mut Passage) {
        let engine = self.engine;
        let only = engine.only_child(node);
        for &child in engine.children(node) {
            if only.is_some_and(|only| only != child) {
                continue;
            }
            let slot = &engine.nodes[child as usize];
            match slot.kind {
                Kind::Text if !inside.named && self.is_visible(node) => {
                    let text = slot.text.as_deref().unwrap_or_default();
                    passage.text.push_str(text);
                    if !text.trim().is_empty() {
                        if passage.id == 0 {
                            passage.id = slot.public;
                        }
                        passage.rect = joined(passage.rect, engine.rect(child));
                    }
                }
                Kind::Element => self.enter(child, inside, passage),
                _ => {}
            }
        }
    }

    fn enter(&mut self, node: NodeId, inside: Inside, passage: &mut Passage) {
        if self.is_left_out(node) {
            return;
        }
        let engine = self.engine;
        let slot = &engine.nodes[node as usize];
        if engine.is_br(node) {
            passage.text.push(' ');
            return;
        }
        let role = self.role_of(node);
        let apart = slot.layout.is_some() || slot.style.outer == Outer::Block || self.is_clicked(node) && !inside.clicked;
        let Some(mut told) = self.describe(node, role, inside) else {
            if apart {
                self.end_passage(passage, inside);
            }
            let below = Inside { clicked: inside.clicked || self.is_clicked(node), ..inside };
            if !matches!(self.tag(node), "svg" | "canvas" | "audio" | "video" | "godot-view" | "select" | "textarea") {
                self.walk(node, below, passage);
            }
            if apart {
                self.end_passage(passage, below);
            }
            return;
        };
        self.end_passage(passage, inside);
        told.parent = inside.parent;
        let named = told.texts[text::NAME][1] > 0 && is_named_by_content(told.role);
        self.push(told);
        if !is_closed(role) && self.tag(node) != "select" {
            let below = Inside { parent: slot.public, named: inside.named || named, clicked: inside.clicked || self.is_clicked(node) };
            let mut own = Passage::default();
            self.walk(node, below, &mut own);
            self.end_passage(&mut own, below);
        }
    }

    /// The node for an element, or nothing for one that only holds others.
    fn describe(&mut self, node: NodeId, role: u32, inside: Inside) -> Option<AccessNode> {
        let engine = self.engine;
        let range = engine.scroll_range(node);
        let scrolls = role != role::TEXT_FIELD && role != role::MULTILINE_TEXT_FIELD && engine.is_scroller(node) && [0, 1].iter().any(|i| range[*i] > 0.0 && engine.user_scrolls(node, *i));
        let live = match (self.said(node, "aria-live"), self.said(node, "role"), self.tag(node)) {
            (Some("assertive"), ..) | (None, Some("alert"), _) => 2,
            (Some("polite"), ..) | (None, Some("status" | "log"), _) | (None, None, "output") => 1,
            _ => 0,
        };
        let focusable = node != engine.root && engine.is_focusable(node);
        if !self.is_visible(node) && !scrolls {
            return None;
        }
        // The control in a heading has its text already.
        if role == role::STATIC_TEXT && (inside.named || self.has_widget(node)) {
            return None;
        }
        if inside.named && !is_widget(role) && !focusable {
            return None;
        }
        let labelled = self.is_labelled(node);
        if role == 0 && !scrolls && live == 0 && !labelled && !focusable {
            return None;
        }
        let clicked = self.is_clicked(node);
        let plain = matches!(role, 0 | role::CONTAINER) && !scrolls && live == 0;
        let (mut name, from_title) = self.name_of(node, role);
        let has_widget = plain && (clicked || focusable) && self.has_widget(node);
        if plain && focusable && !has_widget && name.is_empty() {
            name = self.content(node, NONE);
        }
        if name.is_empty() && !focusable && (role == role::STATIC_TEXT || role == role::IMAGE) {
            return None;
        }

        let shown = match role {
            0 if scrolls => role::SCROLL_VIEW,
            // Tools pass by a plain container, also one with a name.
            0 | role::CONTAINER if plain && (clicked || focusable) && !has_widget && !name.is_empty() => role::BUTTON,
            0 | role::CONTAINER if !name.is_empty() => role::PANEL,
            0 => role::CONTAINER,
            _ => role,
        };
        let mut told = AccessNode { id: slot_id(engine, node), role: shown, rect: self.area(node).unwrap_or_default(), place: [-1; 2], live, ..Default::default() };
        let has = |bits: u32| engine.has_state(node, bits);
        let mut set = |bit: u32, on: bool| if on { told.flags |= bit };
        set(access::DISABLED, engine.is_disabled(node) || self.says(node, "aria-disabled"));
        set(access::MODAL, has(state::MODAL) || self.says(node, "aria-modal"));
        set(access::REQUIRED, has(state::REQUIRED) || self.says(node, "aria-required"));
        set(access::READ_ONLY, has(state::READ_ONLY) || self.says(node, "aria-readonly"));
        set(access::BUSY, self.says(node, "aria-busy"));
        set(access::MULTIPLE, self.says(node, "aria-multiselectable"));
        set(access::FOCUSABLE, focusable);
        set(access::CLICKABLE, is_widget(shown) && !matches!(shown, role::SLIDER | role::SPIN_BUTTON) || clicked || inside.clicked && role == role::IMAGE);
        set(access::CLIPS, scrolls);
        let native = matches!(self.attribute(node, "type"), Some("checkbox" | "radio")) && self.tag(node) == "input";
        let checked = if native { Some(has(state::CHECKED)) } else { self.said(node, "aria-checked").or(self.said(node, "aria-pressed")).map(|v| v != "false") };
        set(access::CHECKABLE, checked.is_some());
        set(access::CHECKED, checked == Some(true));
        let current = self.said(node, "aria-current").is_some_and(|v| v != "false");
        set(access::SELECTABLE, self.said(node, "aria-selected").is_some() || current);
        set(access::SELECTED, self.says(node, "aria-selected") || current);
        let details = self.tag(node) == "summary" && self.tag(slot_parent(engine, node)) == "details";
        let expanded = if details { Some(engine.has_state(slot_parent(engine, node), state::OPEN)) } else { self.said(node, "aria-expanded").map(|v| v == "true") };
        set(access::EXPANDABLE, expanded.is_some());
        set(access::EXPANDED, expanded == Some(true));

        if scrolls {
            let at = engine.scroll_of(node);
            told.scroll = [at[0], at[1], range[0], range[1]];
            if node == engine.root {
                told.rect = [0.0, 0.0, engine.env.width, engine.env.height];
            }
        }
        told.popup = match self.said(node, "aria-haspopup") {
            Some("true" | "menu") => 1,
            Some("listbox") => 2,
            Some("tree") => 3,
            Some("dialog") => 4,
            _ if self.tag(node) == "select" => 2,
            _ => 0,
        };
        let heading = self.tag(node).strip_prefix('h').and_then(|n| n.parse::<u32>().ok());
        told.level = self.number(node, "aria-level").map(|v| v.clamp(0.0, 99.0) as u32).or(heading).unwrap_or(0);
        if let (Some(at), Some(all)) = (self.number(node, "aria-posinset"), self.number(node, "aria-setsize")) {
            told.place = [(at as i32 - 1).max(0), all as i32];
        } else if matches!(role, role::LIST | role::LIST_BOX | role::TAB_BAR) {
            told.place[1] = self.members(node, role).len() as i32;
        } else if matches!(role, role::LIST_ITEM | role::OPTION | role::TAB) {
            told.place[0] = self.place_in_list(node, role);
        }

        let mut value = self.said(node, "aria-valuetext").map(str::to_string);
        if engine.shows_value(node) {
            let own = engine.control_value(node);
            let secret = self.attribute(node, "type").is_some_and(|t| t.eq_ignore_ascii_case("password"));
            value = Some(if secret { "•".repeat(own.chars().count()) } else { own.to_string() });
            told.flags |= if engine.is_text_control(node) && told.flags & (access::DISABLED | access::READ_ONLY) == 0 { access::EDITABLE } else { 0 };
        } else if let Some(numbers) = self.numbers_of(node, role) {
            told.numbers = numbers;
            told.flags |= access::NUMERIC;
            told.flags |= if engine.parts_of(node) == Some(Parts::Range) && told.flags & access::DISABLED == 0 { access::ADJUSTABLE } else { 0 };
        } else if engine.parts_of(node) == Some(Parts::Color) {
            value = engine.clean_value(node);
        }

        let described = self.text_by_ids(node, "aria-describedby").or_else(|| self.said(node, "aria-description").map(str::to_string));
        let description = described.or_else(|| self.said(node, "title").filter(|t| !from_title && *t != name).map(str::to_string));
        let language = self.attribute(node, "lang").map(str::to_string);
        let placeholder = self.said(node, "placeholder").or(self.said(node, "aria-placeholder")).map(str::to_string);
        let own_role = self.said(node, "aria-roledescription").map(str::to_string);
        let url = (role == role::LINK).then(|| self.said(node, "href").map(str::to_string)).flatten();
        let all = [Some(name), description, value, placeholder, language, own_role, url];
        for (which, value) in all.iter().enumerate() {
            self.tree.write(&mut told, which, value.as_deref().unwrap_or_default());
        }
        Some(told)
    }

    fn numbers_of(&self, node: NodeId, role: u32) -> Option<[f64; 4]> {
        if let Some(numbers) = self.engine.slider_numbers(node) {
            return Some(numbers);
        }
        if !matches!(role, role::SLIDER | role::SPIN_BUTTON | role::PROGRESS | role::SPLITTER) {
            return None;
        }
        if matches!(self.tag(node), "progress" | "meter") {
            let most = self.number(node, "max").filter(|v| *v > 0.0).unwrap_or(1.0);
            return Some([self.number(node, "value")?, self.number(node, "min").unwrap_or(0.0), most, 0.0]);
        }
        let most = self.number(node, "aria-valuemax").unwrap_or(100.0);
        Some([self.number(node, "aria-valuenow")?, self.number(node, "aria-valuemin").unwrap_or(0.0), most, 0.0])
    }

    /// The items of a list, also those with a plain element around them.
    fn members(&self, list: NodeId, role: u32) -> Vec<NodeId> {
        let wanted = match role {
            role::LIST => role::LIST_ITEM,
            role::LIST_BOX => role::OPTION,
            _ => role::TAB,
        };
        let mut out = Vec::new();
        self.collect(list, wanted, &mut out);
        out
    }

    fn collect(&self, node: NodeId, wanted: u32, out: &mut Vec<NodeId>) {
        for &child in self.engine.children(node) {
            if self.engine.element(child).is_none() || self.is_left_out(child) {
                continue;
            }
            match self.role_of(child) {
                found if found == wanted => out.push(child),
                0 | role::CONTAINER => self.collect(child, wanted, out),
                _ => {}
            }
        }
    }

    fn place_in_list(&self, node: NodeId, role: u32) -> i32 {
        let wanted = match role {
            role::LIST_ITEM => role::LIST,
            role::OPTION => role::LIST_BOX,
            _ => role::TAB_BAR,
        };
        let mut up = slot_parent(self.engine, node);
        while up != NONE && matches!(self.role_of(up), 0 | role::CONTAINER) {
            up = slot_parent(self.engine, up);
        }
        if up == NONE || self.role_of(up) != wanted {
            return -1;
        }
        let mut lists = self.lists.borrow_mut();
        let places = lists.entry(up).or_insert_with(|| self.members(up, wanted).into_iter().zip(0..).collect());
        places.get(&node).copied().unwrap_or(-1)
    }

    /// Where the reading starts: the page, or what is in front of a modal dialog.
    fn starts(&self) -> Vec<NodeId> {
        if let Some(open) = self.engine.in_front() {
            return open;
        }
        let [width, height] = [self.engine.env.width, self.engine.env.height];
        let shows = |node: &NodeId| {
            let on_screen = self.engine.rect(*node).is_some_and(|r| r[2] > 0.0 && r[3] > 0.0 && r[0] < width && r[1] < height && r[0] + r[2] > 0.0 && r[1] + r[3] > 0.0);
            on_screen && self.is_visible(*node) && self.engine.is_inside(*node, self.engine.root)
        };
        let marked = self.engine.atoms.get("aria-modal").and_then(|_| self.live_nodes().filter(|n| self.says(*n, "aria-modal")).filter(shows).last());
        let hidden = |mut node: NodeId| {
            while node != NONE {
                if self.is_left_out(node) {
                    return true;
                }
                node = slot_parent(self.engine, node);
            }
            false
        };
        vec![marked.filter(|n| !hidden(*n)).unwrap_or(self.engine.root)]
    }
}

fn slot_id(engine: &Engine, node: NodeId) -> u32 {
    engine.nodes[node as usize].public
}

fn slot_parent(engine: &Engine, node: NodeId) -> NodeId {
    engine.nodes[node as usize].parent
}

impl Engine {
    /// The document for a screen reader.
    pub fn access_tree(&mut self) -> AccessTree {
        self.update();
        if self.root == NONE {
            return AccessTree::default();
        }
        let mut reader = Reader { engine: self, tree: AccessTree::default(), by_id: OnceCell::new(), labels: OnceCell::new(), lists: RefCell::default() };
        let inside = Inside { parent: 0, named: false, clicked: false };
        for start in reader.starts() {
            let mut passage = Passage::default();
            reader.enter(start, inside, &mut passage);
            reader.end_passage(&mut passage, inside);
        }
        reader.tree
    }

    /// Does what an assistive tool asks for, with the events of a user who works without a pointer.
    pub fn access_action(&mut self, node: NodeId, action: AccessAction) {
        if node == NONE {
            return;
        }
        match action {
            AccessAction::Click => {
                // A text is in the element that waits for the click.
                let node = self.element_of(node);
                if self.is_focusable(node) {
                    self.focus(node, false, false);
                }
                self.keyboard_click(node);
            }
            AccessAction::Focus => {
                self.focus(node, true, false);
            }
            AccessAction::Blur => {
                if self.input.focused == node {
                    self.blur();
                }
            }
            AccessAction::Increment => {
                self.slider_key(node, "ArrowUp");
            }
            AccessAction::Decrement => {
                self.slider_key(node, "ArrowDown");
            }
            AccessAction::SetNumber(value) => self.slide_to_number(node, value),
            AccessAction::SetText(text) => {
                if self.is_text_control(node) && !self.is_disabled(node) && !self.has_state(node, state::READ_ONLY) && self.focus(node, false, false) {
                    self.select_all(node);
                    self.edit_text(node, "insertFromPaste", text);
                }
            }
            AccessAction::ScrollBy(part) => {
                self.update();
                let (port, at) = (self.port(node), self.scroll_goal(node));
                self.scroll_toward(node, [at[0] + part[0] * port[0], at[1] + part[1] * port[1]], false, self.input.now);
            }
            AccessAction::ScrollTo(to) => {
                self.update();
                self.scroll_toward(node, to, false, self.input.now);
            }
            AccessAction::ShowIt => self.scroll_into_view(node, [Align::Nearest; 2], false),
        }
    }
}
