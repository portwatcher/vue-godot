mod common;

use common::Page;
use vuegodot_css_core::dom::state;
use vuegodot_css_core::engine::{flag, hosted, Env};
use vuegodot_css_core::host::hold;
use vuegodot_css_core::paint::bounds;
use vuegodot_css_core::style::Case;
use vuegodot_css_core::table::{media_matches, MediaEnv};
use vuegodot_css_core::value::Rgba;

#[test]
fn a_node_goes_before_a_child_or_to_the_end() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", ""), (3, 2, "p", "", "")]);
    // The id of a child, 0, an id that nobody has, and the id of a child of another parent.
    for (id, before) in [(4, 3), (5, 0), (6, 99), (7, 2), (8, 5)] {
        page.engine.create_element(id, "p");
        page.engine.insert(id, 2, before);
    }
    let children = |page: &Page, id: u32| -> Vec<u32> {
        let node = page.engine.node_of(id);
        page.engine.nodes[node as usize].children.iter().map(|n| page.engine.nodes[*n as usize].public).collect()
    };
    assert_eq!(children(&page, 2), [4, 3, 8, 5, 6, 7]);
    // A move to the end of the same parent, and an insert into itself and below itself.
    page.engine.insert(4, 2, 0);
    page.engine.insert(2, 2, 0);
    page.engine.insert(2, 3, 0);
    assert_eq!(children(&page, 2), [3, 8, 5, 6, 7, 4]);
    assert_eq!(children(&page, 1), [2]);
}

#[test]
fn a_later_layer_wins_over_specificity_and_order() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "w-20", "")]);
    assert_eq!(page.rect(2)[2], 20.0);
}

#[test]
fn important_wins_and_inline_style_wins_over_rules() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "late w-20", "width: 33px; height: 50px")]);
    assert_eq!(page.rect(2)[2..], [33.0, 7.0]);
}

#[test]
fn custom_properties_inherit_and_registered_ones_have_an_initial_value() {
    let mut page = Page::new(&[
        (1, 0, "div", "scope", ""),
        (2, 1, "div", "themed", ""),
        (3, 1, "div", "card", ""),
        (4, 3, "div", "w-20", ""),
        (5, 3, "div", "grow", ""),
    ]);
    assert_eq!(page.rect(2)[2], 42.0);
    assert_eq!(page.rect(5)[0], 23.0);
    assert_eq!(page.rect(5)[2], 177.0);
}

#[test]
fn has_and_state_changes_restyle() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "card", ""), (3, 2, "div", "on", "")]);
    assert_eq!(page.rect(3)[0], 0.0);
    page.engine.set_attribute(3, "class", Some("on mark"));
    assert_eq!(page.rect(3)[0], 10.0);
    page.engine.set_state(3, 1, true);
    assert_eq!(page.rect(3)[2], 77.0);
}

#[test]
fn media_queries_follow_the_viewport() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "wide", "")]);
    assert_eq!(page.rect(2)[2], 400.0);
    page.engine.set_env(Env { width: 600.0, height: 800.0, dark: false, reduced_motion: false, hover: true });
    assert_eq!(page.rect(2)[2], 500.0);
}

#[test]
fn media_conditions() {
    let env = MediaEnv { width: 700.0, height: 800.0, dark: true, reduced_motion: false, hover: false };
    let yes = [
        "", "screen", "(width>=40rem)", "(40rem<=width<60rem)", "(min-width:700px) and (hover:none)", "(width<3px) or (width>3px)",
        "print,(prefers-color-scheme:dark)", "not all and (width<3px)", "not (width<3px)", "(width>=1px) and (not (hover:hover))",
        "print,(width>1px)&&(height>1px)", "not (forced-colors:active)",
    ];
    let no = [
        "print", "(width>=60rem)", "(40rem<=width<43rem)", "not all", "(width>1px) and (hover:hover)", "print,(width>1px)&&(height<1px)",
        "(forced-colors:active)", "((width<1px) or (height<1px))",
    ];
    for query in yes {
        assert!(media_matches(query, &env), "{query}");
    }
    for query in no {
        assert!(!media_matches(query, &env), "{query}");
    }
}

#[test]
fn text_wraps_and_a_text_change_moves_what_follows() {
    let mut page = Page::new(&[(1, 0, "div", "", "font-size: 20px; line-height: 30px"), (2, 1, "div", "", "width: 50px"), (3, 1, "div", "", "height: 5px")]);
    page.engine.create_text(4, "aaa");
    page.engine.insert(4, 2, 0);
    assert_eq!(page.rect(3)[1], 30.0);
    page.engine.set_text(4, "aaa bbb ccc");
    assert_eq!(page.rect(3)[1], 90.0);
}

#[test]
fn a_box_is_as_tall_as_its_lines_when_a_line_only_just_fits() {
    let mut page = Page::new(&[(1, 0, "div", "", "font-size: 20px; line-height: 30px"), (2, 1, "div", "", "width: 69.99px")]);
    page.engine.create_text(3, "aaa bbb ccc");
    page.engine.insert(3, 2, 0);
    // The first line has 70 px. It stands in the box because of the room for rounding errors, so there are two lines.
    assert_eq!(page.rect(2)[3], 60.0);
}

#[test]
fn grid_absolute_and_transform() {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", "display: grid; grid-template-columns: 1fr 2fr; width: 300px; position: relative; height: 40px"),
        (3, 2, "div", "", ""),
        (4, 2, "div", "", ""),
        (5, 2, "div", "", "position: absolute; left: 50%; width: 20px; height: 20px; transform: translate(-50%, 0) scale(2)"),
    ]);
    assert_eq!(page.rect(4), [100.0, 0.0, 200.0, 40.0]);
    assert_eq!(page.rect(5), [130.0, -10.0, 40.0, 40.0]);
}

#[test]
fn a_transform_turns_around_its_origin() {
    let turned = "transform: rotate(90deg) scale(1.5, 0.5)";
    // The border box is 120 x 80 pixels and starts at 100, 100. Its place after the transform is that of Chrome.
    for (origin, transform, place) in [
        ("50%", turned, [140.0, 50.0, 40.0, 180.0]),
        ("top left", turned, [60.0, 100.0, 40.0, 180.0]),
        ("right", turned, [200.0, -40.0, 40.0, 180.0]),
        ("bottom", turned, [160.0, 90.0, 40.0, 180.0]),
        ("10px 25%", turned, [80.0, 105.0, 40.0, 180.0]),
        ("calc(100% + 10px) -20px", turned, [180.0, -115.0, 40.0, 180.0]),
        ("left top", "translate: 10px 20px; scale: 2 1", [110.0, 120.0, 240.0, 80.0]),
        ("100% 0", "scale: 0.5; rotate: 180deg", [220.0, 60.0, 60.0, 40.0]),
        ("0 0 9px", "transform: translate(50%, 10px) rotate(90deg)", [80.0, 110.0, 80.0, 120.0]),
        ("0 0", "color: red", [100.0, 100.0, 120.0, 80.0]),
    ] {
        let style = format!("box-sizing: content-box; width: 100px; height: 60px; border: 10px solid; {transform}; transform-origin: {origin}");
        let mut page = Page::new(&[(1, 0, "div", "", "padding: 100px"), (2, 1, "div", "", &style)]);
        let found = page.rect(2);
        assert!(found.iter().zip(place).all(|(a, b)| (a - b).abs() < 0.01), "{origin}, {transform}: {found:?}");
        // The mouse finds it there.
        let hit = |page: &Page, x: f32, y: f32| page.engine.public(page.engine.hit_test([x, y]));
        let [x, y, w, h] = place;
        assert_eq!([hit(&page, x + w - 2.0, y.max(0.0) + 2.0), hit(&page, x + w / 2.0, y + h - 2.0), hit(&page, x + w / 2.0, y + h + 2.0)], [2, 2, 1], "{origin}, {transform}");
        // A percentage follows the size of the box.
        page.engine.set_attribute(2, "style", Some(&style.replace("100px", "200px")));
        let mut wide = Page::new(&[(1, 0, "div", "", "padding: 100px"), (2, 1, "div", "", &style.replace("100px", "200px"))]);
        assert_eq!(page.rect(2), wide.rect(2), "{origin}, {transform}, a wider box");
    }
}

#[test]
fn a_transformed_box_holds_fixed_and_absolute_descendants() {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", "height: 30px"),
        (3, 1, "div", "", "translate: 0 100%; height: 40px"),
        (4, 3, "div", "", "position: fixed; left: 5px; top: 5px; width: 10px; height: 10px"),
        (5, 3, "div", "", "position: absolute; width: 10px; height: 10px"),
    ]);
    assert_eq!(page.rect(4), [5.0, 75.0, 10.0, 10.0]);
    assert_eq!(page.rect(5), [0.0, 70.0, 10.0, 10.0]);
}

#[test]
fn a_nested_flex_row_fits_into_the_space_it_has() {
    let column = "width: 100px; display: flex; flex-direction: column; align-items: flex-start";
    let mut page = Page::new(&[
        (1, 0, "div", "", "font-size: 20px; line-height: 30px"),
        (2, 1, "div", "", column),
        (3, 2, "div", "", "display: flex"),
        (4, 3, "div", "", ""),
        (6, 1, "div", "", column),
        (7, 6, "div", "", "display: flex"),
        (8, 7, "div", "", ""),
    ]);
    for (text, parent, content) in [(5, 4, "aaaa bbbb cccc"), (9, 8, "aaa")] {
        page.engine.create_text(text, content);
        page.engine.insert(text, parent, 0);
    }
    assert_eq!(page.rect(3), [0.0, 0.0, 100.0, 60.0]);
    assert_eq!(page.rect(7)[2], 30.0);
}

#[test]
fn a_tall_button_centres_its_text_and_a_select_is_as_wide_as_its_options() {
    let mut page = Page::new(&[
        (1, 0, "div", "", "font-size: 20px; line-height: 30px"),
        (2, 1, "button", "", "height: 90px; display: block; line-height: 30px"),
        (3, 1, "select", "", "appearance: none; font-size: 20px; line-height: 30px"),
        (4, 3, "option", "", ""),
        (5, 3, "option", "", ""),
    ]);
    for (text, parent, content) in [(6, 2, "a"), (7, 4, "a"), (8, 5, "aaaa")] {
        page.engine.create_text(text, content);
        page.engine.insert(text, parent, 0);
    }
    let text = page.rect(6);
    assert_eq!(text[1] + text[3] / 2.0, 45.0);
    assert_eq!((page.rect(3)[2], page.rect(3)[3]), (40.0, 30.0));
    assert_eq!(page.engine.text_state(page.engine.node_of(3)).unwrap().0, "a");
    page.engine.set_attribute(5, "selected", Some(""));
    assert_eq!(page.engine.text_state(page.engine.node_of(3)).unwrap().0, "aaaa");
    // A caller can also send only the text of the chosen option.
    page.engine.remove(4);
    page.engine.remove(5);
    page.engine.create_text(9, "bb");
    page.engine.insert(9, 3, 0);
    assert_eq!(page.engine.text_state(page.engine.node_of(3)).unwrap().0, "bb");
    assert_eq!(page.rect(3)[2], 20.0);
    // A second text has all the labels, one in each line. It gives only the width.
    page.engine.create_text(10, "a\nbbbb\nbb");
    page.engine.insert(10, 3, 0);
    assert_eq!(page.engine.text_state(page.engine.node_of(3)).unwrap().0, "bb");
    assert_eq!(page.rect(3)[2], 40.0);
    page.engine.set_text(10, "bbb");
    assert_eq!(page.rect(3)[2], 30.0);
}

#[test]
fn a_long_option_stays_in_the_content_box_of_its_select() {
    let look = "appearance: none; font-size: 20px; line-height: 30px; width: 60px; padding: 5px 20px 5px 10px";
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "select", "", look),
        (3, 1, "select", "", &format!("{look}; overflow: hidden; text-overflow: ellipsis")),
        (4, 1, "select", "", &format!("{look}; overflow: hidden; text-overflow: ellipsis")),
    ]);
    for (text, parent, content) in [(5, 2, "aaaaaaaaaa"), (6, 3, "aaaaaaaaaa"), (7, 4, "aa")] {
        page.engine.create_text(text, content);
        page.engine.insert(text, parent, 0);
    }
    page.flush();
    let state = |page: &Page, id: u32| page.log.borrow().states[&page.engine.item_of(page.engine.node_of(id))];
    for id in [2, 3, 4] {
        let state = state(&page, id);
        assert_eq!((state.clip, state.clip_rect[0], state.clip_rect[2]), (1, 10.0, 60.0));
    }
    // Only the option that is too long gets an ellipsis, after the letters that leave room for it.
    let at: Vec<f32> = page.log.borrow().placed.iter().map(|p| p.1).collect();
    assert_eq!(at, [10.0, 10.0, 60.0, 10.0]);
    // The three options, the ellipsis and the line that holds the controls.
    assert_eq!(page.log.borrow().live_paragraphs, 5);
    page.engine.set_text(6, "a");
    page.flush();
    assert_eq!(page.log.borrow().live_paragraphs, 4);
}

#[test]
fn a_control_in_a_line_keeps_its_padding_and_stands_on_the_baseline() {
    let mut page = Page::new(&[
        (1, 0, "div", "", "font-size: 20px; line-height: 20px"),
        (2, 1, "input", "", "font-size: 20px; line-height: 20px; width: 60px; height: 40px; padding: 0 10%"),
    ]);
    page.engine.set_attribute(2, "value", Some("a"));
    page.engine.create_text(3, "a");
    page.engine.insert(3, 1, 0);
    let (text, input) = (page.rect(3), page.rect(2));
    assert_eq!(input, [0.0, 0.0, 140.0, 40.0]);
    assert_eq!(text[1] + text[3] / 2.0, 20.0);
    let at: Vec<f32> = page.log.borrow().placed.iter().map(|p| p.1.round()).collect();
    assert_eq!(at, [140.0, 40.0]);
}

#[test]
fn insert_moves_a_node_and_remove_frees_everything() {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", "height: 10px"),
        (3, 1, "div", "", "height: 20px"),
        (4, 3, "div", "", "height: 5px"),
    ]);
    page.engine.create_text(5, "text");
    page.engine.insert(5, 4, 0);
    page.flush();
    page.engine.insert(3, 1, 2);
    assert_eq!(page.rect(2)[1], 20.0);
    page.engine.remove(3);
    assert_eq!(page.rect(2)[1], 0.0);
    assert_eq!(page.log.borrow().live_items, 2);
    assert_eq!(page.log.borrow().live_paragraphs, 0);
}

#[test]
fn an_insert_into_its_own_subtree_does_nothing() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", ""), (3, 2, "div", "", "height: 4px")]);
    page.engine.insert(2, 3, 0);
    page.engine.insert(2, 2, 0);
    page.engine.insert(77, 1, 0);
    assert_eq!(page.rect(2)[3], 4.0);
}

#[test]
fn detach_keeps_a_subtree_and_remove_forgets_its_ids() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", "height: 10px"), (3, 2, "div", "", "height: 4px")]);
    page.flush();
    page.engine.take_out(2);
    page.flush();
    assert_eq!(page.log.borrow().live_items, 1);
    page.engine.insert(2, 1, 0);
    assert_eq!(page.rect(3)[3], 4.0);
    page.engine.remove(2);
    page.engine.create_element(9, "div");
    page.engine.insert(9, 1, 0);
    page.engine.set_attribute(3, "style", Some("height: 50px"));
    assert_eq!(page.rect(9)[3], 0.0);
}

/// Random changes must give the same boxes as a fresh page with the final tree.
#[test]
fn incremental_updates_equal_a_fresh_build() {
    const STYLES: [&str; 9] = [
        "", "display: flex; gap: 3px", "display: inline-block; padding: 2px", "display: none", "position: absolute; width: 9px; height: 8px",
        "display: inline", "height: 12px; margin: 5px", "display: grid; grid-template-columns: 1fr 1fr", "position: relative; font-size: 12px",
    ];
    const CLASSES: [&str; 5] = ["", "card", "mark", "grow", "scope"];
    let mut seed = 7u32;
    let mut random = |n: usize| {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (seed >> 16) as usize % n
    };
    for round in 0..4000 {
        // `tree[id]` is the parent, the children in order and the content. Even ids are elements.
        let mut children: Vec<Vec<u32>> = vec![Vec::new(); 2];
        let mut looks: Vec<(usize, usize)> = vec![(0, 0); 2];
        let mut page = Page::new(&[(1, 0, "div", "", "")]);
        for step in 0..60 {
            let mut live = vec![1u32];
            let mut at = 0;
            while at < live.len() {
                live.extend(&children[live[at] as usize]);
                at += 1;
            }
            let elements: Vec<u32> = live.iter().copied().filter(|id| *id == 1 || id % 2 == 0).collect();
            let picked = live[random(live.len())];
            match random(6) {
                0..=2 => {
                    let id = children.len() as u32;
                    children.push(Vec::new());
                    looks.push((random(STYLES.len()), random(CLASSES.len())));
                    if id % 2 == 0 {
                        page.engine.create_element(id, "div");
                        page.engine.set_attribute(id, "style", Some(STYLES[looks[id as usize].0]));
                        page.engine.set_attribute(id, "class", Some(CLASSES[looks[id as usize].1]));
                    } else {
                        page.engine.create_text(id, &"word ".repeat(looks[id as usize].0));
                    }
                    let parent = elements[random(elements.len())];
                    let siblings = &mut children[parent as usize];
                    let place = random(siblings.len() + 1);
                    page.engine.insert(id, parent, siblings.get(place).copied().unwrap_or(0));
                    siblings.insert(place, id);
                }
                3 if picked != 1 => {
                    for list in &mut children {
                        list.retain(|id| *id != picked);
                    }
                    if random(2) == 0 {
                        page.engine.remove(picked);
                    } else {
                        page.engine.take_out(picked);
                    }
                }
                _ if picked != 1 && picked % 2 == 0 => {
                    looks[picked as usize] = (random(STYLES.len()), random(CLASSES.len()));
                    page.engine.set_attribute(picked, "style", Some(STYLES[looks[picked as usize].0]));
                    page.engine.set_attribute(picked, "class", Some(CLASSES[looks[picked as usize].1]));
                }
                _ => {}
            }
            if random(3) == 0 {
                page.flush();
            }
            let _ = step;
        }
        page.flush();
        let mut fresh = Page::new(&[(1, 0, "div", "", "")]);
        let mut order = vec![1u32];
        let mut at = 0;
        while at < order.len() {
            let parent = order[at];
            for &id in &children[parent as usize] {
                let (style, class) = looks[id as usize];
                if id % 2 == 0 {
                    fresh.engine.create_element(id, "div");
                    fresh.engine.set_attribute(id, "style", Some(STYLES[style]));
                    fresh.engine.set_attribute(id, "class", Some(CLASSES[class]));
                } else {
                    fresh.engine.create_text(id, &"word ".repeat(style));
                }
                fresh.engine.insert(id, parent, 0);
                order.push(id);
            }
            at += 1;
        }
        fresh.flush();
        for id in order {
            let boxes = [&page, &fresh].map(|p| p.engine.rect(p.engine.node_of(id)));
            assert_eq!(boxes[0], boxes[1], "round {round}, node {id}");
        }
        let count = |p: &Page| (p.log.borrow().live_items, p.log.borrow().live_paragraphs);
        assert_eq!(count(&page), count(&fresh), "round {round}: boxes or paragraphs leak");
    }
}

