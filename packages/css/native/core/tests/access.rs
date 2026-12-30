//! What a screen reader knows of a page, and what it can do there.

mod common;

use common::Page;
use vuegodot_css_core::dom::state;
use vuegodot_css_core::access::{access, role, text, AccessAction, AccessNode, AccessTree};
use vuegodot_css_core::input::TopKind;

struct Told(AccessTree);

impl Told {
    fn of(page: &mut Page) -> Told {
        page.flush();
        Told(page.engine.access_tree())
    }
    fn node(&self, id: u32) -> &AccessNode {
        self.0.nodes.iter().find(|n| n.id == id).unwrap_or_else(|| panic!("no node {id}: {:?}", self.lines()))
    }
    fn name(&self, id: u32) -> &str {
        self.0.text_of(self.node(id), text::NAME)
    }
    /// `id<parent role "name"`.
    fn lines(&self) -> Vec<String> {
        self.0.nodes.iter().map(|n| format!("{}<{} {} {:?}", n.id, n.parent, n.role, self.0.text_of(n, text::NAME))).collect()
    }
}

fn page(nodes: &[(u32, u32, &str, &str, &str)], texts: &[(u32, u32, &str)]) -> Page {
    let mut page = Page::new(nodes);
    for (id, parent, text) in texts {
        page.engine.create_text(*id, text);
        page.engine.insert(*id, *parent, 0);
    }
    page
}

#[test]
fn text_and_controls_come_in_the_order_of_the_page() {
    let mut page = page(
        &[
            (1, 0, "div", "", ""),
            (2, 1, "h1", "", "display:block"),
            (3, 1, "p", "", "display:block"),
            (4, 3, "b", "", ""),
            (5, 1, "button", "", ""),
            (6, 5, "span", "", ""),
            (7, 1, "a", "", ""),
        ],
        &[(20, 2, "Title"), (21, 3, " and one"), (22, 4, "two"), (23, 6, " Send "), (24, 7, "Home")],
    );
    page.engine.set_attribute(7, "href", Some("/"));
    let told = Told::of(&mut page);
    assert_eq!(told.lines(), ["2<0 4 \"Title\"", "22<0 4 \"two and one\"", "5<0 7 \"Send\"", "7<0 8 \"Home\""]);
    assert_eq!(told.node(2).level, 1);
    assert_eq!(told.0.text_of(told.node(7), text::URL), "/");
    assert!(told.node(5).flags & access::CLICKABLE != 0 && told.node(5).flags & access::FOCUSABLE != 0);
    assert!(told.node(5).rect[2] > 0.0);
}

#[test]
fn what_does_not_show_is_not_told() {
    let mut page = page(
        &[
            (1, 0, "div", "", ""),
            (2, 1, "p", "", "display:none"),
            (3, 1, "p", "", "visibility:hidden"),
            (4, 1, "p", "", ""),
            (5, 1, "p", "", ""),
            (6, 1, "img", "", ""),
            (7, 1, "p", "", ""),
        ],
        &[(20, 2, "a"), (21, 3, "b"), (22, 4, "c"), (23, 5, "d"), (24, 7, "e")],
    );
    page.engine.set_attribute(4, "aria-hidden", Some("true"));
    page.engine.set_attribute(5, "inert", Some(""));
    page.engine.set_attribute(6, "alt", Some(""));
    assert_eq!(Told::of(&mut page).lines(), ["24<0 4 \"e\""]);
}

