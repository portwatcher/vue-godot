//! `visibility` and `pointer-events` of a page with a lot in it.

mod common;

use common::Page;

/// A page with 50 rows, each with a text, in the root. The element 2 is the page.
fn page(style: &str) -> Page {
    let mut nodes = vec![(1, 0, "div", "", ""), (2, 1, "div", "", style)];
    nodes.extend((0..50).flat_map(|i| [(100 + 2 * i, 2, "div", "", "height: 10px; background: lime"), (101 + 2 * i, 100 + 2 * i, "span", "", "")]));
    let mut page = Page::new(&nodes);
    for i in 0..50 {
        page.engine.create_text(300 + i, "a");
        page.engine.insert(300 + i, 101 + 2 * i, 0);
    }
    page.flush();
    page
}

impl Page {
    fn style(&mut self, id: u32, style: &str) {
        self.engine.set_attribute(id, "style", Some(style));
    }
    /// How many styles and boxes the next frame makes.
    fn work(&mut self) -> (u32, u32) {
        self.engine.stats = Default::default();
        self.flush();
        (self.engine.stats.styled, self.engine.stats.painted)
    }
    fn texts(&self) -> usize {
        self.parts([400.0, 800.0]).iter().filter(|(_, what)| what.starts_with("a ")).count()
    }
}

#[test]
fn a_page_that_moves_is_neither_styled_nor_drawn_again() {
    let mut page = page("");
    page.style(2, "pointer-events: none");
    let (styled, painted) = page.work();
    assert!(styled <= 4 && painted == 0, "{styled} styles, {painted} boxes");
    assert_eq!(page.engine.hit_test([5.0, 5.0]), page.engine.node_of(1), "no row takes the press");
    page.style(2, "");
    let (styled, painted) = page.work();
    assert!(styled <= 4 && painted == 0, "{styled} styles, {painted} boxes");
    assert_ne!(page.engine.hit_test([5.0, 5.0]), page.engine.node_of(1));
}

#[test]
fn a_covered_page_comes_back_as_it_was() {
    let mut page = page("");
    let before = page.parts([400.0, 800.0]);
    assert_eq!(page.texts(), 50);
    page.style(2, "visibility: hidden");
    let (styled, painted) = page.work();
    assert!(styled <= 4 && painted == 0, "{styled} styles, {painted} boxes");
    assert_eq!(page.parts([400.0, 800.0]), []);
    page.style(2, "");
    let (styled, painted) = page.work();
    assert!(styled <= 4 && painted == 0, "{styled} styles, {painted} boxes");
    assert_eq!(page.parts([400.0, 800.0]), before);
}

#[test]
fn what_changed_in_a_covered_page_is_drawn_when_it_shows() {
    let mut page = page("visibility: hidden");
    page.style(100, "height: 30px; background: red");
    page.engine.set_text(301, "b");
    page.engine.remove(104);
    assert_eq!(page.work().1, 0);
    page.style(2, "");
    page.flush();
    let shown = page.parts([400.0, 800.0]);
    page.engine.repaint_at_once();
    page.flush();
    assert_eq!(page.parts([400.0, 800.0]), shown);
    assert_eq!(page.texts(), 48);
}

#[test]
fn an_element_with_its_own_value_keeps_it() {
    for (own, texts) in [("visibility: visible", 1), ("visibility: inherit", 0), ("visibility: unset", 0), ("visibility: initial", 1)] {
        // In a row, and in the line of a row.
        for id in [110, 111] {
            let mut page = page("");
            page.style(id, own);
            page.flush();
            page.style(2, "visibility: hidden");
            page.flush();
            assert_eq!(page.texts(), texts, "{own} of {id}");
            page.style(id, "");
            page.flush();
            assert_eq!(page.texts(), 0, "{own} of {id} is gone");
            page.style(id, own);
            page.flush();
            assert_eq!(page.texts(), texts, "{own} of {id} is back");
        }
    }
}

#[test]
fn a_word_in_a_line_can_hide() {
    let mut page = page("");
    page.style(111, "visibility: hidden");
    page.flush();
    assert_eq!(page.texts(), 49);
    page.style(111, "");
    page.flush();
    assert_eq!(page.texts(), 50);
}

#[test]
fn a_class_that_changes_no_answer_styles_only_its_element() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "themed", ""), (3, 2, "div", "", ""), (4, 3, "div", "", "")]);
    page.flush();
    for class in ["themed unknown", "themed", "themed other"] {
        page.engine.set_attribute(2, "class", Some(class));
        assert!(page.work().0 <= 4);
    }
}

#[test]
fn a_new_page_beside_another_one_styles_only_itself() {
    let mut page = page("");
    page.engine.create_element(500, "div");
    page.engine.insert(500, 1, 2);
    let (styled, _) = page.work();
    // Each element counts again for its pseudo elements.
    assert!(styled <= 8, "{styled} styles");
    page.engine.remove(500);
    let (styled, _) = page.work();
    assert!(styled <= 8, "{styled} styles");
}