#[test]
fn a_colour_change_repaints_one_box_and_does_not_lay_out() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", "background: red; height: 9px"), (3, 1, "div", "", "background: red; height: 9px")]);
    page.flush();
    page.log.borrow_mut().boxes = 0;
    page.engine.stats = Default::default();
    page.engine.set_attribute(2, "style", Some("background: blue; height: 9px"));
    page.flush();
    assert_eq!(page.log.borrow().boxes, 1);
    assert_eq!((page.engine.stats.painted, page.engine.stats.measured, page.engine.stats.boxes_built), (1, 0, 0));
}

/// The fills that the items of `html` and `body` hold.
fn fills(page: &mut Page) -> [Vec<Rgba>; 2] {
    page.flush();
    [1, 2].map(|id| {
        let item = page.engine.item_of(page.engine.node_of(id));
        page.log.borrow().boxes_in.get(&item).into_iter().flatten().map(|b| b.fill).filter(|f| f.a > 0.0).collect()
    })
}

#[test]
fn the_background_of_the_page_follows_html_and_body() {
    const RED: Rgba = Rgba { r: 1.0, g: 0.0, b: 0.0, a: 1.0 };
    const LIME: Rgba = Rgba { r: 0.0, g: 1.0, b: 0.0, a: 1.0 };
    const BLUE: Rgba = Rgba { r: 0.0, g: 0.0, b: 1.0, a: 1.0 };
    let mut page = Page::new(&[(1, 0, "html", "", "display: block"), (2, 1, "body", "", "display: block; height: 9px; background: red"), (3, 2, "div", "", "height: 5px")]);
    let look = |page: &mut Page, id: u32, style: &str| page.engine.set_attribute(id, "style", Some(style));
    assert_eq!(fills(&mut page), [vec![RED], vec![]]);
    // The other boxes stay as they are.
    page.engine.stats = Default::default();
    look(&mut page, 2, "display: block; height: 9px; background: lime");
    assert_eq!(fills(&mut page), [vec![LIME], vec![]]);
    assert_eq!((page.engine.stats.painted, page.engine.stats.measured), (2, 0));
    assert_eq!(page.engine.computed(2, "background-color", 0), "rgb(0, 255, 0)");
    // With a background of `html`, `body` draws its own.
    look(&mut page, 1, "display: block; background: blue");
    assert_eq!(fills(&mut page), [vec![BLUE], vec![LIME]]);
    look(&mut page, 1, "display: block; background: red");
    assert_eq!(fills(&mut page), [vec![RED], vec![LIME]]);
    look(&mut page, 1, "display: block");
    assert_eq!(fills(&mut page), [vec![LIME], vec![]]);
    look(&mut page, 2, "display: block; height: 9px");
    assert_eq!(fills(&mut page), [vec![], vec![]]);
    // It goes and comes with `body`.
    look(&mut page, 2, "display: block; height: 9px; background: red");
    assert_eq!(fills(&mut page), [vec![RED], vec![]]);
    page.engine.take_out(2);
    assert_eq!(fills(&mut page)[0], []);
    page.engine.insert(2, 1, 0);
    assert_eq!(fills(&mut page), [vec![RED], vec![]]);
}

#[test]
fn a_change_after_the_first_paint_leaves_other_texts_alone() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", ""), (3, 1, "div", "", "")]);
    for (id, parent) in [(4, 2), (5, 3)] {
        page.engine.create_text(id, "some text");
        page.engine.insert(id, parent, 0);
    }
    page.flush();
    page.engine.stats = Default::default();
    page.engine.set_attribute(2, "style", Some("background: blue"));
    page.flush();
    assert_eq!(page.engine.stats.painted, 1);
}

#[test]
fn a_move_draws_nothing_again() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", "background: red; height: 9px"), (3, 1, "div", "", "background: blue; height: 9px")]);
    page.flush();
    page.log.borrow_mut().boxes = 0;
    page.engine.insert(3, 1, 2);
    page.flush();
    assert_eq!(page.log.borrow().boxes, 0);
    assert_eq!(page.engine.rect(page.engine.node_of(3)).map(|r| r[1]), Some(0.0));
    assert_eq!(page.engine.rect(page.engine.node_of(2)).map(|r| r[1]), Some(9.0));
}

#[test]
fn borders_have_whole_pixels_of_the_screen() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", "border: 1px solid red; height: 10px; box-sizing: content-box")]);
    page.engine.set_screen(2.5, [0.0; 4]);
    page.flush();
    assert_eq!(page.engine.rect(page.engine.node_of(2)).map(|r| r[3]), Some(10.0 + 2.0 * 0.8));
}

#[test]
fn a_broken_table_is_refused() {
    let mut page = Page::new(&[(1, 0, "div", "", "")]);
    assert!(page.engine.load(b"nope", false).is_err());
    let table = include_bytes!("cascade.vgcss");
    assert!(page.engine.load(&table[..table.len() / 2], false).is_err());
}

#[test]
fn new_tables_take_the_place_of_the_old_ones() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", "display: block; height: 100px; overflow: auto"), (3, 2, "div", "w-20", "display: block; height: 500px")]);
    assert_eq!(page.rect(3)[2], 20.0);
    page.engine.scroll_to(page.engine.node_of(2), [0.0, 40.0]);
    assert_eq!(page.rect(3)[1], -40.0);
    // Without `w-20` the box is as wide as the one around it, which stays where it was scrolled to.
    page.engine.clear_tables();
    page.engine.load(include_bytes!("counters.vgcss"), false).unwrap();
    let [_, y, width, _] = page.rect(3);
    assert!(y == -40.0 && width > 100.0, "{y} {width}");
    // And back, many times: the sheet does not grow.
    let mut sizes = Vec::new();
    for _ in 0..3 {
        page.engine.clear_tables();
        page.engine.load(include_bytes!("cascade.vgcss"), false).unwrap();
        assert_eq!(page.rect(3)[1..3], [-40.0, 20.0]);
        sizes.push((page.engine.sheet.rules.len(), page.engine.sheet.media.len(), page.engine.sheet.asked.len()));
    }
    assert!(sizes.iter().all(|size| *size == sizes[0]));
}

#[test]
fn a_batch_uses_the_string_table() {
    let mut page = Page::new(&[(1, 0, "div", "", "")]);
    let mut numbers: Vec<u8> = Vec::new();
    let mut texts = String::new();
    let mut op = |list: &[u32], text: Option<&str>| {
        numbers.extend(list.iter().flat_map(|n| n.to_le_bytes()));
        if let Some(text) = text {
            numbers.extend((text.encode_utf16().count() as u32).to_le_bytes());
            texts.push_str(text);
        }
    };
    op(&[1, 0], Some("div"));
    op(&[1, 1], Some("title"));
    op(&[1, 2], Some("style"));
    op(&[13, 2, 0], None);
    // More bytes than UTF-16 units.
    op(&[14, 2, 1], Some("Zoë 😀"));
    op(&[14, 2, 2], Some("width: 40px; height: env(safe-area-inset-bottom)"));
    op(&[4, 2, 1, 0], None);
    page.engine.set_screen(2.0, [1.0, 2.0, 34.0, 4.0]);
    assert_eq!(vuegodot_css_core::ffi::apply(&mut page.engine, &numbers, &texts), Some(4));
    page.engine.update();
    let node = page.engine.node_of(2);
    assert_eq!(page.engine.rect(node).map(|r| [r[2], r[3]]), Some([40.0, 34.0]));
    // A string that nobody defined, a text that is too short, half a character, and half a number.
    let list = |list: &[u32]| list.iter().flat_map(|n| n.to_le_bytes()).collect::<Vec<u8>>();
    assert_eq!(vuegodot_css_core::ffi::apply(&mut page.engine, &list(&[13, 3, 9]), ""), None);
    assert_eq!(vuegodot_css_core::ffi::apply(&mut page.engine, &list(&[2, 3, 4]), "abc"), None);
    assert_eq!(vuegodot_css_core::ffi::apply(&mut page.engine, &list(&[2, 3, 1]), "😀"), None);
    assert_eq!(vuegodot_css_core::ffi::apply(&mut page.engine, &[13, 0, 0], ""), None);
}

#[test]
fn inline_content_has_a_rectangle_for_each_line() {
    let mut page = Page::new(&[(1, 0, "div", "", "width: 60px; font-size: 10px"), (2, 1, "span", "", "")]);
    page.engine.create_text(3, "aaaa bbbb cccc dddd");
    page.engine.insert(3, 2, 0);
    page.engine.update();
    let lines = page.engine.line_rects(page.engine.node_of(2));
    assert_eq!(lines.len(), 2);
    assert!(lines[1][1] > lines[0][1]);
}

#[test]
fn a_picture_follows_its_ratio_and_object_fit() {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "img", "", "display: block; width: 100px"),
        (3, 1, "img", "", "display: block; max-width: 100%; height: auto"),
        (4, 1, "img", "", "display: block; width: 100px; height: 100px; object-fit: cover"),
    ]);
    page.engine.set_natural_size(2, 200.0, 300.0);
    page.engine.set_picture(3, Some([800.0, 200.0]));
    assert_eq!(page.rect(2)[2..], [100.0, 150.0]);
    assert_eq!(page.rect(3)[2..], [400.0, 100.0]);
    page.engine.set_picture(4, Some([200.0, 100.0]));
    page.flush();
    assert_eq!(page.log.borrow_mut().picture.take(), Some(([0.0, 0.0, 100.0, 100.0], [0.25, 0.0, 0.5, 1.0])));
    page.engine.set_attribute(4, "style", Some("display: block; width: 100px; height: 100px; object-fit: contain; object-position: right bottom"));
    page.flush();
    assert_eq!(page.log.borrow_mut().picture.take(), Some(([0.0, 50.0, 100.0, 50.0], [0.0, 0.0, 1.0, 1.0])));
    page.engine.remove(4);
    assert_eq!(page.log.borrow().let_go, [4]);
}

#[test]
fn a_shadow_shows_through_no_transparent_box() {
    let shadow = "width: 100px; height: 100px; box-shadow: 2px 4px 16px rgb(0 0 0 / 35%); background:";
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", &format!("{shadow} none")), (3, 1, "div", "", &format!("{shadow} white"))]);
    page.flush();
    let log = page.log.borrow();
    let shadows: Vec<_> = log.shadows.iter().map(|b| (b.hollow, b.from, [b.x, b.y])).collect();
    assert_eq!(shadows, [(true, [0.0; 2], [2.0, 4.0]), (false, [0.0; 2], [2.0, 4.0])]);
}

#[test]
fn a_text_shadow_is_faint_copies_behind_the_text() {
    let mut page = Page::new(&[(1, 0, "div", "", "color: white; text-shadow: 0 2px 4px rgb(0 0 0 / 34%)"), (2, 1, "div", "", "")]);
    page.engine.create_text(3, "ab");
    page.engine.insert(3, 2, 0);
    page.flush();
    let inks = std::mem::take(&mut page.log.borrow_mut().inks);
    let (text, copies) = inks.split_last().unwrap();
    assert_eq!([text.r, text.a], [1.0, 1.0]);
    assert!(copies.len() >= 8 && copies.iter().all(|c| c.r == 0.0 && c.a < 0.1), "{copies:?}");
    // Where half of the copies meet, the shadow is half as strong as it asks for.
    let half = 1.0 - copies.iter().take(copies.len() / 2).fold(1.0, |left, c| left * (1.0 - c.a));
    assert!((half - 0.17).abs() < 0.01, "{half}");
    let read = |page: &mut Page, value: &str| {
        page.engine.set_attribute(2, "style", Some(&format!("text-shadow: {value}")));
        page.flush();
        (page.engine.computed(2, "text-shadow", 0), std::mem::take(&mut page.log.borrow_mut().inks).len())
    };
    assert_eq!(read(&mut page, "1px 1px red"), ("rgb(255, 0, 0) 1px 1px 0px".into(), 2));
    assert_eq!(read(&mut page, "none"), ("none".into(), 1));
    // Not valid for a text, so the inherited one stays.
    assert_eq!(read(&mut page, "inset 1px 1px red").0, "rgba(0, 0, 0, 0.34) 0px 2px 4px");
}

#[test]
fn a_blurred_picture_is_never_drawn_sharp() {
    let blur = "display: block; width: 100px; height: 100px; filter: blur(8px)";
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", "width: 100px; height: 100px; overflow: hidden; border-radius: 10px"),
        (3, 2, "img", "", blur),
    ]);
    page.engine.set_picture(3, Some([100.0, 100.0]));
    page.flush();
    assert_eq!(page.log.borrow_mut().picture.take(), None);
    assert_eq!(page.log.borrow_mut().blurred.take(), Some((8.0, [0.0, 0.0, 100.0, 100.0])));
    let read = |page: &mut Page, value: &str| {
        page.engine.set_attribute(3, "style", Some(&format!("{blur}; filter: {value}")));
        page.flush();
        page.engine.computed(3, "filter", 0)
    };
    // Tailwind leaves gaps between the functions that are not set.
    assert_eq!(read(&mut page, "blur(3px)  brightness(1.1) blur(4px)"), "blur(5px)");
    assert_eq!(page.log.borrow_mut().blurred.take().map(|b| b.0), Some(5.0));
    // Not valid: the value before it stays.
    for bad in ["blur(-1px)", "blur(5)", "blur(10%)", "smear(4px)", "4px"] {
        assert_eq!(read(&mut page, bad), "blur(8px)", "{bad}");
    }
    assert_eq!(page.log.borrow_mut().picture.take(), None);
    assert_eq!(read(&mut page, "none"), "none");
    assert_eq!(page.log.borrow_mut().picture.take(), Some(([0.0, 0.0, 100.0, 100.0], [0.0, 0.0, 1.0, 1.0])));
}

#[test]
fn a_mask_cuts_a_control_that_fills_a_round_box() {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", "width: 100px; height: 100px; overflow: hidden; border-radius: 10px"),
        (3, 2, "div", "", "height: 100px; background: red"),
    ]);
    page.flush();
    assert_eq!(page.log.borrow().cuts, 0, "a background draws its own corners");
    page.engine.set_hosted(3, hosted::CONTROL, true);
    page.flush();
    assert_eq!(page.log.borrow().cuts, 1);
}

#[test]
fn width_and_height_attributes_reserve_the_ratio() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "img", "", "display: block; width: 100%; height: auto")]);
    page.engine.set_attribute(2, "width", Some("400"));
    page.engine.set_attribute(2, "height", Some("100"));
    assert_eq!(page.rect(2)[2..], [400.0, 100.0]);
    page.engine.set_natural_size(2, 100.0, 50.0);
    assert_eq!(page.rect(2)[2..], [400.0, 200.0]);
}

#[test]
fn a_hosted_control_follows_the_content_box() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "godot-view", "", "display: block; padding: 10px; height: 50px; margin-top: 5px")]);
    page.engine.set_hosted(2, hosted::CONTROL, true);
    page.flush();
    let (_, rect, matrix) = page.engine.slot(2).unwrap();
    assert_eq!(rect[..2], [10.0, 10.0]);
    assert_eq!(rect[3], 50.0);
    assert_eq!(matrix[4..], [0.0, 5.0]);
    page.engine.set_attribute(2, "style", Some("display: none"));
    page.flush();
    assert!(page.engine.slot(2).is_none());
}

#[test]
fn the_language_reaches_selectors_and_fonts() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "sign", ""), (3, 2, "span", "", "font-family: serif")]);
    page.engine.create_text(4, "text");
    page.engine.insert(4, 3, 0);
    let width = page.rect(2)[2];
    assert_ne!(width, 88.0);
    page.engine.set_attribute(1, "lang", Some("zh-Hans"));
    assert_eq!(page.rect(2)[2], 88.0);
    assert!(page.log.borrow().fonts.iter().any(|f| f == "serif|zh-Hans"));
    page.engine.set_attribute(2, "lang", Some("zhx"));
    assert_eq!(page.rect(2)[2], width);
}