#[test]
fn names_come_from_labels_first() {
    let mut page = page(
        &[
            (1, 0, "div", "", ""),
            (2, 1, "label", "", ""),
            (3, 1, "input", "", "display:block;width:100px;height:20px"),
            (4, 1, "button", "", ""),
            (5, 1, "input", "", "display:block;width:100px;height:20px"),
            (6, 1, "img", "", "width:10px;height:10px"),
        ],
        &[(20, 2, "Your name"), (21, 4, "x")],
    );
    page.engine.set_attribute(2, "for", Some("name"));
    page.engine.set_attribute(3, "id", Some("name"));
    page.engine.set_attribute(3, "value", Some("Ada"));
    page.engine.set_attribute(4, "aria-label", Some("Close"));
    page.engine.set_attribute(4, "title", Some("Closes it"));
    page.engine.set_attribute(5, "aria-labelledby", Some("nobody name"));
    page.engine.set_attribute(5, "type", Some("password"));
    page.engine.set_attribute(5, "value", Some("abc"));
    page.engine.set_attribute(6, "alt", Some("A cat"));
    let told = Told::of(&mut page);
    assert_eq!((told.name(3), told.name(4), told.name(6)), ("Your name", "Close", "A cat"));
    assert_eq!(told.0.text_of(told.node(3), text::VALUE), "Ada");
    assert_eq!(told.0.text_of(told.node(5), text::VALUE), "•••");
    assert_eq!(told.0.text_of(told.node(4), text::DESCRIPTION), "Closes it");
    assert_eq!((told.node(3).role, told.node(6).role), (role::TEXT_FIELD, role::IMAGE));
}

#[test]
fn states_follow_the_attributes() {
    let mut page = page(
        &[(1, 0, "div", "", ""), (2, 1, "div", "", ""), (3, 2, "div", "", ""), (4, 3, "div", "", ""), (5, 2, "div", "", ""), (6, 1, "div", "", ""), (7, 1, "button", "", "")],
        &[(20, 4, "First"), (21, 5, "Second"), (22, 6, "Dark"), (23, 7, "More")],
    );
    for (id, name, value) in [
        (2, "role", "tablist"), (4, "role", "tab"), (4, "aria-selected", "true"), (5, "role", "tab"), (5, "aria-selected", "false"), (6, "role", "switch"),
        (6, "aria-checked", "true"), (7, "aria-expanded", "false"), (7, "disabled", ""),
    ] {
        page.engine.set_attribute(id, name, Some(value));
    }
    let told = Told::of(&mut page);
    assert_eq!(told.node(2).place, [-1, 2]);
    assert_eq!((told.node(4).parent, told.node(4).place[0], told.node(5).place[0]), (2, 0, 1));
    assert_eq!(told.node(4).flags & (access::SELECTABLE | access::SELECTED), access::SELECTABLE | access::SELECTED);
    assert_eq!(told.node(5).flags & (access::SELECTABLE | access::SELECTED), access::SELECTABLE);
    assert_eq!((told.node(6).role, told.node(6).flags & access::CHECKED), (role::CHECK_BUTTON, access::CHECKED));
    assert_eq!(told.node(7).flags & (access::EXPANDABLE | access::EXPANDED | access::DISABLED), access::EXPANDABLE | access::DISABLED);
}

#[test]
fn a_link_around_a_button_tells_both_and_no_text_twice() {
    let mut page = page(&[(1, 0, "div", "", ""), (2, 1, "a", "", ""), (3, 2, "p", "", ""), (4, 2, "button", "", "display:inline-block")], &[(20, 3, "Story"), (21, 4, "Star")]);
    page.engine.set_attribute(2, "href", Some("/story"));
    assert_eq!(Told::of(&mut page).lines(), ["2<0 8 \"Story Star\"", "4<2 7 \"Star\""]);
}

#[test]
fn only_a_modal_dialog_is_told() {
    let mut page = page(&[(1, 0, "div", "", ""), (2, 1, "dialog", "", "display:block"), (3, 1, "p", "", "")], &[(20, 2, "Sure?"), (21, 3, "Behind")]);
    page.engine.show_top_layer(2, TopKind::Modal);
    let told = Told::of(&mut page);
    assert_eq!(told.lines(), ["2<0 44 \"\"", "20<2 4 \"Sure?\""]);
    assert!(told.node(2).flags & access::MODAL != 0);
    page.engine.hide_top_layer(2);
    page.engine.set_attribute(2, "style", Some("display:none"));
    assert_eq!(Told::of(&mut page).lines(), ["21<0 4 \"Behind\""]);
}

