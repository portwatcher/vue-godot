//! Elements in the same place share the rules that match (`src/places.rs`). Every page of these tests also looks through
//! all rules for each element, and a difference panics: a test that only calls `flush` checks that no list is too old.

mod common;

use common::Page;
use std::rc::Rc;
use vuegodot_css_core::dom::state;
use vuegodot_css_core::engine::Env;
use vuegodot_css_core::style::Style;

/// Pages as an app gets them, without the comparison.
fn page(nodes: &[(u32, u32, &str, &str, &str)]) -> Page {
    let mut page = Page::new(nodes);
    page.engine.places.checked = false;
    page
}

fn style(page: &Page, id: u32) -> Rc<Style> {
    page.engine.nodes[page.engine.node_of(id) as usize].style.clone()
}

/// The height that `.kin`, `.pick` and `.twice` leave above an element.
fn above(page: &mut Page, id: u32) -> f32 {
    page.flush();
    let margin = style(page, id).layout.margin.top;
    (0..99).map(|n| n as f32).find(|n| margin == taffy::style::LengthPercentageAuto::length(*n)).expect("whole pixels")
}

#[test]
fn elements_that_the_rules_cannot_tell_apart_have_one_place() {
    let mut page = page(&[(1, 0, "div", "", ""), (2, 1, "div", "row", "")]);
    page.flush();
    let mut id = 10;
    for index in 0..100 {
        // No rule asks for these classes, ids and values. Those for `.past` ask for a sibling.
        page.engine.create_element(id, "a");
        page.engine.set_attribute(id, "class", Some(&format!("on nobody-{index}{}", if index % 2 == 0 { " past" } else { "" })));
        page.engine.set_attribute(id, "id", Some(&format!("id-{index}")));
        page.engine.set_attribute(id, "type", Some(&format!("kind-{index}")));
        page.engine.set_attribute(id, "href", Some(&format!("#{index}")));
        page.engine.insert(id, 2, 0);
        page.engine.create_element(id + 1, "b");
        page.engine.insert(id + 1, id, 0);
        id += 2;
    }
    let before = page.engine.places.count();
    page.flush();
    // The row below, the link itself and below, and what is in it.
    assert!(page.engine.places.count() <= before + 4, "{} places, then {}", before, page.engine.places.count());
    // A state that a rule asks for makes another place.
    let before = page.engine.places.count();
    page.engine.set_state(10, 1, true);
    page.flush();
    assert_eq!(page.engine.places.count(), before + 1);
}

#[test]
fn equal_rules_in_different_places_share_the_style() {
    // The first element of a place looks through the rules, the others take the list, and `.badge` is another place.
    let mut page = page(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "w-20", ""),
        (3, 1, "div", "w-20", ""),
        (4, 1, "div", "w-20", ""),
        (5, 1, "div", "w-20 deep", ""),
        (6, 1, "div", "w-20 deep", ""),
    ]);
    page.flush();
    for id in 3..=6 {
        assert!(Rc::ptr_eq(&style(&page, 2), &style(&page, id)), "{id}");
    }
}

#[test]
fn a_rule_that_matches_twice_counts_with_its_strongest_selector() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "row", ""), (3, 2, "div", "twice kin", ""), (4, 2, "div", "twice kin", "")]);
    assert_eq!([3, 4].map(|id| above(&mut page, id)), [13.0, 14.0]);
}

#[test]
fn the_root_has_a_place_of_its_own() {
    let mut page = Page::new(&[(1, 0, "div", "row", ""), (2, 1, "div", "row", ""), (3, 2, "div", "row", ""), (4, 2, "div", "kin twice", "")]);
    assert_eq!([1, 2, 3].map(|id| above(&mut page, id)), [0.0, 0.0, 11.0]);
}

#[test]
fn a_parent_that_lost_its_children_and_changed_counts_as_it_is_now() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "top", ""), (3, 2, "div", "deep", ""), (4, 1, "div", "top", ""), (5, 4, "div", "deep", "")]);
    assert_eq!(page.rect(3)[3], 21.0);
    page.engine.take_out(3);
    page.flush();
    page.engine.set_attribute(2, "class", Some(""));
    page.flush();
    page.engine.insert(3, 2, 0);
    assert_eq!(page.rect(3)[3], 0.0);
    // The other way round, and with an element between that never had a style with a child.
    page.engine.take_out(3);
    page.engine.set_attribute(2, "class", Some("top"));
    page.flush();
    page.engine.create_element(6, "div");
    page.engine.insert(6, 2, 0);
    page.flush();
    page.engine.insert(3, 6, 0);
    assert_eq!(page.rect(3)[3], 21.0);
}