#[test]
fn a_drawing_of_one_colour_is_white_with_a_tone() {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "svg", "", "display: block; width: 48px; height: 24px; color: rgb(255 0 0 / 50%)"),
        (3, 2, "path", "", ""),
    ]);
    for (id, name, value) in [(2, "viewBox", "0 0 24 24"), (2, "fill", "none"), (2, "stroke", "currentColor"), (2, "width", "24"), (3, "d", "M1 1h9")] {
        page.engine.set_attribute(id, name, Some(value));
    }
    page.flush();
    let (markup, rect, tone) = page.log.borrow_mut().vectors.pop().unwrap();
    assert_eq!(rect, [12.0, 0.0, 24.0, 24.0]);
    assert!((tone.unwrap().a - 0.5).abs() < 0.01 && tone.unwrap().r == 1.0);
    assert!(markup.contains(r##"fill="none" stroke="#ffffff""##) && markup.contains(r##"<path d="M1 1h9">"##), "{markup}");
    page.engine.set_attribute(3, "style", Some("fill: blue; stroke-width: 3"));
    page.flush();
    let (markup, _, tone) = page.log.borrow_mut().vectors.pop().unwrap();
    assert!(tone.is_none() && markup.contains(r##"fill="#0000ff" stroke-width="3""##), "{markup}");
    page.engine.set_attribute(2, "aria-hidden", Some("true"));
    page.engine.remove(3);
    page.flush();
    assert!(page.log.borrow().vectors.is_empty());
}

#[test]
fn a_drawing_uses_a_symbol_of_another_one() {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "svg", "", "display: block; width: 18px; height: 18px; fill: red"),
        (3, 2, "use", "", ""),
        (4, 1, "div", "", "display: none"),
    ]);
    page.engine.set_attribute(3, "xlink:href", Some("#play"));
    page.flush();
    assert!(page.log.borrow_mut().vectors.pop().unwrap().0.contains("<use"));
    for (id, tag, parent) in [(5, "svg", 4), (6, "symbol", 5), (7, "path", 6), (8, "use", 6)] {
        page.engine.create_element(id, tag);
        page.engine.insert(id, parent, 0);
    }
    for (id, name, value) in [(6, "id", "play"), (6, "viewBox", "0 0 9 9"), (7, "d", "M1 1h9"), (8, "href", "#play")] {
        page.engine.set_attribute(id, name, Some(value));
    }
    page.flush();
    let (markup, _, tone) = page.log.borrow_mut().vectors.pop().unwrap();
    assert!(markup.contains("matrix(2 0 0 2 0 0)") && markup.matches(r##"<path d="M1 1h9">"##).count() == 1, "{markup}");
    assert_eq!(tone.unwrap().r, 1.0);
    page.engine.set_attribute(7, "d", Some("M2 2h9"));
    page.flush();
    assert!(page.log.borrow_mut().vectors.pop().unwrap().0.contains("M2 2h9"));
}

#[test]
fn a_control_with_a_width_in_percent_shrinks_in_a_row() {
    let row = "display: flex; width: 80px";
    let mut page = Page::new(&[
        (7, 0, "div", "", ""),
        (1, 7, "div", "", row),
        (2, 1, "div", "", "flex: none; width: 32px"),
        (3, 1, "input", "", "width: 100%"),
        (4, 7, "div", "", row),
        (5, 4, "div", "", "flex: none; width: 32px"),
        (6, 4, "input", "", "width: 80px"),
    ]);
    assert_eq!((page.rect(3)[2], page.rect(6)[2]), (48.0, 80.0));
}

#[test]
fn the_host_loads_the_picture_of_a_background_and_forgets_it() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", "width: 100px; height: 50px; background: url(/a.jpg) center / cover no-repeat")]);
    page.flush();
    let ask = page.engine.backdrops.next().unwrap();
    assert!(ask.contains(r#""url":"/a.jpg""#), "{ask}");
    assert!(page.engine.backdrops.next().is_none() && page.log.borrow().picture.is_none());
    let id = ask.trim_start_matches("{\"id\":").split(',').next().unwrap().parse().unwrap();
    assert!(page.engine.set_backdrop(id, [200.0, 200.0]));
    page.flush();
    assert_eq!(page.log.borrow_mut().picture.take().unwrap(), ([0.0, 0.0, 100.0, 50.0], [0.0, 0.25, 1.0, 0.5]));
    page.engine.set_attribute(2, "style", Some("width: 100px; height: 50px"));
    page.flush();
    assert_eq!(page.engine.backdrops.next().unwrap(), format!("{{\"id\":{id},\"url\":null}}"));
    assert!(!page.engine.set_backdrop(id, [200.0, 200.0]));
}

#[test]
fn the_view_box_gives_the_ratio_of_a_drawing() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "svg", "", "display: block; width: 50px"), (3, 1, "svg", "", "display: block")]);
    page.engine.set_attribute(2, "viewBox", Some("0 0 10 20"));
    page.engine.set_attribute(3, "viewBox", Some("0,0,10,20"));
    assert_eq!(page.rect(2)[2..], [50.0, 100.0]);
    assert_eq!(page.rect(3)[2..], [300.0, 600.0]);
}

#[test]
fn gradients_are_drawn_as_triangles() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", "height: 50px; background-image: linear-gradient(red, blue); background-size: 10px 10px; background-repeat: no-repeat")]);
    page.flush();
    assert_eq!(std::mem::take(&mut page.log.borrow_mut().triangles), 2);
    page.engine.set_attribute(2, "style", Some("height: 50px; background: linear-gradient(red, blue); background-image: none"));
    page.flush();
    assert_eq!(page.log.borrow().triangles, 0);
}

#[test]
fn content_keywords_limit_the_width() {
    let text = |style: &str, around: &str| {
        let mut page = Page::new(&[(1, 0, "div", "", around), (2, 1, "div", "", style)]);
        page.engine.create_text(3, "abc de");
        page.engine.insert(3, 2, 0);
        page
    };
    let natural = |keyword: &str| text(&format!("width: {keyword}"), "").rect(2)[2];
    let (least, most) = (natural("min-content"), natural("max-content"));
    assert!(least > 0.0 && least < most);
    for (style, around, width) in [
        ("width: 1px; min-width: min-content", "", least),
        ("width: 1px; min-width: max-content", "", most),
        ("width: 1px; min-width: fit-content", "", most),
        ("width: 1px; min-width: fit-content", "width: 5px", least),
        ("max-width: fit-content", "", most),
        ("max-width: max-content; padding: 0 3px; box-sizing: border-box", "", most + 6.0),
        ("max-width: max-content; padding: 0 3px; box-sizing: content-box", "", most + 6.0),
        ("max-width: min-content", "display: flex", least),
        ("display: flex; min-width: fit-content", "", 400.0),
        ("display: flex; min-width: fit-content; flex: 0 1 0", "display: flex; width: 400px", most),
        ("position: absolute; min-width: max-content; width: 0", "", most),
        ("display: inline-block; width: 1px; min-width: max-content", "", most),
        ("min-height: min-content; max-height: fit-content; min-width: stretch", "", 400.0),
    ] {
        let mut page = text(style, around);
        assert!((page.rect(2)[2] - width).abs() < 0.05, "{style} in {around}: {} instead of {width}", page.rect(2)[2]);
    }
    // The limit follows the content.
    let mut page = text("width: 1px; min-width: max-content", "");
    page.rect(2);
    page.engine.set_text(3, "a");
    assert!(page.rect(2)[2] < least);
}

#[test]
fn a_keyword_can_limit_the_root() {
    let mut page = Page::new(&[(1, 0, "html", "", "min-width: fit-content; max-width: max-content; min-height: min-content"), (2, 1, "div", "", "width: 30px; height: 5px")]);
    assert_eq!(page.rect(2), [0.0, 0.0, 30.0, 5.0]);
}

const NAMED_GRID: &str = "display: grid; width: 124px; gap: 2px; grid-template-columns: repeat(3, 40px); grid-template-rows: repeat(3, 40px)";

#[test]
fn a_grid_item_finds_its_named_area() {
    let grid = format!("{NAMED_GRID}; grid-template-areas: '. up .' 'left center right' '. down .'");
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", &grid),
        (3, 2, "div", "", "grid-area: up"),
        (4, 2, "div", "", "grid-area: left"),
        (5, 2, "div", "", "grid-row: center; grid-column: center"),
        (6, 2, "div", "", "grid-area: right"),
        (7, 2, "div", "", "grid-row-start: down; grid-row-end: down; grid-column-start: down; grid-column-end: down"),
        // From the left edge of one area to the right edge of another.
        (8, 2, "div", "", "grid-row: up; grid-column: left / right"),
    ]);
    assert_eq!(page.rect(2)[2..], [124.0, 124.0]);
    assert_eq!(page.rect(3), [42.0, 0.0, 40.0, 40.0]);
    assert_eq!(page.rect(4), [0.0, 42.0, 40.0, 40.0]);
    assert_eq!(page.rect(5), [42.0, 42.0, 40.0, 40.0]);
    assert_eq!(page.rect(6), [84.0, 42.0, 40.0, 40.0]);
    assert_eq!(page.rect(7), [42.0, 84.0, 40.0, 40.0]);
    assert_eq!(page.rect(8), [0.0, 0.0, 124.0, 40.0]);
}

#[test]
fn a_grid_item_finds_a_named_line() {
    let grid = format!("{NAMED_GRID}; grid-template-columns: [a] 40px [a] 40px [b] 40px");
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", &grid),
        (3, 2, "div", "", "grid-row: 1; grid-column: a / b"),
        // A number picks the line of that name, and the end stays automatic.
        (4, 2, "div", "", "grid-row: 2; grid-column: 2 a"),
        (5, 2, "div", "", "grid-row: 3; grid-column: 1 a / 2 a"),
    ]);
    assert_eq!(page.rect(3), [0.0, 0.0, 82.0, 40.0]);
    assert_eq!(page.rect(4), [42.0, 42.0, 40.0, 40.0]);
    assert_eq!(page.rect(5), [0.0, 84.0, 40.0, 40.0]);
}

#[test]
fn a_named_area_and_its_start_and_end_lines_name_each_other() {
    let areas = format!("{NAMED_GRID}; grid-template-areas: 'a b c'");
    let lines = format!("{NAMED_GRID}; grid-template-columns: [wide-start] 40px [mid-start] 40px [mid-end] 40px [wide-end]");
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", &areas),
        (3, 2, "div", "", "grid-row: 1; grid-column: a-start / b-end"),
        (4, 2, "div", "", "grid-row: 2; grid-column: a-end / c-end"),
        (5, 1, "div", "", &lines),
        (6, 5, "div", "", "grid-row: 1; grid-column: wide"),
        (7, 5, "div", "", "grid-row: 2; grid-column: mid"),
    ]);
    assert_eq!(page.rect(3), [0.0, 0.0, 82.0, 40.0]);
    assert_eq!(page.rect(4), [42.0, 42.0, 82.0, 40.0]);
    // The second grid is below the first one.
    assert_eq!(page.rect(6), [0.0, 124.0, 124.0, 40.0]);
    assert_eq!(page.rect(7), [42.0, 166.0, 40.0, 40.0]);
}

#[test]
fn a_shorthand_resets_the_parts_that_it_leaves_out() {
    let boxes = |style: &str| {
        let mut page = Page::new(&[
            (1, 0, "div", "", ""),
            (2, 1, "div", "", &format!("display: flex; width: 100px; {style}")),
            (3, 2, "div", "", "flex: none; width: 60px; height: 10px"),
            (4, 2, "div", "", "flex: none; width: 60px; height: 10px"),
        ]);
        let [x, y, ..] = page.rect(4);
        (x, y)
    };
    assert_eq!(boxes("flex-direction: column; flex-flow: wrap; align-content: flex-start"), (0.0, 10.0));
    assert_eq!(boxes("flex-direction: column; flex-flow: nowrap"), (60.0, 0.0));
    assert_eq!(boxes("flex-wrap: wrap; flex-flow: row"), (60.0, 0.0));
    assert_eq!(boxes("flex-wrap: wrap; height: 15px; flex-flow: column"), (0.0, 10.0));
    // A value that is not valid changes nothing.
    assert_eq!(boxes("flex-direction: column; flex-flow: row nonsense"), (0.0, 10.0));

    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", "line-height: 50px; font: 20px Some"),
        (3, 1, "div", "", "line-height: 50px; font: bold"),
        (6, 1, "div", "", "font: 30px/40px Some"),
        (7, 6, "div", "", "font: 10px/12px Some; font: inherit"),
        (8, 6, "div", "", "font: initial"),
    ]);
    for (text, parent) in [(4, 2), (5, 3), (9, 7), (10, 8)] {
        page.engine.create_text(text, "a");
        page.engine.insert(text, parent, 0);
    }
    assert_eq!(page.rect(2)[3], 20.0);
    assert_eq!(page.rect(3)[3], 50.0);
    assert_eq!(page.rect(7)[3], 40.0);
    assert_eq!(page.rect(8)[3], 16.0);
}

#[test]
fn a_grid_that_overflows_keeps_the_rows_of_clipped_items() {
    let mut page = Page::new(&[
        (1, 0, "div", "", "display: flex; flex-direction: column; height: 500px"),
        (2, 1, "div", "", "display: grid"),
        (3, 2, "div", "", "height: 600px"),
        (4, 2, "div", "", "overflow: hidden"),
        (5, 4, "div", "", "height: 18px"),
    ]);
    assert_eq!(page.rect(2)[3], 618.0);
    assert_eq!(page.rect(4)[3], 18.0);
}

#[test]
fn styles_follow_the_size_of_their_container() {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", "width: 200px; padding: 0 9px; container-type: inline-size"),
        (3, 2, "div", "narrow", "width: 50cqw"),
        (4, 2, "div", "", "position: relative; height: 40px"),
        (5, 4, "div", "", "position: absolute; width: min(208px, 100cqw - 8px); height: 10cqh"),
    ]);
    let content = page.rect(3)[2] * 2.0;
    assert!(content == 200.0 || content == 182.0);
    assert_eq!(page.rect(5)[2..].iter().map(|v| v.round()).collect::<Vec<_>>(), [content - 8.0, 80.0]);
    assert_eq!(page.rect(3)[3], 11.0);
    page.engine.set_attribute(2, "style", Some("width: 300px; container-type: inline-size"));
    assert_eq!(page.rect(3)[2..], [150.0, 12.0]);
    page.engine.set_attribute(2, "style", Some("width: 100px; container: other side / inline-size"));
    assert_eq!(page.rect(3)[2..], [50.0, 13.0]);
    page.engine.set_attribute(2, "style", Some("width: 100px"));
    assert_eq!(page.rect(3)[2], 200.0);
}

#[test]
fn the_content_of_a_container_does_not_make_it_wider() {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", "display: flex; width: 300px"),
        (3, 2, "div", "", "container-type: inline-size; padding: 0 5px; box-sizing: border-box"),
        (4, 3, "div", "", "width: 80px; height: 3px"),
        (5, 2, "div", "", "container-type: inline-size; flex: 1"),
        (6, 5, "div", "", "width: 100cqw; height: 3px"),
        (7, 1, "div", "", "container-type: inline-size"),
    ]);
    assert_eq!(page.rect(3)[2], 10.0);
    assert_eq!(page.rect(6)[2], 290.0);
    assert_eq!(page.rect(7)[2], 400.0);
}

#[test]
fn a_change_far_above_reaches_a_rule_below_equal_styles() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", ""), (3, 2, "div", "", ""), (4, 3, "div", "", ""), (5, 4, "div", "wide deep", "")]);
    assert_eq!(page.rect(5)[2], 400.0);
    page.engine.set_attribute(1, "class", Some("top"));
    assert_eq!(page.rect(5)[3], 21.0);
    let env = &page.engine.env;
    let next = vuegodot_css_core::engine::Env { width: 700.0, height: env.height, dark: env.dark, reduced_motion: env.reduced_motion, hover: env.hover };
    page.engine.set_env(next);
    assert_eq!(page.rect(5)[2], 500.0);
}

#[test]
fn a_legend_is_no_item_of_its_fieldset() {
    for (around, height) in [("display: flex; flex-direction: column; gap: 12px", 92.0), ("display: grid; gap: 12px; padding: 3px 4px", 98.0), ("display: block", 80.0)] {
        let mut page = Page::new(&[
            (1, 0, "div", "", ""),
            (2, 1, "fieldset", "", around),
            (3, 2, "legend", "", "display: block; height: 20px"),
            (4, 3, "div", "", "width: 33px"),
            (5, 2, "div", "", "height: 30px"),
            (6, 2, "div", "", "height: 30px"),
        ]);
        let edge = if height == 98.0 { [4.0, 3.0] } else { [0.0; 2] };
        assert_eq!(page.rect(2)[3], height, "{around}");
        assert_eq!(page.rect(3), [edge[0], 0.0, 33.0, 20.0], "{around}");
        assert_eq!(page.rect(5)[1], 20.0 + edge[1], "{around}");
        page.engine.set_attribute(3, "style", Some("display: block; height: 25px"));
        assert_eq!(page.rect(5)[1], 25.0 + edge[1], "{around}");
        page.engine.remove(3);
        assert_eq!(page.rect(5)[1], edge[1], "{around}");
    }
}

#[test]
fn the_margins_of_a_legend_never_pull_its_fieldset_up() {
    // Margins above and below, and where the text begins below a legend with 20 pixels. All as in Chrome.
    let cases = [
        ([0, 0], 20.0), ([-10, 0], 20.0), ([-60, 0], 20.0), ([10, 0], 20.0), ([0, -10], 10.0), ([0, -20], 0.0), ([0, -60], 0.0),
        ([-60, 30], 50.0), ([10, -60], 0.0), ([10, 10], 30.0),
    ];
    for (padding, ([above, below], text)) in [0.0, 10.0].into_iter().flat_map(|p| cases.map(|c| (p, c))) {
        let (around, legend) = (format!("display: block; padding: {padding}px"), format!("display: block; height: 20px; margin: {above}px 0 {below}px"));
        let mut page = Page::new(&[(1, 0, "div", "", "display: block"), (2, 1, "fieldset", "", &around), (3, 2, "legend", "", &legend), (4, 2, "div", "", "display: block; height: 16px")]);
        assert_eq!((page.rect(2)[1], page.rect(2)[3]), (0.0, text + 16.0 + 2.0 * padding), "{around}, {legend}");
        assert_eq!((page.rect(3)[1], page.rect(3)[3], page.rect(4)[1]), (0.0, 20.0, text + padding), "{around}, {legend}");
        // Text of the fieldset itself, in a flex container too.
        page.engine.remove(4);
        page.engine.create_text(5, "x");
        page.engine.insert(5, 2, 0);
        let line = page.rect(2)[3] - text - 2.0 * padding;
        page.engine.set_attribute(2, "style", Some(&format!("display: flex; padding: {padding}px")));
        assert_eq!((page.rect(2)[3], line > 0.0), (text + line + 2.0 * padding, true), "{around}, {legend}");
    }
}

#[test]
fn a_floating_legend_is_an_item() {
    for around in ["display: grid; gap: 6px", "display: flex; flex-direction: column; gap: 6px"] {
        let mut page = Page::new(&[
            (1, 0, "div", "", ""),
            (2, 1, "fieldset", "", around),
            (3, 2, "legend", "", "display: block; float: inline-start; height: 20px"),
            (4, 2, "div", "", "height: 30px"),
            (5, 2, "div", "", "height: 30px"),
        ]);
        assert_eq!((page.rect(2)[3], page.rect(3)[2]), (92.0, 400.0), "{around}");
        page.engine.set_attribute(3, "style", Some("display: block; height: 20px"));
        assert_eq!((page.rect(2)[3], page.rect(3)[2]), (86.0, 0.0), "{around}");
        page.engine.set_attribute(3, "style", Some("display: block; float: left; height: 20px"));
        assert_eq!((page.rect(2)[3], page.rect(3)[2]), (92.0, 400.0), "{around}");
    }
}

