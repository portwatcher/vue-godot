//! Elements with `contenteditable`: the caret, its moves, and the text that the system sees.

mod common;

use common::Page;
use vuegodot_css_core::caret::Step;
use vuegodot_css_core::input::{Modifiers, PointerInput, PointerKind};
use vuegodot_css_core::keys::Key;

/// A letter is 8 pixels wide and a line 20 high.
const TEXT: &str = "font-size: 16px; line-height: 20px";
const HOST: u32 = 2;

enum Is<'a> {
    Box(&'a str),
    Text(&'a str),
}
use Is::{Box as El, Text};

/// Nodes are `(id, parent, what)`. The root is 1, and 2 is the editable element in it.
fn page(nodes: &[(u32, u32, Is)]) -> Page {
    let mut page = Page::new(&[(1, 0, "div", "", TEXT), (HOST, 1, "div", "", "width: 160px")]);
    page.engine.load(include_bytes!("ua.vgcss"), true).unwrap();
    page.engine.set_attribute(HOST, "contenteditable", Some("true"));
    for (id, parent, what) in nodes {
        match what {
            El(tag) => {
                page.engine.create_element(*id, tag);
                page.engine.set_attribute(*id, "style", Some("margin: 0"));
            }
            Text(text) => page.engine.create_text(*id, text),
        }
        page.engine.insert(*id, *parent, 0);
    }
    for kind in ["keydown", "compositionstart", "compositionupdate", "compositionend"] {
        page.engine.listen(HOST, kind, true);
    }
    page.flush();
    page
}

fn two_paragraphs() -> Page {
    page(&[(3, HOST, El("p")), (4, 3, Text("Hello world")), (5, HOST, El("p")), (6, 5, Text("Second"))])
}

impl Page {
    fn events(&mut self) -> Vec<String> {
        let mut out = Vec::new();
        while let Some(event) = self.engine.next_event() {
            let kind = event.split("\"type\":\"").nth(1).and_then(|rest| rest.split('"').next());
            out.push(kind.expect("a type").to_string());
            self.engine.answer(false);
        }
        out
    }
    fn focus(&mut self, id: u32) {
        assert!(self.takes_focus(id));
        self.events();
    }
    fn takes_focus(&mut self, id: u32) -> bool {
        self.engine.focus_by_script(self.engine.node_of(id), None, true)
    }
    fn put(&mut self, node: u32, at: u32) {
        self.engine.set_page_selection([node, at, node, at]);
        self.flush();
        self.events();
    }
    fn caret(&mut self) -> Option<[f32; 4]> {
        self.engine.typing_caret()
    }
    fn step(&mut self, from: [u32; 2], step: Step, forward: bool) -> Option<[u32; 2]> {
        let from = self.engine.spot_of_units(from).expect("a place");
        self.engine.step_from(from, step, forward, None).map(|to| self.engine.units_of_spot(to))
    }
    /// All places that a key reaches from the first one.
    fn walk(&mut self, from: [u32; 2], forward: bool) -> Vec<[u32; 2]> {
        let mut out = vec![from];
        while let Some(next) = self.step(*out.last().unwrap(), Step::Letter, forward) {
            assert!(out.len() < 100, "goes in circles: {out:?}");
            out.push(next);
        }
        out
    }
}

#[test]
fn the_focus_puts_the_caret_at_the_start() {
    let mut page = two_paragraphs();
    assert_eq!(page.caret(), None);
    page.focus(HOST);
    assert_eq!(page.engine.selection(), Some([4, 0, 4, 0]));
    let caret = page.caret().unwrap();
    assert_eq!((caret[0], caret[2]), (0.0, 1.0));
    page.put(6, 3);
    let caret = page.caret().unwrap();
    assert_eq!(caret[0], 24.0);
    assert!(caret[1] >= 20.0 && caret[1] + caret[3] <= 40.0, "{caret:?}");
}

#[test]
fn only_the_outer_element_takes_the_focus() {
    let mut page = page(&[(3, HOST, El("p")), (4, 3, Text("in")), (5, 1, El("p")), (6, 5, Text("out"))]);
    assert!(!page.takes_focus(3));
    page.engine.set_attribute(HOST, "contenteditable", Some("false"));
    page.flush();
    assert!(!page.takes_focus(HOST));
}

#[test]
fn letters_go_through_all_paragraphs() {
    let mut page = page(&[(3, HOST, El("p")), (4, 3, Text("ab")), (5, HOST, El("p")), (6, 5, Text("c"))]);
    let there = page.walk([4, 0], true);
    assert_eq!(there, [[4, 0], [4, 1], [4, 2], [6, 0], [6, 1]]);
    let mut back = page.walk([6, 1], false);
    back.reverse();
    assert_eq!(back, there);
}

#[test]
fn an_inline_element_adds_no_place() {
    let mut page = page(&[(3, HOST, El("p")), (4, 3, Text("ab")), (5, 3, El("b")), (6, 5, Text("cd")), (7, 3, Text("e"))]);
    assert_eq!(page.walk([4, 0], true), [[4, 0], [4, 1], [4, 2], [6, 1], [6, 2], [7, 1]]);
    assert_eq!(page.walk([7, 1], false), [[7, 1], [7, 0], [6, 1], [6, 0], [4, 1], [4, 0]]);
}

#[test]
fn an_empty_paragraph_is_a_place() {
    let mut page = page(&[(3, HOST, El("p")), (4, 3, Text("a")), (5, HOST, El("p")), (6, 5, El("br")), (7, HOST, El("p")), (8, 7, Text("b"))]);
    let there = page.walk([4, 0], true);
    assert_eq!(there, [[4, 0], [4, 1], [5, 0], [8, 0], [8, 1]]);
    let mut back = page.walk([8, 1], false);
    back.reverse();
    assert_eq!(back, there);
    page.focus(HOST);
    page.put(5, 0);
    let caret = page.caret().unwrap();
    assert_eq!(caret[0], 0.0);
    assert!(caret[1] >= 20.0 && caret[1] + caret[3] <= 40.0, "{caret:?}");
}

#[test]
fn the_caret_goes_behind_a_line_break() {
    let mut page = page(&[(3, HOST, El("p")), (4, 3, Text("a")), (5, 3, El("br")), (6, 3, El("br"))]);
    page.focus(HOST);
    page.put(3, 2);
    let caret = page.caret().unwrap();
    assert_eq!(caret[0], 0.0);
    assert!(caret[1] >= 20.0 && caret[1] + caret[3] <= 40.0, "{caret:?}");
    page.put(3, 1);
    assert_eq!(page.caret().unwrap()[0], 8.0);
}

#[test]
fn what_nobody_can_edit_is_one_step() {
    let mut page = page(&[(3, HOST, El("p")), (4, 3, Text("a")), (5, 3, El("span")), (6, 5, Text("@name")), (7, 3, Text("b"))]);
    page.engine.set_attribute(5, "contenteditable", Some("false"));
    page.flush();
    assert_eq!(page.walk([4, 0], true), [[4, 0], [4, 1], [3, 2], [7, 1]]);
    assert_eq!(page.walk([7, 1], false), [[7, 1], [7, 0], [3, 1], [4, 0]]);
    page.focus(HOST);
    page.put(3, 2);
    assert_eq!(page.caret().unwrap()[0], 48.0);
}

#[test]
fn words_and_ends() {
    let mut page = two_paragraphs();
    assert_eq!(page.step([4, 0], Step::Word, true), Some([4, 5]));
    assert_eq!(page.step([4, 5], Step::Word, true), Some([4, 11]));
    assert_eq!(page.step([4, 11], Step::Word, false), Some([4, 6]));
    assert_eq!(page.step([6, 0], Step::Word, false), Some([4, 6]));
    assert_eq!(page.step([4, 3], Step::LineEdge, true), Some([4, 11]));
    assert_eq!(page.step([4, 3], Step::LineEdge, false), Some([4, 0]));
    assert_eq!(page.step([4, 3], Step::End, true), Some([6, 6]));
    assert_eq!(page.step([6, 3], Step::End, false), Some([4, 0]));
}

#[test]
fn up_and_down_keep_the_column() {
    let mut page = two_paragraphs();
    assert_eq!(page.step([4, 3], Step::Line, true), Some([6, 3]));
    assert_eq!(page.step([6, 3], Step::Line, false), Some([4, 3]));
    assert_eq!(page.step([4, 11], Step::Line, true), Some([6, 6]));
    assert_eq!(page.step([4, 3], Step::Line, false), Some([4, 0]));
    assert_eq!(page.step([6, 3], Step::Line, true), Some([6, 6]));
}

#[test]
fn up_and_down_stop_at_a_line_that_has_only_a_break() {
    let mut page = page(&[(3, HOST, El("p")), (4, 3, Text("a")), (5, 3, El("br")), (6, 3, El("br")), (7, 3, Text("b"))]);
    assert_eq!(page.step([4, 1], Step::Line, true), Some([3, 2]));
    assert_eq!(page.step([3, 2], Step::Line, true), Some([7, 0]));
    assert_eq!(page.step([7, 1], Step::Line, false), Some([3, 2]));
}

#[test]
fn a_finger_puts_the_caret() {
    let mut page = two_paragraphs();
    let touch = PointerInput { id: 9, kind: PointerKind::Touch, at: [25.0, 30.0], button: 0, buttons: 1, modifiers: Modifiers::default() };
    page.engine.pointer_down(touch);
    page.events();
    page.engine.pointer_up(PointerInput { buttons: 0, ..touch });
    page.events();
    assert_eq!(page.engine.selection(), Some([6, 3, 6, 3]));
    assert!(page.caret().is_some());
}

#[test]
fn a_composition_is_told_to_the_page() {
    let mut page = two_paragraphs();
    page.focus(HOST);
    page.engine.compose("ni".into(), 2);
    page.engine.compose("nih".into(), 3);
    page.engine.compose(String::new(), 0);
    assert_eq!(page.events(), ["compositionstart", "compositionupdate", "compositionupdate", "compositionend"]);
    page.engine.compose(String::new(), 0);
    assert!(page.events().is_empty());
}

#[test]
fn arrow_keys_belong_to_the_page() {
    let mut page = two_paragraphs();
    page.focus(HOST);
    page.engine.key(Key::new(4194322, 0, 0, false, Modifiers::default()), true);
    assert_eq!(page.events(), ["keydown"]);
    assert_eq!(page.engine.selection(), Some([4, 0, 4, 0]));
}