/// A rule with `:empty` marks the parent of a first child, and one that looks at siblings marks what comes in. This style
/// sheet has neither.
#[test]
fn a_child_finds_its_place_when_nothing_else_marks_it() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "details", "", ""), (3, 2, "p", "", ""), (4, 1, "details", "", ""), (5, 4, "p", "", "")]);
    page.engine.sheet = Default::default();
    page.engine.load(include_bytes!("ua.vgcss"), true).unwrap();
    assert_eq!((page.engine.sheet.empty_reach, page.engine.sheet.structure_reach), (0, 0));
    let shows = |page: &mut Page| {
        page.flush();
        style(page, 3).outer != vuegodot_css_core::style::Outer::None
    };
    page.engine.set_attribute(4, "open", Some(""));
    assert!(!shows(&mut page));
    page.engine.take_out(3);
    page.engine.set_attribute(2, "open", Some(""));
    page.flush();
    page.engine.insert(3, 2, 0);
    assert!(shows(&mut page));
    page.engine.take_out(3);
    page.flush();
    page.engine.set_attribute(2, "open", None);
    page.flush();
    page.engine.insert(3, 2, 0);
    assert!(!shows(&mut page));
    // From a closed one to an open one, and back.
    page.engine.insert(3, 4, 0);
    assert!(shows(&mut page));
    page.engine.insert(3, 2, 0);
    assert!(!shows(&mut page));
}

#[test]
fn a_style_between_two_updates_leaves_the_lists_alone() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "tick", ""), (3, 1, "div", "", "")]);
    page.flush();
    // The last element that got a style changes, and something asks for its styles before the next update.
    let node = page.engine.node_of(3);
    page.engine.set_attribute(3, "class", Some("star"));
    page.engine.restyle_pseudos(node);
    page.engine.placeholder_style(node);
    page.engine.create_element(4, "div");
    page.engine.insert(4, 1, 0);
    page.flush();
    page.engine.set_attribute(3, "class", Some(""));
    page.flush();
    let shows = |page: &Page, id: u32| page.engine.nodes[page.engine.node_of(id) as usize].pseudos[0] != vuegodot_css_core::dom::NONE;
    assert_eq!([2, 3, 4].map(|id| shows(&page, id)), [true, false, false]);
}

/// `.shut` counts only on a `.stem` that comes first, so on another one it marks nothing. What comes into that one later has
/// a place of its own all the same: its list has no rule for the `.bud` of a `.stem` without the class.
#[test]
fn a_change_that_marks_nothing_makes_another_place() {
    for (deep, id) in [(false, 3), (true, 4)] {
        let mut page = Page::new(&[
            (1, 0, "div", "", ""),
            (2, 1, "p", "", ""),
            (7, 2, "p", "", ""),
            (3, 2, "div", "stem", ""),
            (4, 3, "div", "", ""),
            (5, 4, "p", "", ""),
            (6, 1, "p", "", ""),
        ]);
        page.engine.places.checked = false;
        page.flush();
        page.engine.set_attribute(3, "class", Some("stem shut"));
        page.flush();
        // Two in the one with the class: the second one writes the list. Then one in a first `.stem` without it.
        for new in [10, 11] {
            page.engine.create_element(new, "div");
            page.engine.set_attribute(new, "class", Some("bud"));
            page.engine.insert(new, id, 0);
            page.flush();
        }
        for (new, tag, class, parent) in [(20, "div", "stem", 6), (21, "div", "", 20), (22, "div", "bud", if deep { 21 } else { 20 })] {
            page.engine.create_element(new, tag);
            page.engine.set_attribute(new, "class", Some(class));
            page.engine.insert(new, parent, 0);
        }
        assert_eq!([above(&mut page, 10), above(&mut page, 11), above(&mut page, 22)], [0.0, 0.0, 16.0], "deep: {deep}");
    }
}

#[test]
fn a_state_counts_where_a_rule_asks_for_it() {
    let mut page = page(&[
        (1, 0, "div", "", ""),
        (2, 1, "p", "", ""),
        (3, 1, "div", "stem", ""),
        (4, 3, "div", "bud", ""),
        (5, 3, "div", "bud", ""),
        (6, 1, "div", "stem", ""),
        (7, 6, "div", "bud", ""),
        (8, 6, "div", "bud", ""),
        (9, 3, "div", "bud", ""),
    ]);
    page.engine.set_state(6, state::FOCUS_WITHIN, true);
    page.engine.set_state(9, state::REQUIRED, true);
    assert_eq!([4, 5, 7, 8, 9].map(|id| above(&mut page, id)), [0.0, 0.0, 17.0, 17.0, 18.0]);
    // A rule asks for this state only above an element, so it is no reason for another place of the element itself.
    let before = page.engine.places.count();
    page.engine.set_state(5, state::FOCUS_WITHIN, true);
    page.flush();
    assert_eq!(page.engine.places.count(), before);
}