#[test]
fn the_margins_of_a_legend_that_floats_or_is_absolute_count() {
    // Such a legend is a plain child. The margin, the height of the fieldset, the places of the legend and of the box after it.
    // All as in Chrome.
    type Case = (&'static str, f32, [f32; 2], [f32; 2]);
    let grid: [Case; 5] = [
        ("0", 48.0, [4.0, 3.0], [4.0, 29.0]),
        ("10px 0 6px", 64.0, [4.0, 13.0], [4.0, 45.0]),
        ("-10px 0 6px", 44.0, [4.0, -7.0], [4.0, 25.0]),
        ("10px 0 -6px", 52.0, [4.0, 13.0], [4.0, 33.0]),
        ("10px 0 0 4px", 58.0, [8.0, 13.0], [4.0, 39.0]),
    ];
    let row: [Case; 5] = [
        ("0", 26.0, [4.0, 3.0], [60.0, 3.0]),
        ("10px 0 6px", 42.0, [4.0, 13.0], [60.0, 3.0]),
        ("-10px 0 6px", 22.0, [4.0, -7.0], [60.0, 3.0]),
        ("10px 0 -6px", 30.0, [4.0, 13.0], [60.0, 3.0]),
        ("10px 0 0 4px", 36.0, [8.0, 13.0], [64.0, 3.0]),
    ];
    let outside: [Case; 5] = [
        ("0", 22.0, [4.0, 3.0], [4.0, 3.0]),
        ("10px 0 6px", 22.0, [4.0, 13.0], [4.0, 3.0]),
        ("-10px 0 6px", 22.0, [4.0, -7.0], [4.0, 3.0]),
        ("10px 0 -6px", 22.0, [4.0, 13.0], [4.0, 3.0]),
        ("10px 0 0 4px", 22.0, [8.0, 13.0], [4.0, 3.0]),
    ];
    // In a grid it starts at the padding.
    let in_grid = outside.map(|(margin, height, [x, y], after)| (margin, height, [x - 4.0, y - 3.0], after));
    let column = "display: flex; flex-direction: column; gap: 6px";
    for (around, how, cases) in [
        ("display: grid; gap: 6px", "float: inline-start", grid),
        (column, "float: inline-start", grid),
        ("display: flex; gap: 6px", "float: inline-start", row),
        ("display: grid; gap: 6px", "position: absolute", in_grid),
        (column, "position: absolute", outside),
        ("display: flex; gap: 6px", "position: absolute", outside),
        ("display: block", "position: absolute", outside),
    ] {
        for (margin, height, legend, after) in cases {
            let styles = (format!("{around}; padding: 3px 4px; position: relative"), format!("display: block; {how}; width: 50px; height: 20px; margin: {margin}"));
            let mut page = Page::new(&[
                (1, 0, "div", "", "display: block"),
                (2, 1, "fieldset", "", &styles.0),
                (3, 2, "legend", "", &styles.1),
                (4, 2, "div", "", "display: block; width: 30px; height: 16px"),
            ]);
            let (own, first, second) = (page.rect(2), page.rect(3), page.rect(4));
            assert_eq!((own[1], own[3], [first[0], first[1]], [second[0], second[1]]), (0.0, height, legend, after), "{styles:?}");
            assert_eq!([first[2], first[3]], [50.0, 20.0], "{styles:?}");
        }
    }
}

#[test]
fn a_text_that_becomes_empty_changes_the_style() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "badge", ""), (3, 1, "div", "after", "")]);
    page.engine.create_text(4, "");
    page.engine.insert(4, 2, 0);
    assert_eq!((page.rect(2)[2], page.rect(3)[2]), (7.0, 9.0));
    page.engine.set_text(4, "3");
    assert_eq!((page.rect(2)[2], page.rect(3)[2]), (40.0, 400.0));
    page.engine.set_text(4, "");
    assert_eq!((page.rect(2)[2], page.rect(3)[2]), (7.0, 9.0));
}

#[test]
fn an_id_reaches_siblings_and_ancestors() {
    let mut page = Page::new(&[(1, 0, "div", "wrap", ""), (2, 1, "div", "", ""), (3, 1, "div", "panel", "")]);
    assert_eq!((page.rect(3)[2], page.rect(1)[3]), (400.0, 0.0));
    page.engine.set_attribute(2, "id", Some("open"));
    assert_eq!((page.rect(3)[2], page.rect(1)[3]), (11.0, 99.0));
    page.engine.set_attribute(2, "id", None);
    assert_eq!((page.rect(3)[2], page.rect(1)[3]), (400.0, 0.0));
}

/// The elements that the next restyle looks at with everything in them.
fn marked(page: &Page) -> Vec<u32> {
    page.engine.nodes.iter().filter(|n| n.flags & flag::SUBTREE != 0 && n.public != 0).map(|n| n.public).collect()
}

#[test]
fn a_change_marks_siblings_only_when_a_rule_asks_for_this_element() {
    let mut page = Page::new(&[(1, 0, "ul", "", ""), (2, 1, "li", "on", ""), (3, 1, "li", "icon", ""), (4, 1, "li", "icon sign", ""), (5, 1, "li", "", ""), (6, 1, "li", "", "")]);
    page.engine.create_text(7, "between");
    page.engine.insert(7, 1, 5);
    page.flush();
    let mut after = |change: &dyn Fn(&mut Page)| {
        change(&mut page);
        let marked = marked(&page);
        page.flush();
        marked
    };
    // Rules want siblings of something that is hovered, focused or checked, but not of this one.
    assert_eq!(after(&|p| p.engine.set_state(2, state::HOVER | state::FOCUS | state::CHECKED, true)), []);
    assert_eq!(after(&|p| p.engine.set_state(3, state::HOVER, true)), []);
    // `~` is about all later ones, and `+` about the next one.
    assert_eq!(after(&|p| p.engine.set_state(3, state::CHECKED, true)), [4, 5, 6]);
    assert_eq!(after(&|p| p.engine.set_state(4, state::HOVER, true)), [5]);
    assert_eq!(after(&|p| p.engine.set_state(4, state::HOVER, false)), [5]);
    // Classes and attributes. Without a state, `.icon` is only about what is in it: `.icon > .sign`.
    assert_eq!(after(&|p| p.engine.set_attribute(5, "class", Some("icon"))), [5]);
    assert_eq!(after(&|p| p.engine.set_attribute(5, "tabindex", Some("0"))), []);
    assert_eq!(after(&|p| p.engine.set_attribute(3, "class", None)), [3, 4, 5, 6]);
    assert_eq!(after(&|p| p.engine.set_state(3, state::CHECKED, false)), []);
    // The class marks what is in the element, and then the state has to mark the others.
    let both = |p: &mut Page| {
        p.engine.set_attribute(3, "class", Some("icon"));
        p.engine.set_state(3, state::CHECKED, true);
    };
    assert_eq!(after(&both), [3, 4, 5, 6]);
}

#[test]
fn rules_reach_siblings_from_the_elements_that_they_ask_for() {
    // The rule of a menu that opens under the mouse, as daisyUI has it.
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "label icon", ""), (3, 2, "div", "", ""), (4, 2, "div", "", ""), (5, 2, "div", "error", "")]);
    page.engine.set_attribute(3, "tabindex", Some("0"));
    let mut width = |change: &dyn Fn(&mut Page)| {
        change(&mut page);
        page.rect(5)[2]
    };
    assert_eq!(width(&|_| ()), 400.0);
    assert_eq!(width(&|p| p.engine.set_state(3, state::FOCUS, true)), 41.0);
    // The states of the element, and of the one above it, inside `:not()`.
    assert_eq!(width(&|p| p.engine.set_state(3, state::CHECKED, true)), 400.0);
    assert_eq!(width(&|p| p.engine.set_state(3, state::CHECKED, false)), 41.0);
    assert_eq!(width(&|p| p.engine.set_state(2, state::HOVER, true)), 400.0);
    assert_eq!(width(&|p| p.engine.set_state(2, state::HOVER, false)), 41.0);
    // Its attribute, and the classes of the one above.
    assert_eq!(width(&|p| p.engine.set_attribute(3, "tabindex", None)), 400.0);
    assert_eq!(width(&|p| p.engine.set_attribute(3, "tabindex", Some("-1"))), 41.0);
    assert_eq!(width(&|p| p.engine.set_attribute(2, "class", Some("label"))), 400.0);
    assert_eq!(width(&|p| p.engine.set_attribute(2, "class", Some("icon label"))), 41.0);
    // Two classes at once: neither the old ones nor the new ones have only one of them.
    assert_eq!(width(&|p| p.engine.set_attribute(2, "class", None)), 400.0);
    assert_eq!(width(&|p| p.engine.set_attribute(2, "class", Some("label icon"))), 41.0);
    // Its place, which is not a change of the element.
    assert_eq!(width(&|p| p.engine.insert(4, 2, 3)), 400.0);
    assert_eq!(width(&|p| p.engine.insert(3, 2, 4)), 41.0);
}

#[test]
fn changes_in_one_batch_reach_siblings_in_any_order() {
    // `.icon:checked ~ .after`
    let new = |class| Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", class, ""), (3, 1, "div", "", ""), (4, 1, "div", "after", "")]);
    type Change = fn(&mut Page, bool);
    let class: Change = |p, on| p.engine.set_attribute(2, "class", on.then_some("icon"));
    let checked: Change = |p, on| p.engine.set_state(2, state::CHECKED, on);
    for changes in [[class, checked], [checked, class]] {
        let mut page = new("");
        for (on, width) in [(true, 42.0), (false, 400.0), (true, 42.0)] {
            changes.iter().for_each(|change| change(&mut page, on));
            assert_eq!(page.rect(4)[2], width);
        }
        // One goes and the other comes, so the rule is never true at the end.
        changes[0](&mut page, false);
        assert_eq!(page.rect(4)[2], 400.0);
        changes[0](&mut page, true);
        changes[1](&mut page, false);
        assert_eq!(page.rect(4)[2], 400.0);
    }
    // On and off again before the page looks at it.
    let mut page = new("icon");
    checked(&mut page, true);
    checked(&mut page, false);
    assert_eq!(page.rect(4)[2], 400.0);
}

#[test]
fn a_state_alone_reaches_the_later_siblings() {
    // `:active ~ .alone`
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "alone", ""), (3, 1, "div", "", ""), (4, 3, "div", "", ""), (5, 1, "div", "tick", ""), (6, 1, "div", "alone", "")]);
    let mut widths = |id, bits, on| {
        page.engine.set_state(id, bits, on);
        [page.rect(2)[2], page.rect(6)[2]]
    };
    assert_eq!(widths(4, state::ACTIVE, true), [400.0, 400.0]);
    assert_eq!(widths(3, state::ACTIVE, true), [400.0, 53.0]);
    assert_eq!(widths(3, state::ACTIVE, false), [400.0, 400.0]);
    // `.tick:nth-last-child(2):hover:has(~ .alone:focus) ~ .alone`
    assert_eq!(widths(5, state::HOVER, true), [400.0, 400.0]);
    assert_eq!(widths(6, state::FOCUS, true), [400.0, 54.0]);
    assert_eq!(widths(5, state::HOVER, false), [400.0, 400.0]);
    assert_eq!(widths(5, state::HOVER, true), [400.0, 54.0]);
    assert_eq!(widths(6, state::FOCUS, false), [400.0, 400.0]);
}

#[test]
fn a_list_in_has_reaches_from_outside() {
    // `.tile:has(:is(.around .leaf))`, and with `:hover` for the height. The changed element is around the one that has it.
    let tree: &[(u32, u32, &str, &str, &str)] = &[
        (1, 0, "div", "", ""), (2, 1, "div", "", ""), (3, 1, "div", "", ""), (4, 3, "div", "", ""), (5, 4, "div", "tile", ""), (6, 5, "div", "leaf", ""), (7, 4, "div", "", ""), (8, 4, "div", "behind", ""),
    ];
    let mut page = Page::new(tree);
    let mut size = |change: &dyn Fn(&mut Page)| {
        change(&mut page);
        let [_, _, width, height] = page.rect(5);
        [width, height]
    };
    let class = |id, class| move |p: &mut Page| p.engine.set_attribute(id, "class", class);
    assert_eq!(size(&|_| ()), [400.0, 0.0]);
    assert_eq!(size(&class(3, Some("around"))), [55.0, 0.0]);
    assert_eq!(size(&|p| p.engine.set_state(3, state::HOVER, true)), [55.0, 57.0]);
    assert_eq!(size(&|p| p.engine.set_state(3, state::HOVER, false)), [55.0, 0.0]);
    assert_eq!(size(&class(3, Some("middle"))), [400.0, 0.0]);
    // `.tile:has(:is(.ahead ~ .middle .leaf))`: it is beside one that is around.
    assert_eq!(size(&class(2, Some("ahead"))), [56.0, 0.0]);
    assert_eq!(size(&class(2, None)), [400.0, 0.0]);
    // It is the one that has it.
    assert_eq!(size(&class(5, Some("tile around"))), [55.0, 0.0]);
    assert_eq!(size(&class(5, Some("tile"))), [400.0, 0.0]);

    // `.tile:has(:not(.hides *)) ~ .behind`: the same, and what comes after that one.
    let mut page = Page::new(tree);
    let mut width = |change: &dyn Fn(&mut Page)| {
        change(&mut page);
        page.rect(8)[2]
    };
    assert_eq!(width(&|_| ()), 58.0);
    for (around, with, without) in [(3, "hides", ""), (5, "tile hides", "tile")] {
        assert_eq!(width(&class(around, Some(with))), 400.0, "{around}");
        assert_eq!(width(&class(around, Some(without))), 58.0, "{around}");
    }

    // `.tile:has(~ :is(.close + .middle)) + .behind`
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "tile", ""), (3, 1, "div", "behind", ""), (4, 1, "div", "middle", "")]);
    let mut width = |change: &dyn Fn(&mut Page)| {
        change(&mut page);
        page.rect(3)[2]
    };
    assert_eq!(width(&|_| ()), 400.0);
    assert_eq!(width(&class(3, Some("behind close"))), 59.0);
    assert_eq!(width(&class(3, Some("behind"))), 400.0);
}

#[test]
fn a_new_size_of_the_root_reaches_rem_below_an_element_that_stays() {
    let mut page = Page::new(&[(1, 0, "div", "", "font-size: 16px"), (2, 1, "div", "", "font-size: 12px"), (3, 2, "div", "", ""), (4, 3, "div", "", "width: 2rem")]);
    assert_eq!(page.rect(4)[2], 32.0);
    page.engine.set_attribute(1, "style", Some("font-size: 20px"));
    assert_eq!(page.rect(4)[2], 40.0);
}

#[test]
fn lists_of_selectors_reach_siblings_too() {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "off", ""),
        (3, 1, "div", "", ""),
        (4, 1, "div", "deep error", ""),
        (5, 1, "div", "icon", ""),
        (6, 5, "div", "sign", ""),
    ]);
    // `.error:is(.press .wrap, .off ~ .deep):active + .icon > .sign`
    assert_eq!(page.rect(6)[2], 400.0);
    page.engine.set_state(4, state::ACTIVE, true);
    assert_eq!(page.rect(6)[2], 44.0);
    page.engine.set_attribute(2, "class", None);
    assert_eq!(page.rect(6)[2], 400.0);
    page.engine.set_attribute(3, "class", Some("off"));
    assert_eq!(page.rect(6)[2], 44.0);
    page.engine.set_attribute(3, "class", None);
    page.engine.set_attribute(4, "class", Some("wrap error"));
    assert_eq!(page.rect(6)[2], 400.0);
    page.engine.set_attribute(1, "class", Some("press"));
    assert_eq!(page.rect(6)[2], 44.0);
    // `.label:is(.on, #open):not([type]) + .tick + .grow`
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "label", ""), (3, 1, "div", "tick", ""), (4, 1, "div", "grow", "")]);
    assert_eq!(page.rect(4)[2], 400.0);
    page.engine.set_attribute(2, "id", Some("open"));
    assert_eq!(page.rect(4)[2], 46.0);
    page.engine.set_attribute(2, "type", Some("x"));
    assert_eq!(page.rect(4)[2], 400.0);
    page.engine.set_attribute(2, "type", None);
    assert_eq!(page.rect(4)[2], 46.0);
    page.engine.set_attribute(2, "id", Some("other"));
    assert_eq!(page.rect(4)[2], 400.0);
}

#[test]
fn has_looks_at_later_siblings() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "label", ""), (3, 1, "div", "", ""), (4, 1, "div", "", "")]);
    assert_eq!(page.rect(2)[2], 400.0);
    page.engine.set_attribute(3, "class", Some("error"));
    assert_eq!(page.rect(2)[2], 13.0);
    page.engine.set_attribute(3, "class", None);
    page.engine.set_attribute(4, "class", Some("gone"));
    assert_eq!(page.rect(2)[2], 17.0);
    page.engine.remove(4);
    assert_eq!(page.rect(2)[2], 400.0);
    page.engine.create_element(5, "div");
    page.engine.set_attribute(5, "class", Some("error"));
    page.engine.insert(5, 1, 3);
    assert_eq!(page.rect(2)[2], 13.0);
}

#[test]
fn has_reaches_what_is_below_when_a_child_comes_or_goes() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "wrap", ""), (7, 2, "div", "", ""), (3, 7, "div", "", ""), (6, 2, "div", "", ""), (4, 6, "div", "icon", "")]);
    assert_eq!(page.rect(4)[2], 400.0);
    page.engine.create_element(5, "div");
    page.engine.set_attribute(5, "class", Some("mark"));
    page.engine.insert(5, 3, 0);
    assert_eq!(page.rect(4)[2], 29.0);
    page.engine.remove(5);
    assert_eq!(page.rect(4)[2], 400.0);
}

#[test]
fn odd_values_give_no_panic_and_finite_boxes() {
    let styles = [
        "aspect-ratio: 0", "aspect-ratio: -1", "aspect-ratio: 1 / 0", "aspect-ratio: 0 / 0", "aspect-ratio: calc(infinity)",
        "width: calc(infinity * 1px)", "padding: calc(infinity * 1px)", "margin: calc(1px / 0)", "padding: round(1px, 0px)",
        "width: mod(3px, 0px)", "height: calc(50% * infinity)", "width: calc(infinity * 1% - infinity * 1%)", "gap: calc(1px / 0)",
        "rotate: calc(infinity * 1deg)", "scale: calc(1 / 0)", "transform: scale(calc(0 * infinity))", "flex-grow: calc(infinity)",
        "color: rgb(10% 20% 30% 40% 50%)", "color: rgb(1 2 3 / 4 5%)", "background: oklch(1 2 3 4% 5% 6%)",
        "width: min(calc(infinity * 1%), 3px)", "animation: grow 1s -1", "animation: grow 1s; animation-iteration-count: calc(-1 * infinity)",
        "animation: grow calc(infinity * 1s) calc(0 * infinity)", "animation: grow 1s calc(-1s * infinity) 0", "font-size: 1e39px",
        "grid-template-columns: 1e39fr 1fr; display: grid",
    ];
    for tag in ["div", "input", "img"] {
        for style in styles {
            let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, tag, "", style), (3, 2, "div", "", "width: 50%"), (4, 1, "div", "", "")]);
            for time in [0.0, 16.0, 5000.0] {
                page.engine.frame(time);
                for id in 1..=4 {
                    page.flush();
                    let rect = page.engine.rect(page.engine.node_of(id)).unwrap_or_default();
                    assert!(rect.iter().all(|v| v.is_finite()), "{tag} {style}: {id} is {rect:?}");
                }
            }
        }
    }
}

#[test]
fn brackets_and_variables_without_an_end_stay_small() {
    let deep = format!("width: {}1px{}", "calc(".repeat(100_000), ")".repeat(100_000));
    let mut doubles = String::from("--v0: 1px 1px;");
    for i in 1..60 {
        doubles += &format!("--v{i}: var(--v{0}) var(--v{0});", i - 1);
    }
    doubles += "margin: var(--v59); height: 5px";
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", &deep), (3, 1, "div", "", &doubles)]);
    assert_eq!(page.rect(3)[3], 5.0);
}