#[test]
fn a_list_that_scrolls_says_how_far() {
    let mut page = page(
        &[(1, 0, "div", "", ""), (2, 1, "div", "", "overflow-y:scroll;height:100px"), (3, 2, "p", "", "display:block;height:300px")],
        &[(20, 3, "Long")],
    );
    let told = Told::of(&mut page);
    assert_eq!((told.node(2).role, told.node(2).scroll), (role::SCROLL_VIEW, [0.0, 0.0, 0.0, 200.0]));
    let before = told.node(20).hash;
    let node = page.engine.node_of(2);
    page.engine.access_action(node, AccessAction::ScrollBy([0.0, 1.0]));
    let told = Told::of(&mut page);
    assert_eq!(told.node(2).scroll[1], 100.0);
    assert_ne!(told.node(20).hash, before);
    page.engine.access_action(node, AccessAction::ScrollTo([0.0, 500.0]));
    assert_eq!(Told::of(&mut page).node(2).scroll[1], 200.0);
}

#[test]
fn actions_arrive_as_events() {
    let mut page = page(
        &[(1, 0, "div", "", ""), (2, 1, "button", "", ""), (3, 1, "input", "", "display:block;width:100px;height:20px"), (4, 1, "input", "", "display:block;width:100px;height:20px")],
        &[(20, 2, "Go")],
    );
    page.engine.set_attribute(4, "type", Some("range"));
    for kind in ["click", "focusin", "input", "change"] {
        page.engine.listen(1, kind, true);
    }
    page.flush();
    let events = |page: &mut Page| {
        let mut out = Vec::new();
        while let Some(json) = page.engine.next_event() {
            page.engine.answer(false);
            out.push(json);
        }
        out
    };
    let [button, field, slider] = [2, 3, 4].map(|id| page.engine.node_of(id));
    page.engine.access_action(button, AccessAction::Click);
    let sent = events(&mut page);
    assert!(sent.iter().any(|e| e.contains("\"click\"") && e.contains("\"pointerId\":-1")), "{sent:?}");
    page.engine.access_action(field, AccessAction::SetText("hello"));
    events(&mut page);
    page.engine.access_action(slider, AccessAction::Increment);
    page.engine.access_action(slider, AccessAction::Increment);
    page.engine.access_action(slider, AccessAction::Decrement);
    assert!(events(&mut page).iter().any(|e| e.contains("\"change\"")));
    let told = Told::of(&mut page);
    assert_eq!(told.0.text_of(told.node(3), text::VALUE), "hello");
    assert_eq!(told.node(4).numbers, [51.0, 0.0, 100.0, 1.0]);
    page.engine.access_action(slider, AccessAction::SetNumber(20.0));
    assert_eq!(Told::of(&mut page).node(4).numbers[0], 20.0);
}

#[test]
fn a_click_listener_makes_a_plain_element_useful() {
    let mut page = page(
        &[(1, 0, "div", "", ""), (2, 1, "div", "", ""), (3, 2, "img", "", ""), (4, 1, "div", "", ""), (5, 1, "a", "", ""), (6, 1, "div", "", "")],
        &[(20, 4, "Row"), (21, 5, "More"), (22, 6, "Plain")],
    );
    page.engine.set_attribute(2, "aria-label", Some("Stars"));
    page.engine.set_attribute(2, "aria-current", Some("page"));
    page.engine.set_attribute(6, "aria-label", Some("Group"));
    for id in [1, 2, 4, 5] {
        page.engine.set_state(id, state::CLICKED_BY_SCRIPT, true);
    }
    page.engine.listen(1, "click", true);
    let told = Told::of(&mut page);
    assert_eq!(told.lines(), ["2<0 7 \"Stars\"", "20<0 4 \"Row\"", "5<0 8 \"More\"", "6<0 6 \"Group\"", "22<6 4 \"Plain\""]);
    assert!(told.node(2).flags & access::SELECTED != 0);
    assert_eq!([20, 5, 22].map(|id| told.node(id).flags & access::CLICKABLE != 0), [true, true, false]);
    let row = page.engine.node_of(20);
    page.engine.access_action(row, AccessAction::Click);
    assert!(page.engine.next_event().is_some_and(|e| e.contains("\"target\":4")));
}

#[test]
fn a_field_without_a_label_has_the_name_of_its_placeholder() {
    let mut page = page(&[(1, 0, "div", "", ""), (2, 1, "input", "", "display:block;width:100px;height:20px")], &[]);
    page.engine.set_attribute(2, "placeholder", Some("Search"));
    assert_eq!(Told::of(&mut page).name(2), "Search");
}