#[test]
fn every_change_of_a_place_reaches_its_element() {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "row", ""),
        (3, 2, "div", "kin", ""),
        (4, 3, "div", "pick", ""),
        (5, 2, "div", "kin", ""),
        (6, 5, "div", "pick", ""),
        (7, 1, "div", "row", ""),
        (8, 7, "div", "kin", ""),
        (9, 8, "div", "pick", ""),
    ]);
    page.flush();
    let steps: [&dyn Fn(&mut Page); 22] = [
        // The element itself: class, attribute, state, id.
        &|p| p.engine.set_attribute(3, "class", Some("kin on")),
        &|p| p.engine.set_attribute(4, "type", Some("radio")),
        &|p| p.engine.set_state(3, 1, true),
        &|p| p.engine.set_attribute(5, "id", Some("open")),
        // What is above it.
        &|p| p.engine.set_attribute(2, "class", Some("")),
        &|p| p.engine.set_attribute(2, "class", Some("row top")),
        &|p| p.engine.set_attribute(5, "type", Some("range")),
        &|p| p.engine.set_attribute(5, "type", None),
        &|p| p.engine.set_state(5, 1 << 6, true),
        &|p| p.engine.set_attribute(1, "class", Some("row")),
        // Another parent, another order, one more and one less.
        &|p| p.engine.insert(5, 7, 8),
        &|p| p.engine.insert(5, 7, 0),
        &|p| p.engine.insert(3, 4, 0),
        &|p| p.engine.insert(3, 2, 0),
        &|p| p.engine.insert(6, 3, 4),
        &|p| p.engine.remove(4),
        // The language.
        &|p| p.engine.set_attribute(1, "lang", Some("zh-CN")),
        &|p| p.engine.set_attribute(7, "lang", Some("en")),
        // The size of a container and of the screen, another style sheet.
        &|p| p.engine.set_attribute(7, "style", Some("container-type: inline-size; width: 200px")),
        &|p| p.engine.set_attribute(7, "style", Some("container-type: inline-size; width: 50px")),
        &|p| p.engine.set_env(Env { width: 600.0, height: 800.0, dark: true, reduced_motion: false, hover: true }),
        &|p| {
            p.engine.load(include_bytes!("ua.vgcss"), true).unwrap();
            p.engine.load(include_bytes!("app.vgcss"), false).unwrap();
        },
    ];
    for step in steps {
        step(&mut page);
        page.flush();
    }
}

#[test]
fn the_tables_have_a_limit() {
    use vuegodot_css_core::places::LIMIT;
    let mut page = page(&[(1, 0, "div", "", "")]);
    page.flush();
    // A chain of three elements with other states makes other places: more than the tables hold.
    let (mut most, mut cleared, mut last) = (0, 0, 0);
    for round in 0..40u32 {
        let first = 2 + round * 300;
        for index in 0..300 {
            let (id, bits) = (first + index, round * 300 + index);
            page.engine.create_element(id, "div");
            page.engine.set_attribute(id, "class", Some(["on", "press", "kin", "row"][bits as usize % 4]));
            for (bit, class) in ["mark", "deep", "late", "card", "off", "pick", "narrow", "twice", "sign", "star", "themed"].iter().enumerate() {
                if bits >> (bit + 2) & 1 != 0 {
                    let old = page.engine.nodes[page.engine.node_of(id) as usize].element.as_ref().unwrap().classes.clone();
                    let names: Vec<String> = old.iter().map(|c| page.engine.atoms.name(*c).to_string()).chain([class.to_string()]).collect();
                    page.engine.set_attribute(id, "class", Some(&names.join(" ")));
                }
            }
            page.engine.insert(id, 1, 0);
        }
        page.flush();
        let (bytes, count) = (page.engine.places.bytes(), page.engine.places.count());
        most = most.max(bytes);
        cleared += u32::from(count < last);
        last = count;
        for index in 0..300 {
            page.engine.remove(first + index);
        }
    }
    assert!(most > LIMIT / 2 && most <= LIMIT, "{most} bytes");
    assert!(cleared > 0, "the tables are never full");
}