#[test]
fn a_document_that_is_too_deep_for_the_stack_is_cut_off() {
    // What the drawing thread of Android has. A build for tests uses more for each call.
    let (stack, seen) = if cfg!(debug_assertions) { (2 << 20, 20) } else { (1 << 20, 90) };
    let run = move || {
        for style in ["", "display: flex", "display: flex; flex-direction: column", "display: grid", "display: inline-block", "position: absolute"] {
            let depth = 2000;
            let nodes: Vec<(u32, u32, &str, &str, &str)> = (1..=depth).map(|id| (id, id - 1, "div", "", style)).collect();
            let mut page = Page::new(&nodes);
            page.engine.create_text(depth + 1, "text");
            page.engine.insert(depth + 1, seen, 0);
            assert!(page.rect(seen)[3] > 0.0, "{style}");
            page.engine.hit_test([5.0, 5.0]);
            page.engine.set_attribute(2, "class", Some("wrap"));
            page.flush();
            page.engine.remove(1);
            page.flush();
            assert_eq!((page.log.borrow().live_items, page.log.borrow().live_paragraphs), (0, 0), "{style}");
        }
    };
    std::thread::Builder::new().stack_size(stack).spawn(run).unwrap().join().unwrap();
}

#[test]
fn nothing_holds_the_number_of_a_node_that_is_gone() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", "height: 100px; overflow: scroll"), (3, 2, "div", "", "height: 900px; position: sticky; top: 0"), (4, 1, "div", "", "container-type: inline-size")]);
    page.flush();
    let list = page.engine.node_of(2);
    page.engine.fling(list, [0.0, 3000.0], 0.0, false);
    page.engine.frame(16.0);
    page.flush();
    for id in 2..=4 {
        page.engine.remove(id);
    }
    assert!(page.engine.scroll.motions.is_empty() && page.engine.scroll.moved.is_empty() && page.engine.scroll.pinned.is_empty());
    assert!(page.engine.containers.is_empty());
    for id in 5..=8 {
        page.engine.create_element(id, "div");
        page.engine.set_attribute(id, "style", Some("height: 100px; overflow: scroll"));
        page.engine.insert(id, 1, 0);
    }
    page.engine.create_element(9, "div");
    page.engine.set_attribute(9, "style", Some("height: 900px"));
    page.engine.insert(9, 5, 0);
    page.flush();
    page.engine.frame(100.0);
    assert!((5..=8).all(|id| page.engine.scroll_of(page.engine.node_of(id)) == [0.0; 2]));

    page.engine.remove(1);
    assert_eq!(page.engine.root, vuegodot_css_core::dom::NONE);
    page.engine.create_element(20, "div");
    page.flush();
    assert!(page.engine.rect(page.engine.node_of(20)).is_none(), "a new node is not the document");
    assert_eq!(page.log.borrow().live_items, 0);
}

#[test]
fn calc_values_and_shared_styles_do_not_pile_up() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", ""), (3, 1, "div", "", "width: min(50%, 100% - 20px); margin-left: calc(1% + 1px)")]);
    let expected = page.rect(3);
    for step in 0..5000 {
        page.engine.set_attribute(2, "style", Some(&format!("width: calc(50% - {}px); padding: min(1%, {}px)", step as f32 * 0.01, step)));
        page.flush();
    }
    assert!(page.engine.calcs.borrow().len() < 600, "{}", page.engine.calcs.borrow().len());
    assert!((page.rect(2)[2] - 158.01).abs() < 0.001);
    page.engine.set_attribute(1, "class", Some("on"));
    let same = page.rect(3);
    assert_eq!((same[0], same[2]), (expected[0], expected[2]));
}

#[test]
fn a_picture_for_a_node_that_is_gone_is_refused() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "img", "", "")]);
    assert!(page.engine.set_picture(2, Some([10.0, 10.0])));
    page.engine.remove(2);
    assert_eq!(page.log.borrow().let_go, [2]);
    assert!(!page.engine.set_picture(2, Some([10.0, 10.0])));
    assert!(!page.engine.set_hosted(2, hosted::CONTROL, true));
}

#[test]
fn a_new_last_child_changes_the_element_before_a_text() {
    let mut page = Page::new(&[(1, 0, "div", "", "")]);
    page.engine.load(include_bytes!("ua.vgcss"), true).unwrap();
    page.engine.load(include_bytes!("app.vgcss"), false).unwrap();
    // `space-y-4` gives a margin to every child but the last one.
    page.engine.set_attribute(1, "class", Some("space-y-4"));
    for (id, tag) in [(2, "div"), (4, "div")] {
        page.engine.create_element(id, tag);
        page.engine.set_attribute(id, "style", Some("height: 10px"));
    }
    page.engine.create_text(3, "text");
    page.engine.insert(2, 1, 0);
    page.engine.insert(3, 1, 0);
    let before = page.rect(3)[1];
    page.engine.insert(4, 1, 0);
    assert!(page.rect(3)[1] > before);
}

#[test]
fn the_font_size_of_the_root_in_rem_counts_from_the_initial_one() {
    let mut page = Page::new(&[(1, 0, "div", "", "font-size: 2rem"), (2, 1, "div", "", "width: 1rem")]);
    for _ in 0..3 {
        assert_eq!(page.rect(2)[2], 32.0);
        page.engine.mark(page.engine.root, flag::SUBTREE);
    }
}

#[test]
fn negative_paddings_are_refused_or_become_zero() {
    let style = "padding-left: 5px; padding-left: -9px; padding-top: calc(1px - 9px); padding-right: calc(1% - 9px); gap: calc(1% - 9px); height: -5px";
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", style), (3, 2, "div", "", "height: 4px")]);
    assert_eq!(page.rect(3), [5.0, 0.0, 395.0, 4.0]);
    assert_eq!(page.rect(2)[3], 4.0);
}

#[test]
fn a_mask_over_a_colour_is_drawn_in_that_colour() {
    let icon = "url(\"data:image/svg+xml,<svg viewBox='0 0 10 10'><circle r='5'/></svg>\")";
    let moving = "url(\"data:image/svg+xml,<svg viewBox='0 0 10 10'><circle r='5'><animate attributeName='r' values='1;5' dur='1s' repeatCount='indefinite'/></circle></svg>\")";
    let look = format!("width: 20px; height: 20px; background: red; -webkit-mask: {icon} center / contain no-repeat");
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", &look)]);
    page.flush();
    page.engine.paint();
    let (_, rect, tone) = page.log.borrow_mut().vectors.pop().unwrap();
    assert_eq!((rect, tone.unwrap().r, page.log.borrow().masks), ([0.0, 0.0, 20.0, 20.0], 1.0, 0));
    // With something inside, the whole box needs the mask.
    page.engine.create_element(3, "div");
    page.engine.insert(3, 2, 0);
    page.flush();
    page.engine.paint();
    let (_, _, tone) = page.log.borrow_mut().vectors.pop().unwrap();
    assert_eq!((tone.unwrap().g, page.log.borrow().masks), (1.0, 1));
    page.engine.remove(3);
    // A document that moves is drawn again by itself, but not in every frame.
    page.engine.set_attribute(2, "style", Some(&look.replace(icon, moving)));
    page.log.borrow_mut().vectors.clear();
    for frame in 0..10 {
        page.engine.frame(f64::from(frame) * 16.0);
        page.flush();
        page.engine.paint();
    }
    let drawn = page.log.borrow().vectors.len();
    assert!((4..=6).contains(&drawn), "{drawn} drawings");
    // What cannot be read hides the element, as in browsers. `none` shows it.
    page.engine.set_attribute(2, "style", Some(&look.replace(icon, "url(a.png)")));
    page.flush();
    page.log.borrow_mut().boxes = 0;
    page.engine.paint();
    assert_eq!(page.log.borrow().masks, 2);
    page.engine.set_attribute(2, "style", Some("height: 20px; background: red; mask: none"));
    page.flush();
    page.engine.paint();
    assert_eq!((page.log.borrow().masks, page.log.borrow().boxes), (2, 1));
}

/// Places and widths of the texts and lines that the next paint draws.
fn drawn(page: &mut Page) -> (Vec<f32>, Vec<[f32; 4]>) {
    page.engine.repaint();
    {
        let mut log = page.log.borrow_mut();
        log.placed.clear();
        log.rects.clear();
    }
    page.flush();
    page.engine.paint();
    let log = page.log.borrow();
    (log.placed.iter().map(|p| p.1).collect(), log.rects.iter().map(|r| r.0).collect())
}

#[test]
fn text_that_is_too_long_ends_with_an_ellipsis() {
    let look = "width: 60px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; text-decoration: underline";
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", look), (4, 2, "b", "", "")]);
    page.engine.create_text(3, "hello");
    page.engine.insert(3, 2, 4);
    page.engine.create_text(5, "world");
    page.engine.insert(5, 4, 0);
    // Each letter has 8 px: 40 for the first text, one letter of the second one, and the dots.
    let (places, lines) = drawn(&mut page);
    assert_eq!(places, [0.0, 40.0, 48.0]);
    assert_eq!(lines.iter().map(|l| (l[0], l[2])).collect::<Vec<_>>(), [(0.0, 40.0), (40.0, 8.0), (48.0, 8.0)]);
    // The box still knows how long its text is, and a wider one shows all of it.
    assert_eq!(page.engine.metrics(page.engine.node_of(2)).1[10], 80.0);
    page.engine.set_attribute(2, "style", Some(&look.replace("60px", "80px")));
    assert_eq!(drawn(&mut page).0, [0.0, 40.0]);
    // One letter always stays.
    page.engine.set_attribute(2, "style", Some(&look.replace("60px", "4px")));
    assert_eq!(drawn(&mut page).0, [0.0, 8.0]);
    page.engine.set_attribute(2, "style", Some(&look.replace("ellipsis", "clip")));
    assert_eq!(drawn(&mut page).0.len(), 2);
}

#[test]
fn a_clamped_text_ends_with_an_ellipsis() {
    let look = "width: 60px; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2";
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", look)]);
    page.engine.create_text(3, "one two three four");
    page.engine.insert(3, 2, 0);
    let (places, _) = drawn(&mut page);
    assert_eq!(places.len(), 3, "{places:?}");
    assert!(places[2] <= 52.0, "{places:?}");
}

#[test]
fn lines_of_a_text_go_through_what_is_inside() {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", "color: red; text-decoration: underline 2px; text-underline-offset: 3px"),
        (3, 2, "span", "", "color: blue; text-decoration: line-through"),
        (4, 2, "span", "", "display: inline-block"),
    ]);
    for (text, parent) in [(5, 3), (6, 4)] {
        page.engine.create_text(text, "ab");
        page.engine.insert(text, parent, 0);
    }
    let (_, lines) = drawn(&mut page);
    // The red line under the blue text, the blue one through it, and none in the inline block.
    assert_eq!(lines.len(), 2, "{lines:?}");
    assert_eq!((lines[0][3], lines[1][3]), (2.0, 1.0));
    let colors: Vec<f32> = page.log.borrow().rects.iter().map(|r| r.1.r).collect();
    assert_eq!(colors, [1.0, 0.0]);
    // Only the look of the line changes: the text is drawn again.
    page.log.borrow_mut().rects.clear();
    page.engine.set_attribute(2, "style", Some("color: red; text-decoration: none"));
    page.flush();
    page.engine.paint();
    assert_eq!(page.log.borrow().rects.len(), 1);
}

#[test]
fn a_minimum_wins_over_a_maximum_of_0_and_keeps_the_ratio() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "img", "", "display: block; max-width: 0; min-width: 40px")]);
    page.engine.set_natural_size(2, 200.0, 100.0);
    assert_eq!(page.rect(2)[2..], [40.0, 20.0]);
    page.engine.set_natural_size(2, f32::NAN, -5.0);
    assert!(page.rect(2).iter().all(|v| v.is_finite()));
}

/// The text that a `::before` of each node shows.
fn numbers(page: &mut Page, ids: &[u32]) -> Vec<String> {
    page.flush();
    let of = |id: &u32| page.engine.nodes[page.engine.node_of(*id) as usize].pseudos[0];
    ids.iter().map(of).map(|p| if p == vuegodot_css_core::dom::NONE { "-".into() } else { page.engine.nodes[p as usize].text.as_deref().unwrap_or("").to_string() }).collect()
}

#[test]
fn counters_follow_the_document() {
    let list = "counter-reset: step";
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "ul", "", list), (3, 2, "li", "tick", ""), (4, 2, "li", "tick", ""), (5, 4, "ul", "", list), (6, 5, "li", "tick", ""), (7, 2, "li", "tick", "")]);
    page.engine.load(include_bytes!("counters.vgcss"), false).unwrap();
    assert_eq!(numbers(&mut page, &[3, 4, 6, 7]), ["1/i", "2/ii", "1/ii.i", "3/iii"]);
    page.engine.create_element(8, "li");
    page.engine.set_attribute(8, "class", Some("tick"));
    page.engine.insert(8, 2, 3);
    assert_eq!(numbers(&mut page, &[8, 3, 7]), ["1/i", "2/ii", "4/iv"]);
    // An element without a box does not count.
    page.engine.set_attribute(8, "style", Some("display: none"));
    assert_eq!(numbers(&mut page, &[3, 7]), ["1/i", "3/iii"]);
    page.engine.remove(3);
    page.engine.set_attribute(2, "style", Some("counter-reset: step 26"));
    assert_eq!(numbers(&mut page, &[4, 7]), ["27/xxvii", "28/xxviii"]);
}

#[test]
fn padding_leaves_less_room_for_the_lines_of_a_flex_item() {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", "display: flex; flex-direction: column; width: 100px"),
        (3, 2, "div", "", "box-sizing: border-box; padding: 0 20px; font-size: 20px; line-height: 30px"),
        (4, 1, "div", "", "width: 100px"),
        (5, 4, "ul", "", "display: inline-grid; width: 100%; grid-auto-columns: 1fr; grid-auto-flow: column; margin: 0; padding: 0"),
        (6, 5, "li", "", "display: block; height: 10px"),
        (7, 5, "li", "", "display: block; height: 10px"),
    ]);
    // 80 px of text: they fit in 100 px, but not in the 60 px between the paddings.
    page.engine.create_text(8, "abc defg");
    page.engine.insert(8, 3, 0);
    assert_eq!(page.rect(3)[2..], [100.0, 60.0]);
    assert_eq!((page.rect(5)[2], page.rect(6)[2], page.rect(7)[0]), (100.0, 50.0, 50.0));
}

#[test]
fn boxes_in_boxes_in_lines_do_not_take_forever() {
    // A debug build uses so much stack that deeper boxes would be cut off, and then nothing is measured.
    let deepest = if cfg!(debug_assertions) { 24 } else { 60 };
    let mut nodes = vec![(1, 0, "div", "", "width: 300px")];
    for id in 2..=deepest {
        nodes.push((id, id - 1, "div", "", if id % 2 == 0 { "display: inline-block; padding: 0 1px" } else { "display: inline-flex; margin: 0 1%" }));
    }
    let start = std::time::Instant::now();
    let mut page = Page::new(&nodes);
    page.engine.create_text(200, &"word ".repeat(40));
    page.engine.insert(200, deepest, 0);
    page.flush();
    assert!(page.rect(deepest)[3] > 16.0, "the text wraps");
    page.engine.set_attribute(1, "style", Some("width: 200px"));
    page.flush();
    assert!(start.elapsed().as_secs_f32() < 5.0, "{:?}", start.elapsed());
}

#[test]
fn round_corners_cut_what_is_inside() {
    let card = "width: 100px; height: 60px; border-radius: 12px; overflow: hidden";
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", card),
        (3, 2, "div", "", "height: 60px; background: red"),
    ]);
    let cuts = |page: &mut Page, style: &str| {
        page.engine.set_attribute(3, "style", Some(style));
        page.log.borrow_mut().cuts = 0;
        page.flush();
        page.engine.paint();
        page.log.borrow().cuts
    };
    // A box that fills the card, or that is away from the corners, needs no mask.
    assert_eq!(cuts(&mut page, "height: 60px; background: red"), 0);
    assert_eq!(cuts(&mut page, "height: 20px; margin: 0 14px; background: red"), 0);
    assert_eq!(cuts(&mut page, "height: 20px; background: red; margin-left: 2px"), 1);
    // What scrolls passes the corners.
    page.engine.set_attribute(2, "style", Some(&format!("{card} auto")));
    assert_eq!(cuts(&mut page, "height: 200px; background: red"), 1);
}

#[test]
fn a_negative_level_is_between_the_background_and_the_text() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "p", "", "position: relative; z-index: 0; background: red"), (3, 2, "i", "", "position: absolute; inset: 0; background: blue; z-index: -1")]);
    page.engine.create_text(4, "words");
    page.engine.insert(4, 2, 0);
    page.flush();
    page.engine.paint();
    let fronts = |page: &Page| {
        let log = page.log.borrow();
        log.states.values().filter(|s| s.parent != 0 && s.index == 1 && s.clip == 0).count()
    };
    assert_eq!(fronts(&page), 1);
    let items = page.log.borrow().live_items;
    page.engine.set_attribute(3, "style", Some("position: absolute; inset: 0; background: blue"));
    page.flush();
    page.engine.paint();
    assert_eq!(page.log.borrow().live_items, items - 1);
}

#[test]
fn dashed_borders_are_drawn_in_parts() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", "width: 100px; height: 40px; border: 2px solid red")]);
    let boxes = |page: &mut Page, style: &str| {
        page.engine.set_attribute(2, "style", Some(style));
        page.log.borrow_mut().boxes = 0;
        page.flush();
        page.engine.paint();
        page.log.borrow().boxes
    };
    assert_eq!(boxes(&mut page, "width: 100px; height: 41px; border: 2px solid red"), 1);
    assert!(boxes(&mut page, "width: 100px; height: 40px; border: 2px dashed red") > 20);
    assert!(boxes(&mut page, "width: 100px; height: 40px; border: 4px dotted red; border-radius: 9px") > 20);
    assert_eq!(page.engine.computed(2, "border-top-style", 0), "dotted");
    // The background comes first and does not cover the dashes.
    assert!(boxes(&mut page, "width: 100px; height: 40px; border: 2px dashed red; background: blue") > 20);
    assert!(page.log.borrow().last_box[0] < 10.0);
}

#[test]
fn a_failed_picture_shows_its_text() {
    let mut page = Page::new(&[
        (1, 0, "div", "", "width: 200px; font-size: 20px; line-height: 24px"),
        (2, 1, "img", "", ""),
        (3, 1, "div", "", "display: flex"),
        (4, 3, "img", "", ""),
        (5, 1, "img", "", "display: block; max-width: 100%; height: auto"),
        (6, 1, "img", "", "display: inline-block; width: 100px; height: 50px"),
    ]);
    let sizes = |page: &mut Page| [2, 4, 5, 6].map(|id| (page.rect(id)[2], page.rect(id)[3]));
    let before = sizes(&mut page);
    assert_eq!(before[..2], [(0.0, 0.0); 2]);
    for id in [2, 4, 5, 6] {
        page.engine.set_natural_size(id, 30.0, 10.0);
        page.engine.set_natural_size(id, 0.0, 0.0);
        page.engine.set_fallback_text(id, Some("gone"));
    }
    page.flush();
    assert_eq!(sizes(&mut page), [(40.0, 24.0), (40.0, 24.0), (200.0, 24.0), (100.0, 50.0)]);
    page.engine.repaint();
    page.log.borrow_mut().placed.clear();
    page.engine.paint();
    assert_eq!(page.log.borrow().placed.len(), 4);
    // A long text wraps in itself, and the pointer finds the picture.
    page.engine.set_fallback_text(2, Some("gone words that need lines"));
    page.flush();
    assert_eq!(page.rect(2)[3], 48.0);
    let [x, y, ..] = page.rect(2);
    let hit = page.engine.hit_test([x + 5.0, y + 5.0]);
    assert_eq!(page.engine.public(hit), 2);
    // Texts are for pictures only, and no text brings the picture back.
    page.engine.set_fallback_text(1, Some("no"));
    page.engine.set_text(2, "no");
    for id in [2, 4, 5, 6] {
        page.engine.set_fallback_text(id, None);
    }
    page.engine.set_natural_size(2, 30.0, 10.0);
    page.flush();
    assert_eq!((sizes(&mut page)[0], sizes(&mut page)[3]), ((30.0, 10.0), before[3]));
}

#[test]
fn a_grid_in_a_line_keeps_its_text() {
    let item = "display: grid; grid-template-rows: 40px 1fr; place-items: center";
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "ul", "", "display: inline-grid; width: 100%; overflow: auto hidden; grid-auto-columns: 1fr; grid-auto-flow: column; margin: 0; padding: 0"),
        (3, 2, "li", "", item),
        (4, 2, "li", "", item),
        (7, 3, "i", "", "grid-row-start: 1; grid-column-start: 1; width: 100%; height: 8px; margin-left: -100%"),
        (8, 4, "i", "", "grid-row-start: 1; grid-column-start: 1; width: 100%; height: 8px; margin-left: -100%"),
        (9, 3, "i", "", "grid-row-start: 1; grid-column-start: 1; width: 32px; height: 32px"),
        (10, 4, "i", "", "grid-row-start: 1; grid-column-start: 1; width: 32px; height: 32px"),
    ]);
    for (id, parent) in [(11, 7), (12, 8), (13, 9), (14, 10)] {
        page.engine.create_text(id, "");
        page.engine.insert(id, parent, 0);
    }
    for (id, parent) in [(5, 3), (6, 4)] {
        page.engine.create_text(id, "A");
        page.engine.insert(id, parent, if parent < 5 { 9 + parent - 3 } else { 0 });
    }
    // White space at the end of a line is no text.
    page.engine.create_text(15, "\n");
    page.engine.insert(15, 1, 0);
    page.flush();
    assert_eq!(page.log.borrow().placed.len(), 2);
    // Another width measures it again.
    page.engine.set_attribute(1, "style", Some("width: 200px"));
    page.flush();
    page.engine.repaint();
    page.flush();
}

#[test]
fn a_text_of_a_picture_or_grid_box_is_an_item() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "img", "", "display: grid; place-items: center; width: 100px; height: 50px; font-size: 20px; line-height: 20px")]);
    page.engine.set_fallback_text(2, Some("ab"));
    page.flush();
    assert_eq!(page.log.borrow().placed.len(), 1);
    let hit = page.engine.hit_test([50.0, 25.0]);
    assert_eq!(page.engine.public(page.engine.element_of(hit)), 2);
    // The box of the text is in the middle.
    let places: Vec<_> = page.log.borrow().states.values().map(|s| [s.matrix[4], s.matrix[5]]).collect();
    assert!(places.contains(&[40.0, 15.0]), "{places:?}");
    page.engine.set_attribute(2, "style", Some("display: grid; place-items: center; width: 100px; height: 50px; font-size: 10px; line-height: 10px"));
    page.flush();
    let places: Vec<_> = page.log.borrow().states.values().map(|s| [s.matrix[4], s.matrix[5]]).collect();
    assert!(places.contains(&[45.0, 20.0]), "{places:?}");
    page.engine.set_fallback_text(2, None);
    page.flush();
}

#[test]
fn a_failed_picture_keeps_the_ratio_of_its_attributes() {
    let auto = "display: block; max-width: 100%; height: auto";
    let mut page = Page::new(&[
        (1, 0, "div", "", "width: 300px; font-size: 20px; line-height: 24px"),
        (2, 1, "img", "", auto),
        (3, 1, "img", "", auto),
        (4, 1, "img", "", "display: block; height: auto; width: auto"),
        (5, 1, "img", "", auto),
    ]);
    for (id, width, height) in [(2, "100", "50"), (3, "400", "50"), (4, "100", "50"), (5, "100", "10")] {
        page.engine.set_attribute(id, "width", Some(width));
        page.engine.set_attribute(id, "height", Some(height));
        page.engine.set_fallback_text(id, Some(if id == 5 { "gone gone gone" } else { "gone" }));
    }
    page.flush();
    // The sizes of Chrome. The last text needs more than the ratio gives.
    let sizes = [2, 3, 4, 5].map(|id| (page.rect(id)[2], page.rect(id)[3]));
    assert_eq!(sizes, [(100.0, 50.0), (300.0, 37.5), (300.0, 150.0), (100.0, 48.0)]);
    page.engine.set_attribute(2, "height", Some("80"));
    page.flush();
    assert_eq!(page.rect(2)[3], 80.0);
    // An inline box is as large as its text, but for a smallest size.
    for (style, size) in [
        ("", (40.0, 24.0)),
        ("width: 100px; height: 50px", (40.0, 24.0)),
        ("min-width: 100px; min-height: 50px", (100.0, 50.0)),
        ("display: inline-block; height: auto", (100.0, 80.0)),
    ] {
        page.engine.set_attribute(2, "style", Some(style));
        page.flush();
        assert_eq!((page.rect(2)[2], page.rect(2)[3]), size, "{style}");
    }
}

#[test]
fn an_inline_element_shows_its_background_and_its_border_in_every_line() {
    let mut page = Page::new(&[
        (1, 0, "div", "", "font-size: 20px; line-height: 30px"),
        (2, 1, "p", "", "display: block; width: 100px"),
        (3, 2, "span", "", "background: red; padding: 2px 5px; border: 1px solid blue; margin: 0 3px"),
        (4, 3, "b", "", ""),
    ]);
    page.engine.create_text(5, "aa");
    page.engine.insert(5, 2, 3);
    page.engine.create_text(6, "bb ");
    page.engine.insert(6, 4, 0);
    page.engine.create_text(7, "ccccccc");
    page.engine.insert(7, 3, 0);
    page.flush();
    let span = page.engine.node_of(3);
    // 20 px of text, then the margin. The letters are 20 px high: 2 px of padding and 1 px of border around them.
    let lines = page.engine.line_rects(span);
    assert_eq!(lines.len(), 2);
    assert_eq!((lines[0][0], lines[0][1], lines[0][3]), (23.0, 2.0, 26.0));
    assert_eq!(lines[1], [0.0, 32.0, 76.0, 26.0]);
    assert_eq!(page.log.borrow().boxes, 2);
    // The padding belongs to the element, and the margin does not.
    assert_eq!(page.engine.hit_test([25.0, 15.0]), span);
    assert_ne!(page.engine.hit_test([21.0, 15.0]), span);
    // Another colour needs paint only, and no colour removes the box.
    let measured = page.engine.stats.measured;
    page.engine.set_attribute(3, "style", Some("background: lime; padding: 2px 5px; border: 1px solid blue; margin: 0 3px"));
    page.flush();
    assert_eq!((page.log.borrow().boxes, page.engine.stats.measured), (4, measured));
    page.engine.set_attribute(3, "style", Some("visibility: hidden; background: lime; padding: 2px 5px; border: 1px solid blue; margin: 0 3px"));
    page.flush();
    assert_eq!(page.log.borrow().boxes, 4);
}

#[test]
fn a_relative_position_moves_inline_content() {
    let at = |style: &str| {
        let mut page = Page::new(&[(1, 0, "div", "", "font-size: 20px; line-height: 30px"), (2, 1, "sup", "", style), (3, 1, "i", "", "")]);
        page.engine.create_text(4, "aa");
        page.engine.insert(4, 2, 0);
        page.engine.create_text(5, "aa");
        page.engine.insert(5, 3, 0);
        (page.rect(2), page.rect(4), page.rect(3), page.rect(1)[3])
    };
    let (sup, text, next, height) = at("position: relative; top: -10px; left: 3px");
    assert_eq!((sup, text), ([3.0, -5.0, 20.0, 20.0], [3.0, -5.0, 20.0, 20.0]));
    // What comes after it stays, and so does the line.
    assert_eq!((next, height), ([20.0, 5.0, 20.0, 20.0], 30.0));
    assert_eq!(at("position: relative; display: inline-block; bottom: 10px").0[1], -10.0);
}

#[test]
fn list_items_show_markers() {
    let item = "display: list-item";
    let mut page = Page::new(&[
        (1, 0, "div", "", "font-size: 20px; line-height: 30px"),
        (2, 1, "ul", "", "display: block; padding: 0 0 0 40px; margin: 0; list-style: disc"),
        (3, 2, "li", "", item),
        (4, 2, "li", "", item),
    ]);
    for (text, parent) in [(5, 3), (6, 4)] {
        page.engine.create_text(text, "aa");
        page.engine.insert(text, parent, 0);
    }
    page.flush();
    // 15 px of ascent: a bullet of 5 px.
    assert_eq!((page.log.borrow().boxes, page.log.borrow().last_box), (2, [5.0, 5.0]));
    assert_eq!(page.rect(5)[0], 40.0);
    // Inside, the text comes after the bullet: 5 px, one more, and one letter.
    page.engine.set_attribute(2, "style", Some("display: block; padding: 0; margin: 0; list-style: inside"));
    assert_eq!(page.rect(5)[0], 26.0);
    page.engine.set_attribute(2, "style", Some("display: block; padding: 0; margin: 0; list-style: none"));
    page.flush();
    let before = page.log.borrow().boxes;
    page.engine.repaint();
    assert_eq!(page.rect(5)[0], 0.0);
    assert_eq!(page.log.borrow().boxes, before);
    assert_eq!(page.log.borrow().live_paragraphs, 2);
}

#[test]
fn numbers_of_a_list_follow_the_items() {
    let item = "display: list-item";
    let mut page = Page::new(&[
        (1, 0, "div", "", "font-size: 20px; line-height: 30px"),
        (2, 1, "ol", "", "display: block; padding: 0; margin: 0; list-style: decimal inside"),
        (3, 2, "li", "", item),
        (4, 2, "li", "", item),
        (5, 4, "ol", "", "display: block; padding: 0; margin: 0; list-style: lower-roman inside"),
        (6, 5, "li", "", item),
        (7, 2, "li", "", item),
    ]);
    let marker = |page: &mut Page, id: u32| {
        page.flush();
        let node = page.engine.node_of(id);
        page.engine.markers[&node].to_string()
    };
    let all = |page: &mut Page| [3, 4, 6, 7].map(|id| marker(page, id));
    assert_eq!(all(&mut page), ["1. ", "2. ", "i. ", "3. "]);
    page.engine.set_attribute(2, "start", Some("4"));
    page.engine.set_attribute(4, "value", Some("9"));
    assert_eq!(all(&mut page), ["4. ", "9. ", "i. ", "10. "]);
    page.engine.set_attribute(4, "value", None);
    page.engine.set_attribute(2, "start", None);
    page.engine.set_attribute(2, "reversed", Some(""));
    assert_eq!(all(&mut page), ["3. ", "2. ", "i. ", "1. "]);
    page.engine.remove(3);
    assert_eq!([4, 7].map(|id| marker(&mut page, id)), ["2. ", "1. "]);
}

#[test]
fn a_summary_has_a_triangle_that_turns() {
    let mut page = Page::new(&[
        (1, 0, "div", "", "font-size: 20px; line-height: 30px"),
        (2, 1, "details", "", "display: block"),
        (3, 2, "summary", "", ""),
        (5, 2, "p", "", "display: block; margin: 0; height: 10px"),
    ]);
    page.engine.load(include_bytes!("ua.vgcss"), true).unwrap();
    page.engine.create_text(4, "Title");
    page.engine.insert(4, 3, 0);
    let triangle = |page: &mut Page| {
        page.log.borrow_mut().vectors.clear();
        page.engine.repaint();
        page.flush();
        page.log.borrow().vectors.clone()
    };
    let closed = triangle(&mut page);
    assert_eq!(closed.len(), 1);
    // 0.66 em, and the text starts 0.4 em after it.
    assert!((closed[0].1[2] - 13.2).abs() < 0.01 && (page.rect(4)[0] - 21.2).abs() < 0.01, "{:?} {:?}", closed[0].1, page.rect(4));
    let height = page.rect(2)[3];
    page.engine.set_attribute(2, "open", Some(""));
    let open = triangle(&mut page);
    assert_ne!(open[0].0, closed[0].0);
    assert_eq!((page.rect(2)[3], page.rect(4)[0]), (height + 10.0, page.rect(4)[0]));
    page.engine.set_attribute(2, "open", None);
    assert_eq!(triangle(&mut page)[0].0, closed[0].0);
    assert_eq!(page.rect(2)[3], height);
}

#[test]
fn a_closed_details_hides_its_own_text() {
    let page = |display: &str, inside: &[&str], open: bool| {
        let mut page = Page::new(&[(1, 0, "div", "", "font-size: 20px; line-height: 30px"), (2, 1, "details", "", display)]);
        page.engine.load(include_bytes!("ua.vgcss"), true).unwrap();
        for (index, what) in inside.iter().enumerate() {
            let id = 10 + index as u32;
            match *what {
                "summary" | "p" => {
                    page.engine.create_element(id, what);
                    page.engine.create_text(id + 10, "words");
                    page.engine.insert(id + 10, id, 0);
                    page.engine.set_attribute(id, "style", Some("margin: 0"));
                }
                text => page.engine.create_text(id, text),
            }
            page.engine.insert(id, 2, index as u32);
        }
        page.engine.set_attribute(2, "open", open.then_some(""));
        page
    };
    let shown = |page: &mut Page| {
        page.flush();
        let texts: Vec<f32> = page.log.borrow_mut().placed.drain(..).map(|part| part.1).collect();
        (page.rect(1)[3], texts)
    };
    // How high Chrome makes the closed one.
    for (display, inside, height) in [
        ("", &["summary", "text"][..], 30.0),
        ("", &["summary", "text", "p", "text"], 30.0),
        ("", &["text", "summary", "text"], 30.0),
        ("", &["summary", "summary", "text"], 30.0),
        ("display: flex", &["summary", "text"], 30.0),
        ("display: grid", &["summary", "text"], 30.0),
        ("display: inline", &["summary", "text"], 30.0),
        ("display: contents", &["summary", "text"], 30.0),
        ("display: contents", &["text", "p"], 0.0),
    ] {
        let case = format!("{display} {inside:?}");
        let [mut one, mut closed, mut open] = [false, false, true].map(|open| page(display, inside, open));
        let [hidden, all] = [shown(&mut closed), shown(&mut open)];
        assert_eq!((hidden.0, hidden.1.len()), (height, (height / 30.0) as usize), "{case}");
        assert!(all.1.len() > hidden.1.len(), "{case}");
        // The same when it opens and closes, and when its text comes later.
        for (open, expected) in [(false, &hidden), (true, &all), (false, &hidden)] {
            one.engine.set_attribute(2, "open", open.then_some(""));
            one.engine.repaint();
            one.log.borrow_mut().placed.clear();
            assert_eq!(&shown(&mut one), expected, "{case}, open: {open}");
        }
        one.engine.create_text(40, "more");
        one.engine.insert(40, 2, 0);
        assert_eq!(shown(&mut one).0, height, "{case}");
    }
}

#[test]
fn rules_for_a_marker_change_only_the_marker() {
    let mut page = Page::new(&[
        (1, 0, "ol", "", "display: block; padding: 0; margin: 0; list-style: decimal inside; font-size: 20px; line-height: 30px"),
        (2, 1, "li", "marker:text-red-600", "display: list-item"),
    ]);
    page.engine.load(include_bytes!("app.vgcss"), false).unwrap();
    page.engine.create_text(3, "a");
    page.engine.insert(3, 2, 0);
    let inks = |page: &mut Page| {
        page.log.borrow_mut().inks.clear();
        page.engine.repaint();
        page.flush();
        page.log.borrow().inks.clone()
    };
    let red = inks(&mut page);
    assert_eq!(red.len(), 2);
    assert_ne!(red[0], red[1]);
    let x = page.rect(3)[0];
    // Another size needs a new layout.
    page.engine.set_attribute(2, "class", Some("marker:text-xs"));
    let small = inks(&mut page);
    assert_eq!(small[0], small[1]);
    assert_eq!(page.log.borrow().runs.iter().map(|r| r.0).collect::<Vec<_>>(), [15.0, 20.0]);
    assert!(page.rect(3)[0] < x);
    page.engine.set_attribute(2, "class", Some(""));
    assert_eq!(inks(&mut page), small);
    assert_eq!(page.rect(3)[0], x);
    assert_eq!(page.log.borrow().live_paragraphs, 1);
}

#[test]
fn an_inline_element_keeps_its_content_together() {
    const INSIDE: u32 = hold::INSIDE;
    const BEFORE: u32 = hold::BEFORE;
    let mut page = Page::new(&[
        (1, 0, "p", "", "display: block; font-size: 20px; line-height: 30px"),
        (3, 1, "span", "", "white-space: nowrap"),
        (5, 3, "button", "", "display: inline-block; width: 10px; height: 10px"),
        (6, 1, "b", "", ""),
    ]);
    for (id, text, parent, before) in [(2, "so what do you ", 1, 3), (4, "see", 3, 5), (7, " now", 6, 0)] {
        page.engine.create_text(id, text);
        page.engine.insert(id, parent, before);
    }
    let holds = |page: &mut Page| {
        page.flush();
        page.log.borrow().runs.iter().map(|r| r.1 & (INSIDE | BEFORE)).collect::<Vec<_>>()
    };
    // The line can end before the element and after it, but not before its button.
    assert_eq!(holds(&mut page), [0, INSIDE, INSIDE | BEFORE, 0]);
    page.engine.set_attribute(3, "style", Some(""));
    assert_eq!(holds(&mut page), [0; 4]);
    // The other way round: the block does not wrap, but the element does.
    page.engine.set_attribute(1, "style", Some("display: block; font-size: 20px; white-space: nowrap"));
    page.engine.set_attribute(3, "style", Some("white-space: normal"));
    assert_eq!(holds(&mut page), [INSIDE, BEFORE, 0, INSIDE]);
}

#[test]
fn a_marker_inside_stands_before_blocks() {
    let mut page = Page::new(&[
        (1, 0, "div", "", "font-size: 20px; line-height: 30px"),
        (2, 1, "li", "", "display: list-item; list-style: inside"),
        (3, 2, "p", "", "display: block; margin: 0; height: 10px"),
    ]);
    assert_eq!(page.rect(3)[1], 30.0);
    page.engine.set_attribute(2, "style", Some("display: list-item; list-style: none"));
    assert_eq!(page.rect(3)[1], 0.0);
}

#[test]
fn text_transform_changes_what_a_control_shows_and_not_its_value() {
    let shown = |case: Case, text: &str, keeps: bool| case.apply(text.to_string(), keeps);
    // One letter stays one letter in a control, because the caret counts them.
    assert_eq!((&*shown(Case::Upper, "straße", false), &*shown(Case::Upper, "straße", true)), ("STRASSE", "STRAßE"));
    assert_eq!(shown(Case::Lower, "AbC", true), "abc");
    assert_eq!(shown(Case::Capitalize, "it's two words", true), "It's Two Words");
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "input", "", "text-transform: uppercase; width: 100px; font-size: 20px")]);
    page.engine.set_attribute(2, "placeholder", Some("a hint"));
    page.flush();
    assert_eq!(page.log.borrow().shaped, "A HINT");
    let node = page.engine.node_of(2);
    page.engine.set_text_state(node, Some("typed"), None);
    page.flush();
    assert_eq!(page.log.borrow().shaped, "TYPED");
    assert_eq!(page.engine.control_value(node), "typed");
}

#[test]
fn underlines_are_whole_pixels_of_the_screen() {
    let line = |ratio: f32, style: &str| {
        let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "p", "", style)]);
        page.engine.set_screen(ratio, [0.0; 4]);
        page.engine.create_text(3, "aa");
        page.engine.insert(3, 2, 0);
        page.flush();
        let node = page.engine.node_of(3);
        let line = page.engine.nodes[node as usize].style.text.lines.as_ref().unwrap()[0];
        [line.thickness * ratio, line.offset * ratio]
    };
    // Measured in Chrome: thickness, and from the baseline to the line.
    assert_eq!(line(1.0, "font-size: 16px; text-decoration: underline"), [1.0, 1.0]);
    assert_eq!(line(1.0, "font-size: 20px; text-decoration: underline"), [2.0, 1.0]);
    assert_eq!(line(2.0, "font-size: 16px; text-decoration: underline"), [3.0, 2.0]);
    assert_eq!(line(2.0, "font-size: 24px; text-decoration: underline"), [4.0, 3.0]);
    assert_eq!(line(3.0, "font-size: 16px; text-decoration: underline; text-decoration-thickness: 1.5px"), [5.0, 3.0]);
    assert_eq!(line(1.0, "font-size: 18px; text-decoration: underline; text-underline-offset: .15em"), [1.0, 3.0]);
}

#[test]
fn a_width_from_the_content_is_the_same_for_every_kind_of_box() {
    let words = "These words are longer than the box that holds them.";
    let width = |display: &str, width: &str, room: &str| {
        let style = format!("display: {display}; width: {width}");
        let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", room), (3, 2, "div", "", &style), (4, 3, "div", "", "")]);
        page.engine.create_text(5, words);
        page.engine.insert(5, 4, 0);
        page.rect(3)[2]
    };
    for display in ["block", "flex", "grid", "inline-block", "inline-flex", "inline-grid"] {
        let of = |value: &str, room: &str| width(display, value, room);
        assert_eq!(of("fit-content", "width: 200px"), 200.0, "{display} in a narrow box");
        assert_eq!(of("fit-content", "width: 1000px"), 416.0, "{display} in a wide box");
        assert_eq!(of("fit-content", "width: 20px"), 56.0, "{display} in a box that is narrower than a word");
        assert_eq!([of("min-content", "width: 200px"), of("min-content", "width: 1000px")], [56.0; 2], "{display}, the smallest width");
        assert_eq!(of("max-content", "width: 200px"), 416.0, "{display}, the largest width");
    }
}

#[test]
fn a_video_shows_its_whole_picture() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "video", "", "display: block"), (3, 1, "video", "", "display: block; width: 100px; height: 100px")]);
    page.engine.load(include_bytes!("ua.vgcss"), true).unwrap();
    assert_eq!(page.rect(2)[2..], [300.0, 150.0], "without a picture");
    page.engine.set_picture(2, Some([400.0, 100.0]));
    assert_eq!(page.rect(2)[2..], [400.0, 100.0], "with one");
    page.engine.set_picture(3, Some([200.0, 100.0]));
    page.flush();
    assert_eq!(page.log.borrow_mut().picture.take(), Some(([0.0, 25.0, 100.0, 50.0], [0.0, 0.0, 1.0, 1.0])));
}

#[test]
fn a_picture_with_a_size_of_its_own_loads_without_a_layout() {
    let own = "width: 72px; height: 96px";
    // The style of the parent, that of the picture, and whether the page has to be laid out again.
    for (parent, picture, lays_out) in [
        ("", own.to_string(), false),
        ("display: flex", format!("{own}; flex-shrink: 0"), false),
        ("display: flex; width: 40px", own.to_string(), true),
        ("display: grid", own.to_string(), true),
        ("", "width: 72px".to_string(), true),
        ("", "width: 100%; height: 96px".to_string(), true),
    ] {
        let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", parent), (3, 2, "img", "", &picture), (4, 1, "div", "", "height: 10px")]);
        page.flush();
        page.engine.stats = Default::default();
        page.engine.set_picture(3, Some([30.0, 60.0]));
        assert_eq!(page.engine.layout_dirty, lays_out, "{parent} | {picture}");
        page.flush();
        assert!(page.engine.stats.painted > 0, "{parent} | {picture}");
        let lazy: Vec<_> = [2, 3, 4].map(|id| page.rect(id)).into();
        // The same as in a page that knew the size from the start.
        let mut whole = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", parent), (3, 2, "img", "", &picture), (4, 1, "div", "", "height: 10px")]);
        whole.engine.set_natural_size(3, 30.0, 60.0);
        assert_eq!(lazy, [2, 3, 4].map(|id| whole.rect(id)), "{parent} | {picture}");
        // A side that the style no longer gives comes from the picture.
        page.engine.set_attribute(3, "style", Some("height: 96px"));
        assert_eq!(page.rect(3)[2..], [48.0, 96.0], "{parent} | {picture}");
    }
}

#[test]
fn each_text_has_its_font_and_each_font_comes_once() {
    let mut page = Page::new(&[(1, 0, "div", "", "")]);
    // More fonts than the engine keeps at hand, and each of them again after all the others.
    let families = 20;
    for id in 0..60 {
        page.engine.create_element(100 + id, "div");
        page.engine.set_attribute(100 + id, "style", Some(&format!("font-family: f{}; font-weight: {}", id % families, if id % 2 == 0 { 400 } else { 700 })));
        page.engine.insert(100 + id, 1, 0);
        page.engine.create_text(200 + id, &format!("f{}", id % families));
        page.engine.insert(200 + id, 100 + id, 0);
    }
    page.flush();
    let log = page.log.borrow();
    let words: Vec<_> = log.words.iter().filter(|(text, _)| text.starts_with('f')).collect();
    assert_eq!(words.len(), 60);
    for (text, font) in words {
        assert!(log.fonts[*font as usize].starts_with(&format!("{text}|")), "{text}: {}", log.fonts[*font as usize]);
    }
    for family in 0..families {
        assert_eq!(log.fonts.iter().filter(|f| f.starts_with(&format!("f{family}|"))).count(), 1, "f{family}");
    }
}

#[test]
fn the_texts_of_a_line_share_their_spaces() {
    let shaped = |style: &str, parts: &[(&str, &str)]| {
        let mut page = Page::new(&[(1, 0, "div", "", style)]);
        for (index, (tag, text)) in parts.iter().enumerate() {
            let (id, mut parent) = (10 + index as u32, 1);
            if !tag.is_empty() {
                page.engine.create_element(100 + id, tag);
                page.engine.set_attribute(100 + id, "style", Some(if *tag == "u" { "padding: 0 3px" } else { "" }));
                page.engine.insert(100 + id, 1, 0);
                parent = 100 + id;
            }
            page.engine.create_text(id, text);
            page.engine.insert(id, parent, 0);
        }
        page.flush();
        page.log.borrow_mut().words.clear();
        // Again from the start, without the lines of the first time.
        page.engine.set_text(10, &format!("{} ", parts[0].1));
        page.flush();
        let words: Vec<String> = page.log.borrow().words.iter().map(|w| w.0.clone()).collect();
        words
    };
    assert_eq!(shaped("", &[("", "  a  b"), ("b", " c "), ("", "  d "), ("i", "  ")]), ["a b ", "c ", "d"]);
    // The sides of an element are items without a text.
    assert_eq!(shaped("", &[("", "a"), ("u", " b "), ("b", " "), ("i", " ")]), ["a ", "", "b", ""]);
    assert_eq!(shaped("text-transform: uppercase", &[("", "stra\u{df}e"), ("b", "x\n y"), ("", " ")]), ["STRASSE ", "X Y", ""]);
    assert_eq!(shaped("white-space: pre", &[("", " a "), ("b", "  "), ("", "b  ")]), [" a  ", "  ", "b  "]);
    assert_eq!(shaped("", &[("", " "), ("b", "  ")]), Vec::<String>::new());
}

/// Rows of the list with the numbers from 10 to 49 that stand in the window and do not show.
fn missing_rows(page: &mut Page) -> Vec<u32> {
    let [width, height] = [page.engine.env.width, page.engine.env.height];
    (10..50)
        .filter(|id| {
            let [x, y, w, h] = page.rect(*id);
            let node = page.engine.node_of(*id);
            x < width && y < height && x + w > 0.0 && y + h > 0.0 && page.engine.nodes[node as usize].layout.as_deref().is_none_or(|l| l.hidden)
        })
        .collect()
}

#[test]
fn a_root_that_is_moved_shows_its_rows() {
    for root in ["translate: 0 -2000px", "transform: translateY(-2000px)", "scale: 0.2", "scale: 1 -1", "rotate: 90deg", "transform: rotate(180deg)", "translate: 0 0",
        "scale: 0.2; transform-origin: 0 0", "scale: 1 -1; transform-origin: top", "rotate: 180deg; transform-origin: 50% 1500px"] {
        for scrolled in [0.0, 900.0] {
            let mut nodes = vec![(1, 0, "div", "", root)];
            nodes.extend((10..50).map(|id| (id, 1, "div", "", "height: 100px; background: red")));
            let mut page = Page::new(&nodes);
            page.flush();
            page.engine.scroll_to(page.engine.node_of(1), [0.0, scrolled]);
            page.flush();
            assert_eq!(missing_rows(&mut page), [], "{root}, scrolled to {scrolled}");
        }
    }
}

#[test]
fn a_box_that_moves_by_itself_shows_the_rows_in_it() {
    for (parent, id) in [(0, 1), (1, 2)] {
        for (from, to) in [("translate: 0 0", "translate: 0 -2000px"), ("transform: scale(1)", "transform: scale(0.2)"),
            ("rotate: 180deg; transform-origin: 50% 2000px", "rotate: 180deg; transform-origin: 50% 300px")] {
            let moves = |look: &str| format!("{look}; transition: all 100ms linear");
            let first = moves(from);
            let mut nodes = if parent == 0 { vec![] } else { vec![(1, 0, "div", "", "")] };
            nodes.push((id, parent, "div", "", first.as_str()));
            nodes.extend((10..50).map(|row| (row, id, "div", "", "height: 100px; background: red")));
            let mut page = Page::new(&nodes);
            page.flush();
            page.engine.frame(0.0);
            page.engine.set_attribute(id, "style", Some(&moves(to)));
            page.flush();
            for frame in 0..=10 {
                page.engine.frame(f64::from(frame) * 16.0);
                page.flush();
                assert_eq!(missing_rows(&mut page), [], "{to} on {id}, frame {frame}");
            }
        }
    }
}

#[test]
fn a_box_that_sticks_shows_the_rows_in_it() {
    for bar in ["position: sticky; top: 0", "position: fixed; top: 0; left: 0; right: 0"] {
        for scroller in ["", "height: 400px; overflow-y: auto"] {
            let mut nodes = vec![(1, 0, "div", "", ""), (2, 1, "div", "", scroller), (3, 2, "div", "", bar), (4, 2, "div", "", "height: 9000px")];
            nodes.extend((10..50).map(|id| (id, 3, "div", "", "height: 5px; background: red")));
            let mut page = Page::new(&nodes);
            page.flush();
            let target = if scroller.is_empty() { 1 } else { 2 };
            for to in [100.0, 900.0, 5000.0, 0.0] {
                page.engine.scroll_to(page.engine.node_of(target), [0.0, to]);
                page.flush();
                assert_eq!(missing_rows(&mut page), [], "{bar} in {scroller:?}, scrolled to {to}");
            }
        }
    }
}

#[test]
fn attr_gives_each_element_its_own_value() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "p", "told", ""), (3, 1, "p", "told", ""), (4, 1, "p", "told", "")]);
    page.engine.set_attribute(2, "data-told", Some("one"));
    page.engine.set_attribute(3, "data-told", Some("two"));
    let shown = |page: &mut Page, slot: usize| {
        page.flush();
        let text = |id: u32| {
            let pseudo = page.engine.nodes[page.engine.node_of(id) as usize].pseudos[slot];
            if pseudo == vuegodot_css_core::dom::NONE { "-".into() } else { page.engine.nodes[pseudo as usize].text.as_deref().unwrap_or("").to_string() }
        };
        [2, 3, 4].map(text)
    };
    assert_eq!(shown(&mut page, 0), ["one", "two", "-"]);
    assert_eq!(shown(&mut page, 1), ["one", "two", "nothing"], "through a custom property of the element");
    page.engine.set_attribute(3, "data-told", Some("three"));
    assert_eq!(shown(&mut page, 0), ["one", "three", "-"]);
    assert_eq!(shown(&mut page, 1), ["one", "three", "nothing"]);
}

#[test]
fn pseudo_elements_of_equal_elements_share_a_style() {
    let mut nodes = vec![(1, 0, "div", "", "")];
    nodes.extend((2..102).map(|id| (id, 1, "p", if id % 2 == 0 { "star" } else { "spare" }, "")));
    let mut page = Page::new(&nodes);
    page.flush();
    let style = |page: &Page, id: u32| {
        let pseudo = page.engine.nodes[page.engine.node_of(id) as usize].pseudos[0];
        (pseudo != vuegodot_css_core::dom::NONE).then(|| page.engine.nodes[pseudo as usize].style.clone())
    };
    let (first, last) = (style(&page, 2).unwrap(), style(&page, 100).unwrap());
    assert!(std::rc::Rc::ptr_eq(&first, &last));
    // Without `content` there is no box.
    assert!(style(&page, 3).is_none());
    // Another parent style is another style.
    page.engine.set_attribute(100, "style", Some("color: red"));
    page.flush();
    assert_ne!(style(&page, 100).unwrap().text.color, first.text.color);
    assert!(std::rc::Rc::ptr_eq(&first, &style(&page, 98).unwrap()));
}

#[test]
fn only_the_white_space_of_html_divides_classes() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "p", "a\u{a0}star", ""), (3, 1, "p", "a\t\nstar\u{c}b", ""), (4, 1, "p", "", "")]);
    page.flush();
    let has = |page: &Page, id: u32| page.engine.nodes[page.engine.node_of(id) as usize].pseudos[0] != vuegodot_css_core::dom::NONE;
    assert_eq!([has(&page, 2), has(&page, 3), has(&page, 4)], [false, true, false]);
}

#[test]
fn a_text_that_lost_its_anonymous_box_leaves_the_next_one_with_that_number_alone() {
    let mut page = Page::new(&[(1, 0, "div", "", "display: block"), (4, 1, "div", "", "display: block"), (5, 4, "div", "", "display: block; height: 5px")]);
    page.engine.create_text(6, " ");
    page.engine.create_text(7, "beside");
    page.engine.create_text(8, "another");
    page.engine.insert(6, 1, 0);
    page.engine.insert(7, 1, 0);
    page.flush();
    // White space alone gets no box in a flex box, and the anonymous box of the two is free.
    page.engine.set_attribute(1, "style", Some("display: flex"));
    page.engine.remove(7);
    page.flush();
    page.engine.insert(8, 4, 0);
    page.flush();
    let (old, new) = (page.engine.node_of(6), page.engine.node_of(8));
    let nodes = &page.engine.nodes;
    assert_eq!(nodes[old as usize].box_parent, nodes[new as usize].box_parent, "the number is in use again");
    let other = nodes[new as usize].box_parent as usize;
    page.engine.dirty_layout(old);
    // The box around the other one still has its layout, so nothing would shape this text again.
    let cached = page.engine.nodes[other].layout.as_ref().is_some_and(|state| !state.cache.is_empty());
    assert!(cached, "the layout of the other box stays");
}

#[test]
fn a_later_direction_reaches_the_boxes_inside() {
    let boxes = |page: &mut Page| [4, 5, 7].map(|id| page.rect(id));
    let page = |outer: &str| {
        let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", outer), (3, 2, "div", "", "display: flex"),
            (4, 3, "div", "", "width: 20px; height: 10px"), (5, 3, "div", "", "width: 30px; height: 10px"),
            (6, 2, "div", "", "direction: ltr"), (7, 6, "div", "", "width: 40px; height: 10px")]);
        let places = boxes(&mut page);
        (page, places)
    };
    let (mut changed, left) = page("");
    let (_, right) = page("direction: rtl");
    assert_eq!((left[0][0], right[0][0]), (0.0, 380.0));
    // The box with a direction of its own keeps it.
    assert_eq!(left[2], right[2]);
    changed.engine.set_attribute(2, "style", Some("direction: rtl"));
    assert_eq!(boxes(&mut changed), right);
    changed.engine.set_attribute(2, "style", Some(""));
    assert_eq!(boxes(&mut changed), left);
}

#[test]
fn a_percentage_in_a_box_without_room_is_never_negative() {
    // All sizes are smaller than the paddings and borders, so there is no room for content.
    for own in ["width: 50px; height: 20px", "max-width: 50px; max-height: 20px", "width: 0; height: 0"] {
        for edges in ["padding: 40px 0 0 300px", "border: solid red; border-width: 40px 0 0 300px", "padding: 40px 0 0 200px; border-left: 100px solid red"] {
            for (around, inside) in [("block", "inline-block"), ("block", "block"), ("flex", "block"), ("grid", "block"), ("inline-block", "inline-block")] {
                let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", &format!("display: {around}; box-sizing: border-box; {own}; {edges}")),
                    (3, 2, "div", "", &format!("display: {inside}; padding: 10% 0 0 100%"))]);
                page.engine.create_text(4, "xxx");
                page.engine.insert(4, 3, 0);
                let ([x, y, w, h], look) = (page.rect(3), format!("{inside} in {around}, {own}, {edges}"));
                let [_, _, width, height] = page.rect(2);
                assert_eq!((x, width), (300.0, 300.0), "{look}");
                assert!(y >= 40.0 && height >= 40.0 && w >= 0.0 && h >= 0.0, "{look}: {:?}", [x, y, w, h]);
                // The column of a grid is as wide as the text.
                let basis = if around == "grid" { "24px" } else { "0px" };
                assert_eq!(page.engine.computed(3, "padding-left", 0), basis, "{look}");
            }
        }
    }
}

/// The rows with the numbers from 0 whose text shows in the window.
fn shown_rows(page: &mut Page) -> Vec<u32> {
    page.flush();
    let _ = page.finish();
    let mut rows: Vec<u32> = page.parts([400.0, 800.0]).iter().filter_map(|(_, what)| what.split(' ').next()?.strip_prefix("row")?.parse().ok()).collect();
    rows.sort_unstable();
    rows
}

#[test]
fn the_window_does_not_move_with_the_root() {
    let page = |root: &str| {
        let mut nodes = vec![(1, 0, "div", "", root)];
        nodes.extend((0..40).map(|row| (10 + row, 1, "div", "", "height: 100px")));
        let mut page = Page::new(&nodes);
        for row in 0..40 {
            page.engine.create_text(100 + row, &format!("row{row}"));
            page.engine.insert(100 + row, 10 + row, 0);
        }
        page
    };
    let cases = [("", 0..8), ("translate: 0 -300px", 3..11), ("transform: translateY(-2000px)", 20..28), ("margin-top: -300px", 3..11), ("margin-top: -900px", 9..17), ("translate: 0 100px", 0..7),
        ("scale: 0.5; transform-origin: 0 0", 0..16), ("scale: 2; transform-origin: 0 0", 0..4), ("scale: 0", 0..0)];
    for (root, rows) in cases {
        assert_eq!(shown_rows(&mut page(root)), rows.clone().collect::<Vec<_>>(), "{root}");
        let mut later = page("");
        shown_rows(&mut later);
        later.engine.set_attribute(1, "style", Some(root));
        assert_eq!(shown_rows(&mut later), rows.collect::<Vec<_>>(), "{root}, later");
    }
    let mut turned = page("rotate: 90deg; transform-origin: 200px 400px");
    turned.flush();
    let window = turned.log.borrow().states[&turned.engine.item_of(turned.engine.node_of(1))].clip_rect;
    assert_eq!(window.map(f32::round), [-200.0, 200.0, 800.0, 400.0]);
}

#[test]
fn the_colour_of_the_page_fills_the_window_wherever_the_root_is() {
    /// Whether the colour of the page covers the window, and is not much larger: some computers do not draw all of a very large rectangle.
    fn check(page: &mut Page, what: &str) {
        page.flush();
        let item = page.engine.item_of(page.engine.node_of(1));
        let log = page.log.borrow();
        let fill = log.boxes_in[&item].iter().find(|b| b.fill.a > 0.0).expect("the colour of the page");
        let [x, y, w, h] = bounds(&log.matrix_of(item), [fill.x, fill.y, fill.x + fill.w, fill.y + fill.h]);
        assert!(x <= 0.01 && y <= 0.01 && x + w >= 399.99 && y + h >= 799.99, "{what}: {:?}", [x, y, w, h]);
        assert!(w * h <= 4.0 * 400.0 * 800.0, "{what}: {:?}", [x, y, w, h]);
    }
    let page = |root: &str, body: &str| {
        let own = if body.is_empty() { "background: red" } else { "" };
        Page::new(&[(1, 0, "html", "", &format!("display: block; {own}; {root}")), (2, 1, "body", "", &format!("display: block; height: 20px; {body}"))])
    };
    for (root, body) in [("", ""), ("margin: 50px", ""), ("translate: 30px -300px", ""), ("scale: 0.2", ""), ("rotate: 30deg", ""), ("", "background: red; margin: 50px")] {
        check(&mut page(root, body), &format!("{root}, {body}"));
        let mut later = page("", body);
        check(&mut later, "at first");
        later.engine.set_attribute(1, "style", Some(&format!("display: block; {}; {root}", if body.is_empty() { "background: red" } else { "" })));
        check(&mut later, &format!("{root}, {body}, later"));
    }
}

#[test]
fn the_attributes_of_a_drawing_are_its_natural_size() {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", ""),
        (3, 2, "svg", "", "display: block; width: inherit; height: inherit"),
        (4, 2, "svg", "", "display: block; width: auto; height: auto"),
        (5, 2, "svg", "", "display: block; width: auto; height: auto"),
        (6, 2, "svg", "", "display: block; width: 50px; height: auto"),
    ]);
    for id in 3..=6 {
        page.engine.set_attribute(id, "viewBox", Some("0 0 10 20"));
    }
    for (id, name, value) in [(3, "width", "24"), (3, "height", "24"), (4, "width", "30"), (5, "height", "30"), (6, "width", "24"), (6, "height", "24")] {
        page.engine.set_attribute(id, name, Some(value));
    }
    page.flush();
    let sizes = [3, 4, 5, 6].map(|id| (page.rect(id)[2], page.rect(id)[3]));
    // The sizes of Chrome.
    assert_eq!(sizes, [(24.0, 24.0), (30.0, 60.0), (15.0, 30.0), (50.0, 50.0)]);
}

#[test]
fn an_empty_text_is_no_item() {
    // Vue puts one at each end of a list, also where spaces count.
    let mut page = Page::new(&[
        (1, 0, "div", "", "display: flex; gap: 10px; white-space: pre-line; width: 300px"),
        (3, 1, "div", "", "width: 20px; height: 20px"),
        (5, 1, "div", "", "width: 20px; height: 20px"),
    ]);
    for (id, before) in [(2, 3), (4, 5)] {
        page.engine.create_text(id, "");
        page.engine.insert(id, 1, before);
    }
    page.flush();
    assert_eq!((page.rect(3)[0], page.rect(5)[0]), (0.0, 30.0));
}

#[test]
fn controls_fill_the_space_between_insets_and_grid_areas() {
    let between = "position: absolute; left: 0; right: 0; height: 20px";
    let mut page = Page::new(&[
        (1, 0, "div", "", "width: 300px"),
        (2, 1, "div", "", "position: relative; height: 50px"),
        (3, 2, "input", "", between),
        (4, 2, "textarea", "", between),
        (5, 2, "select", "", between),
        (6, 2, "progress", "", between),
        (7, 1, "div", "", "display: grid"),
        (8, 7, "input", "", ""),
        (9, 1, "input", "", "display: block"),
    ]);
    page.flush();
    let widths = [3, 4, 5, 8].map(|id| page.rect(id)[2]);
    assert_eq!(widths, [300.0; 4]);
    assert!(page.rect(6)[2] < 300.0 && page.rect(9)[2] < 300.0);
}

#[test]
fn a_percent_height_in_a_line_counts_from_the_block() {
    let icon = "display: inline-block; width: 10px; height: 100%";
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", "display: flex; height: 48px"),
        (3, 2, "div", "", ""),
        (4, 3, "i", "", icon),
        (5, 1, "div", "", "height: 40px; padding: 5px; box-sizing: border-box; line-height: 0"),
        (6, 5, "i", "", icon),
        (7, 1, "div", "", ""),
        (8, 7, "i", "", icon),
    ]);
    page.flush();
    assert_eq!([4, 6, 8].map(|id| page.rect(id)[3]), [48.0, 30.0, 0.0]);
    page.engine.set_attribute(2, "style", Some("display: flex; height: 60px"));
    page.flush();
    assert_eq!(page.rect(4)[3], 60.0);
}

#[test]
fn an_inline_block_stands_on_its_last_line() {
    // Heights of Chrome, where the part of the line below the baseline is `below`.
    let block = "font-size: 20px; line-height: 24px";
    let mut nodes = vec![(1, 0, "div", "", block)];
    let hidden = "overflow: hidden";
    for (id, first, second) in [(10, "", ""), (20, "", hidden), (30, hidden, ""), (40, "", "overflow: clip"), (50, "", "overflow: hidden; margin-bottom: 9px")] {
        nodes.extend([(id, 1, "div", "", ""), (id + 1, id, "b", "", "display: inline-block"), (id + 2, id + 1, "div", "", first), (id + 3, id + 1, "div", "", second)]);
    }
    let mut page = Page::new(&nodes);
    for id in [10, 20, 30, 40, 50] {
        for line in [2, 3] {
            page.engine.create_text(id + line + 2, "a");
            page.engine.insert(id + line + 2, id + line, 0);
        }
    }
    page.flush();
    let heights = [10, 20, 30, 40, 50].map(|id| page.rect(id)[3]);
    let below = heights[1] - 48.0;
    assert!(below > 0.0);
    assert_eq!(heights, [48.0, 48.0 + below, 48.0, 48.0, 57.0 + below]);
}

#[test]
fn a_late_picture_keeps_its_percent_height() {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", "position: relative; display: grid; width: 90px; aspect-ratio: 9 / 16; place-items: center"),
        (3, 2, "img", "", "display: block; position: absolute; inset: 0; width: 100%; max-width: 100%; height: 100%; object-fit: cover"),
    ]);
    page.flush();
    page.engine.set_natural_size(3, 300.0, 400.0);
    page.flush();
    assert_eq!(page.rect(3), [0.0, 0.0, 90.0, 160.0]);
}

#[test]
fn a_block_in_an_inline_element_has_its_lines_for_itself() {
    let mut page = Page::new(&[
        (1, 0, "div", "", "width: 300px; font-size: 20px; line-height: 24px"),
        (2, 1, "div", "", ""),
        (3, 2, "a", "", ""),
        (4, 3, "div", "", "height: 10px; margin: 0 5px"),
        (5, 1, "div", "", ""),
        (6, 5, "a", "", ""),
        (7, 6, "div", "", "height: 10px"),
        (8, 1, "div", "", ""),
        (9, 8, "a", "", ""),
        (10, 9, "div", "", "height: 10px"),
    ]);
    // Text before the link, and text around the block in it.
    for (id, parent, before, text) in [(20, 5, 6, "aa "), (21, 6, 7, "bb"), (22, 6, 0, " cc"), (23, 5, 0, "dd"), (24, 8, 0, " ")] {
        page.engine.create_text(id, text);
        page.engine.insert(id, parent, before);
    }
    page.flush();
    assert_eq!(page.rect(4), [5.0, 0.0, 290.0, 10.0]);
    assert_eq!(page.rect(5)[1..], [10.0, 300.0, 58.0]);
    assert_eq!(page.rect(7), [0.0, 34.0, 300.0, 10.0]);
    assert_eq!(page.rect(8)[3], 10.0, "white space at the end makes no line");
}

#[test]
fn a_block_in_an_inline_element_takes_a_keyword_as_its_limit() {
    let mut page = Page::new(&[
        (1, 0, "div", "", "width: 300px"),
        (2, 1, "a", "", ""),
        (3, 2, "div", "", "min-width: max-content"),
        (4, 3, "div", "", "width: 400px; height: 10px"),
        (5, 1, "a", "", ""),
        (6, 5, "div", "", "max-width: max-content"),
        (7, 6, "div", "", "width: 80px; height: 10px"),
    ]);
    page.flush();
    assert_eq!([page.rect(3)[2], page.rect(6)[2]], [400.0, 80.0]);
}

#[test]
fn a_button_as_a_block_is_as_wide_as_its_content() {
    let mut page = Page::new(&[
        (1, 0, "div", "", "width: 300px; font-size: 20px; line-height: 30px"),
        (2, 1, "button", "", "display: flex; padding: 0 5px"),
        (3, 1, "button", "", "display: flex; width: 100%"),
        (4, 1, "div", "", "display: flex; flex-direction: column"),
        (5, 4, "button", "", "display: flex"),
    ]);
    page.engine.create_text(6, "aaaa");
    page.engine.insert(6, 2, 0);
    assert_eq!([2, 3, 5].map(|id| page.rect(id)[2]), [50.0, 300.0, 300.0]);
}

#[test]
fn a_width_in_percent_adds_nothing_to_the_narrowest_line() {
    let widths = |tag: &str, look: &str| {
        let mut page = Page::new(&[
            (1, 0, "div", "", "display: flex; width: 300px"),
            (2, 1, "div", "", "width: 200px"),
            (3, 1, "div", "", "flex: 1"),
            (4, 3, tag, "", &format!("{look}; box-sizing: border-box; padding: 0 10px")),
        ]);
        page.engine.set_natural_size(4, 250.0, 20.0);
        (page.rect(2)[2], page.rect(4)[2])
    };
    for tag in ["img", "input"] {
        assert_eq!(widths(tag, "width: 100%"), (200.0, 100.0), "{tag}");
        assert_eq!(widths(tag, "width: 100%; min-width: 120px"), (180.0, 120.0), "{tag}");
        assert_eq!(widths(tag, "width: 250px"), (50.0, 250.0), "{tag}");
    }
    // Only a picture also shrinks for `max-width`.
    assert_eq!(widths("img", "max-width: 100%"), (200.0, 100.0));
    assert_eq!(widths("input", "width: 250px; max-width: 100%"), (50.0, 250.0));
}

#[test]
fn margins_collapse_through_an_empty_box() {
    let mut page = Page::new(&[
        (1, 0, "div", "", "display: flex; flex-direction: column; align-items: flex-start"),
        (2, 1, "div", "", "width: 100px"),
        (3, 2, "div", "", "height: 10px; margin-bottom: 12px"),
        (4, 2, "div", "", ""),
        (5, 4, "div", "", "height: 0"),
        (6, 2, "div", "", "height: 10px; margin-top: 20px"),
    ]);
    assert_eq!(page.rect(6)[1], 30.0);
    assert_eq!(page.rect(2)[3], 40.0);
}

#[test]
fn a_block_in_a_line_shares_the_free_space_between_its_margins() {
    let mut page = Page::new(&[
        (1, 0, "div", "", "width: 100px; text-align: center"),
        (2, 1, "a", "", "display: inline"),
        (3, 2, "img", "", "display: block; width: 40px; height: 10px; margin: 0 auto"),
        (4, 2, "div", "", "width: 40px; height: 10px; margin-left: auto"),
        (5, 2, "div", "", "width: 40px; height: 10px"),
    ]);
    assert_eq!([3, 4, 5].map(|id| page.rect(id)[0]), [30.0, 60.0, 0.0]);
}

#[test]
fn a_select_leaves_room_for_its_arrow() {
    let mut page = Page::new(&[
        (1, 0, "div", "", "font-size: 20px; line-height: 30px"),
        (2, 1, "select", "", "line-height: 30px; padding: 0 3px"),
        (3, 1, "select", "", "line-height: 30px; padding: 0 3px; appearance: none"),
        (4, 1, "select", "", "line-height: 30px; padding: 0 3px; direction: rtl"),
    ]);
    for (text, parent) in [(5, 2), (6, 3), (7, 4)] {
        page.engine.create_text(text, "aa");
        page.engine.insert(text, parent, 0);
    }
    page.flush();
    // The font is 20 px high. The arrow comes with one pixel above and below, and takes the line height away.
    assert_eq!([2, 3, 4].map(|id| [page.rect(id)[2], page.rect(id)[3]]), [[46.0, 22.0], [26.0, 30.0], [46.0, 22.0]]);
    let clip = |page: &Page, id: u32| {
        let rect = page.log.borrow().states[&page.engine.item_of(page.engine.node_of(id))].clip_rect;
        [rect[0], rect[2]]
    };
    assert_eq!([2, 3, 4].map(|id| clip(&page, id)), [[7.0, 20.0], [3.0, 20.0], [19.0, 20.0]]);
    page.engine.set_attribute(3, "style", Some("line-height: 30px; padding: 0 3px"));
    page.flush();
    assert_eq!(page.rect(3)[2], 46.0);
}

#[test]
fn check_boxes_and_radio_buttons_have_the_look_of_browsers() {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "input", "", "display: block; width: 20px; height: 20px"),
        (3, 1, "input", "", "display: block; width: 20px; height: 10px; accent-color: red"),
    ]);
    page.engine.set_attribute(2, "type", Some("checkbox"));
    page.engine.set_attribute(3, "type", Some("radio"));
    let boxes = |page: &mut Page, id: u32| {
        page.flush();
        let item = page.engine.item_of(page.engine.node_of(id));
        page.log.borrow().boxes_in.get(&item).cloned().unwrap_or_default()
    };
    let (square, ring) = (boxes(&mut page, 2), boxes(&mut page, 3));
    assert_eq!((square.len(), square[0].border, square[0].w), (1, [1.0; 4], 20.0));
    // The circle stands in the middle of its box.
    assert_eq!((ring.len(), ring[0].x, ring[0].w, ring[0].radius[0]), (1, 5.0, 10.0, [5.0; 2]));
    let before = page.log.borrow().triangles;
    for id in [2, 3] {
        page.engine.set_state(id, state::CHECKED, true);
    }
    let (square, ring) = (boxes(&mut page, 2), boxes(&mut page, 3));
    assert!(square.len() == 1 && square[0].fill.b == 1.0 && page.log.borrow().triangles > before);
    assert_eq!((ring.len(), ring[1].x, ring[1].w, ring[1].fill.r), (2, 7.0, 6.0, 1.0));
    page.engine.set_attribute(2, "style", Some("display: block; width: 20px; height: 20px; appearance: none"));
    assert!(boxes(&mut page, 2).is_empty());
    // Without a size of its own it takes the one that the grid gives it, and at least that of Chrome.
    page.engine.set_attribute(1, "style", Some("display: grid; grid-template-columns: 30px; justify-content: start; align-items: start"));
    page.engine.set_attribute(3, "style", Some("display: block"));
    page.flush();
    assert_eq!(page.rect(3)[2..], [30.0, 13.0]);
    page.engine.set_attribute(1, "style", Some(""));
    page.flush();
    assert_eq!(page.rect(3)[2..], [13.0, 13.0]);
}

#[test]
fn a_picture_in_a_container_gets_its_height_from_its_ratio() {
    let mut page = Page::new(&[
        (1, 0, "div", "", "position: relative; width: 100px; height: 200px; container-type: inline-size; overflow: hidden; isolation: isolate"),
        (2, 1, "img", "", "display: block; position: absolute; z-index: 1; top: 50%; left: 50%; width: 28%; max-width: 48px; transform: translate(-50%, -50%)"),
    ]);
    page.flush();
    assert_eq!(page.rect(2)[3], 0.0);
    page.engine.set_natural_size(2, 159.0, 159.0);
    assert_eq!(page.rect(2)[2..], [28.0, 28.0]);
}
