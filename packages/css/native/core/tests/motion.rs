//! Transitions, animations and computed values.

mod common;

use common::Page;
use vuegodot_css_core::paint::bounds;

impl Page {
    fn frame(&mut self, now: f64) -> Vec<String> {
        self.engine.frame(now);
        let mut out = Vec::new();
        while let Some(json) = self.engine.next_event() {
            self.engine.answer(false);
            out.push(json);
        }
        self.flush();
        out
    }
    fn value(&mut self, id: u32, name: &str) -> String {
        self.engine.computed(id, name, 0)
    }
    fn style(&mut self, id: u32, style: &str) {
        self.engine.set_attribute(id, "style", Some(style));
    }
    fn listen(&mut self) {
        for kind in vuegodot_css_core::input::EVENTS.iter().filter(|e| e.starts_with("trans") || e.starts_with("anim")) {
            self.engine.listen(1, kind, true);
        }
    }
}

fn one(style: &str) -> Page {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", style)]);
    page.listen();
    page.frame(0.0);
    page
}

/// Kind and name of each event.
fn kinds(events: &[String]) -> Vec<String> {
    let part = |e: &str, key: &str| e.split(&format!("\"{key}\":\"")).nth(1).and_then(|s| s.split('"').next()).unwrap_or("").to_string();
    events.iter().map(|e| format!("{} {}", part(e, "type"), part(e, "name"))).collect()
}

#[test]
fn an_opacity_transition_runs_without_drawing_and_sends_its_events() {
    let mut page = one("opacity: 1; background: red; height: 9px; transition: opacity 100ms linear");
    page.style(2, "opacity: 0; background: red; height: 9px; transition: opacity 100ms linear");
    page.flush();
    assert_eq!(page.value(2, "opacity"), "1");
    page.engine.stats = Default::default();
    assert_eq!(kinds(&page.frame(16.0)), ["transitionrun opacity", "transitionstart opacity"]);
    page.frame(50.0);
    let middle: f32 = page.value(2, "opacity").parse().unwrap();
    assert!((middle - 0.5).abs() < 0.01, "{middle}");
    assert_eq!((page.engine.stats.painted, page.engine.stats.measured), (0, 0));
    assert_eq!(kinds(&page.frame(101.0)), ["transitionend opacity"]);
    assert_eq!(page.value(2, "opacity"), "0");
    assert!(page.engine.moving.is_empty());
}

#[test]
fn the_background_of_the_page_moves() {
    let mut page = Page::new(&[(1, 0, "html", "", "display: block"), (2, 1, "body", "", "display: block; background: black; transition: background-color 100ms linear")]);
    page.listen();
    page.frame(0.0);
    page.style(2, "display: block; background: white; transition: background-color 100ms linear");
    page.flush();
    assert_eq!(kinds(&page.frame(16.0)), ["transitionrun background-color", "transitionstart background-color"]);
    page.frame(66.0);
    let item = page.engine.item_of(page.engine.node_of(1));
    let fill = page.log.borrow().boxes_in[&item][0].fill;
    assert!(fill.r > 0.1 && fill.r < 0.9, "{fill:?}");
}

#[test]
fn a_new_element_does_not_move_and_a_change_back_takes_the_time_that_passed() {
    let mut page = one("width: 100px; transition: width 100ms linear");
    assert!(page.engine.moving.is_empty());
    page.style(2, "width: 200px; transition: width 100ms linear");
    page.flush();
    page.frame(16.0);
    page.frame(25.0);
    assert_eq!(page.value(2, "width"), "125px");
    page.style(2, "width: 100px; transition: width 100ms linear");
    page.flush();
    page.frame(41.0);
    page.frame(51.0);
    assert_eq!(page.value(2, "width"), "100px");
}

#[test]
fn height_and_grid_rows_move_the_layout() {
    let mut page = one("display: grid; height: 100px; grid-template-rows: 0fr 1fr; transition: grid-template-rows 100ms linear, height 100ms linear");
    page.style(2, "display: grid; height: 300px; grid-template-rows: 1fr 1fr; transition: grid-template-rows 100ms linear, height 100ms linear");
    page.flush();
    page.frame(16.0);
    page.frame(50.0);
    assert_eq!(page.rect(2)[3], 200.0);
    page.frame(200.0);
    assert_eq!(page.rect(2)[3], 300.0);
}

#[test]
fn a_moving_text_colour_reaches_the_elements_below() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", "color: black; transition: color 100ms linear"), (3, 2, "span", "", "")]);
    page.frame(0.0);
    page.style(2, "color: white; transition: color 100ms linear");
    page.flush();
    assert_eq!(page.value(3, "color"), "rgb(0, 0, 0)");
    page.frame(16.0);
    page.frame(50.0);
    assert_eq!(page.value(3, "color"), page.value(2, "color"));
    assert_ne!(page.value(3, "color"), "rgb(0, 0, 0)");
    page.frame(100.0);
    assert_eq!(page.value(3, "color"), "rgb(255, 255, 255)");
}

#[test]
fn a_keyframe_animation_repeats_pauses_and_ends() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", "animation: fade 100ms linear 2")]);
    page.listen();
    assert_eq!(page.value(2, "animation-name"), "fade");
    assert_eq!(kinds(&page.frame(0.0)), ["animationstart fade"]);
    page.frame(50.0);
    assert_eq!(page.value(2, "opacity"), "0.5");
    assert_eq!(kinds(&page.frame(125.0)), ["animationiteration fade"]);
    assert_eq!(page.value(2, "opacity"), "0.25");
    page.style(2, "animation: fade 100ms linear 2 paused");
    page.flush();
    page.frame(400.0);
    assert_eq!(page.value(2, "opacity"), "0.25");
    page.style(2, "animation: fade 100ms linear 2");
    page.flush();
    assert_eq!(kinds(&page.frame(480.0)), ["animationend fade"]);
    assert_eq!(page.value(2, "opacity"), "1");
}

#[test]
fn a_hidden_element_cancels_and_an_animation_starts_again() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (3, 1, "div", "", ""), (2, 3, "div", "", "opacity: 1; transition: opacity 100ms linear")]);
    page.listen();
    page.frame(0.0);
    page.style(2, "opacity: 0; transition: opacity 100ms linear");
    page.flush();
    page.frame(16.0);
    page.style(2, "opacity: 0; display: none; transition: opacity 100ms linear");
    page.flush();
    assert_eq!(kinds(&page.frame(32.0)), ["transitioncancel opacity"]);
    page.style(2, "animation: fade 100ms linear infinite");
    page.flush();
    page.frame(48.0);
    page.style(3, "display: none");
    page.flush();
    page.frame(70.0);
    page.style(3, "");
    page.flush();
    page.frame(1000.0);
    page.frame(1010.0);
    let value: f32 = page.value(2, "opacity").parse().unwrap();
    assert!(value < 0.35, "{value}");
}

#[test]
fn computed_values_have_the_form_of_a_browser() {
    let mut page = one("--gap: 1px solid; margin: 1px 2px; padding: 5%; width: 50%; color: #ff000080; border-radius: 4px 8px; \
        transform: translateX(50%) scale(2); transition: opacity .2s ease-in 50ms, width 1s; box-shadow: 0 1px 2px red");
    for (name, value) in [
        ("--gap", "1px solid"),
        ("margin", "1px 2px"),
        ("padding-left", "20px"),
        ("width", "200px"),
        ("color", "rgba(255, 0, 0, 0.502)"),
        ("border-radius", "4px 8px"),
        ("transform", "matrix(2, 0, 0, 2, 120, 0)"),
        ("transition-property", "opacity, width"),
        ("transition-duration", "0.2s, 1s"),
        ("transition-delay", "0.05s, 0s"),
        ("transition-timing-function", "ease-in, ease"),
        ("animation-duration", "0s"),
        ("box-shadow", "rgb(255, 0, 0) 0px 1px 2px 0px"),
        ("display", "block"),
        ("nonsense", ""),
    ] {
        assert_eq!(page.value(2, name), value, "{name}");
    }
}

#[test]
fn transform_origin_knows_the_values_of_a_browser() {
    // As in Chrome. An empty one is not valid, and the origin stays in the middle.
    for (value, computed) in [
        ("left", "0px 40px"), ("right", "120px 40px"), ("top", "60px 0px"), ("bottom", "60px 80px"), ("center", "60px 40px"),
        ("left top", "0px 0px"), ("top left", "0px 0px"), ("bottom right", "120px 80px"), ("center left", "0px 40px"), ("top center", "60px 0px"),
        ("10px", "10px 40px"), ("25%", "30px 40px"), ("10px 20px", "10px 20px"), ("10px top", "10px 0px"), ("left 20px", "0px 20px"),
        ("center 10px", "60px 10px"), ("-10px 150%", "-10px 120px"), ("calc(50% + 10px) calc(100% - 5px)", "70px 75px"), ("1em 1rem", "16px 16px"),
        // The third value has no effect here. Chrome shows it.
        ("0 0 5px", "0px 0px"), ("top left 5px", "0px 0px"), ("bottom left 0", "0px 80px"),
        ("top 20px", ""), ("20px left", ""), ("left right", ""), ("top bottom", ""), ("top top", ""), ("0 0 10%", ""), ("5px left top", ""),
        ("center center center", ""), ("0 0 0 0", ""), ("left 10px top 10px", ""), ("10", ""), ("none", ""), ("auto", ""), ("top 5px 3px", ""),
    ] {
        let mut page = one(&format!("width: 100px; height: 60px; border: 10px solid; box-sizing: content-box; transform-origin: {value}"));
        assert_eq!(page.value(2, "transform-origin"), if computed.is_empty() { "60px 40px" } else { computed }, "{value}");
    }
}

#[test]
fn an_origin_moves_without_drawing() {
    let style = |origin: &str| format!("width: 100px; height: 100px; background: red; rotate: 90deg; transform-origin: {origin}; transition: transform-origin 200ms linear");
    let mut page = one(&style("50%"));
    page.style(2, &style("0 0"));
    page.flush();
    page.engine.stats = Default::default();
    assert_eq!(kinds(&page.frame(0.0)), ["transitionrun transform-origin", "transitionstart transform-origin"]);
    page.frame(50.0);
    assert_eq!(page.value(2, "transform-origin"), "37.5px 37.5px");
    // Both the box and its item are where Chrome has them.
    assert_eq!(page.rect(2).map(f32::round), [-25.0, 0.0, 100.0, 100.0]);
    let item = page.engine.item_of(page.engine.node_of(2));
    assert_eq!(page.log.borrow().states[&item].matrix.map(f32::round), [0.0, 1.0, -1.0, 0.0, 75.0, 0.0]);
    assert_eq!((page.engine.stats.painted, page.engine.stats.measured), (0, 0));
    assert_eq!(kinds(&page.frame(201.0)), ["transitionend transform-origin"]);
    assert_eq!(page.rect(2).map(f32::round), [-100.0, 0.0, 100.0, 100.0]);
}

#[test]
fn an_origin_without_a_transform_moves_and_draws_nothing() {
    let style = |origin: &str| format!("width: 100px; height: 100px; background: red; transform-origin: {origin}; transition: transform-origin 100ms linear");
    let mut page = one(&style("50%"));
    page.engine.create_element(3, "div");
    page.engine.insert(3, 2, 0);
    page.style(3, "position: fixed; top: 7px; left: 200px; width: 10px; height: 10px");
    page.style(2, &style("0 0"));
    page.flush();
    let item = page.engine.item_of(page.engine.node_of(2));
    let before = page.log.borrow().states[&item].matrix;
    page.engine.stats = Default::default();
    for now in [0.0, 50.0, 101.0] {
        page.frame(now);
        assert_eq!((page.rect(2), page.rect(3)), ([0.0, 0.0, 100.0, 100.0], [200.0, 7.0, 10.0, 10.0]), "at {now}");
    }
    assert_eq!(page.log.borrow().states[&item].matrix, before);
    assert_eq!((page.engine.stats.painted, page.engine.stats.measured), (0, 0));
    assert_eq!(page.value(2, "transform-origin"), "0px 0px");
}

#[test]
fn an_origin_in_percent_follows_a_box_that_only_the_layout_changes() {
    // The style of the turned box stays the same: its parent and its content change.
    let mut page = Page::new(&[
        (1, 0, "div", "", ""), (2, 1, "div", "", "width: 200px"), (3, 2, "div", "", "width: 50%; rotate: 180deg; transform-origin: 100% 100%"), (4, 3, "div", "", "height: 40px"),
    ]);
    page.flush();
    assert_eq!(page.rect(3).map(f32::round), [100.0, 40.0, 100.0, 40.0]);
    page.style(2, "width: 300px");
    assert_eq!(page.rect(3).map(f32::round), [150.0, 40.0, 150.0, 40.0]);
    page.style(4, "height: 60px");
    page.flush();
    assert_eq!(page.rect(3).map(f32::round), [150.0, 60.0, 150.0, 60.0]);
    let item = page.engine.item_of(page.engine.node_of(3));
    assert_eq!(page.log.borrow().states[&item].matrix.map(f32::round), [-1.0, 0.0, 0.0, -1.0, 300.0, 120.0]);
    assert_eq!(page.value(3, "transform-origin"), "150px 60px");
}

#[test]
fn a_box_of_a_pseudo_element_can_move() {
    for class in ["tick", "tick flex"] {
        let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", class, "")]);
        page.frame(0.0);
        page.engine.set_attribute(2, "class", Some(&format!("{class} off")));
        page.flush();
        page.frame(16.0);
        page.frame(50.0);
        let middle: f32 = page.engine.computed(2, "opacity", 1).parse().unwrap();
        assert!((middle - 0.75).abs() < 0.01, "{middle}");
        page.frame(101.0);
        assert_eq!(page.engine.computed(2, "opacity", 1), "0.5");
        assert!(page.engine.moving.is_empty());
    }
}

#[test]
fn the_tick_of_a_checkbox_can_move() {
    for display in ["inline-block", "inline-grid", "block"] {
        let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "input", "tick", &format!("display: {display}"))]);
        page.engine.set_attribute(2, "type", Some("checkbox"));
        page.flush();
        page.frame(0.0);
        page.engine.set_attribute(2, "class", Some("tick off"));
        page.flush();
        page.frame(16.0);
        page.frame(50.0);
        page.frame(101.0);
        assert_eq!(page.engine.computed(2, "opacity", 1), "0.5", "{display}");
        assert!(page.engine.moving.is_empty(), "{display}");
    }
}

#[test]
fn a_moving_pseudo_element_is_on_the_list_once() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "tick", "color: red; transition: color 1s, font-size 1s")]);
    page.frame(0.0);
    page.engine.set_attribute(2, "class", Some("tick off"));
    page.style(2, "color: blue; font-size: 40px; transition: color 1s, font-size 1s");
    for time in 1..6 {
        page.frame(f64::from(time) * 16.0);
        assert_eq!(page.engine.moving.len(), 2, "frame {time}");
    }
}

#[test]
fn what_moves_goes_with_its_page_and_nobody_gets_its_place() {
    let moving = "opacity: 0; background: red; height: 9px; transition: opacity 100ms linear";
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", ""), (3, 2, "div", "", ""), (4, 2, "div", "", "animation: fade 100ms linear infinite"), (5, 1, "div", "", "")]);
    page.listen();
    for id in [3, 5] {
        page.style(id, "opacity: 1; background: red; height: 9px; transition: opacity 100ms linear");
    }
    page.frame(0.0);
    for id in [3, 5] {
        page.style(id, moving);
    }
    page.flush();
    page.frame(16.0);
    assert_eq!(page.engine.moving.len(), 3);
    page.engine.remove(2);
    assert_eq!(page.engine.moving.len(), 1, "at once");
    // New nodes take the slots while the memory of the old ones waits.
    for id in [2, 3, 4] {
        page.engine.create_element(id, "div");
        page.engine.set_attribute(id, "style", Some("opacity: 0.5"));
        page.engine.insert(id, 1, 0);
    }
    page.flush();
    assert!(page.engine.sweep(1) > 0);
    assert_eq!(page.engine.sweep(usize::MAX), 0);
    assert!(kinds(&page.frame(50.0)).is_empty(), "no event of what went");
    assert_eq!([2, 3, 4].map(|id| page.value(id, "opacity")), ["0.5"; 3]);
    assert_eq!(kinds(&page.frame(120.0)), ["transitionend opacity"], "the other one goes on");
}

#[test]
fn transitions_that_never_end_keep_one_flat_calc() {
    let mut page = one("width: calc(100% - 20px); transition: width 100ms linear");
    for turn in 0..2000 {
        page.style(2, if turn % 2 == 0 { "width: 50%; transition: width 100ms linear" } else { "width: calc(100% - 20px); transition: width 100ms linear" });
        page.frame(f64::from(turn) * 16.0);
    }
    assert!(page.engine.calcs.borrow().len() < 600, "{}", page.engine.calcs.borrow().len());
    let width = page.rect(2)[2];
    assert!((200.0..=380.0).contains(&width), "{width}");
}

#[test]
fn the_colour_of_the_page_fills_the_window_while_the_root_moves() {
    let style = |place: &str| format!("background: red; translate: {place}; transition: translate 100ms linear");
    let mut page = Page::new(&[(1, 0, "div", "", &style("0 0")), (2, 1, "div", "", "height: 20px")]);
    page.frame(0.0);
    page.style(1, &style("0 400px"));
    let mut last = 0.0;
    for now in [25.0, 50.0, 75.0, 150.0] {
        page.frame(now);
        let item = page.engine.item_of(page.engine.node_of(1));
        let log = page.log.borrow();
        let matrix = log.matrix_of(item);
        assert!(matrix[5] > last, "at {now}: {} after {last}", matrix[5]);
        last = matrix[5];
        let [fill] = log.boxes_in[&item][..] else { panic!("{:?}", log.boxes_in[&item]) };
        assert_eq!(bounds(&matrix, [fill.x, fill.y, fill.x + fill.w, fill.y + fill.h]), [0.0, 0.0, 400.0, 800.0], "at {now}");
    }
    assert_eq!(last, 400.0);
}

#[test]
fn an_animation_out_of_sight_changes_no_picture_until_it_shows() {
    let fade = "height: 20px; background: red; animation: fade 1000ms linear";
    let mut page = Page::new(&[
        (1, 0, "div", "", "height: 100px; overflow-y: auto"),
        (2, 1, "div", "", "height: 3000px"),
        (3, 1, "div", "", fade),
        (4, 0, "div", "", "height: 1px"),
    ]);
    let pictures = |page: &Page| {
        let mut all: Vec<_> = page.log.borrow().states.iter().map(|(item, state)| (*item, format!("{state:?}"))).collect();
        all.sort();
        all
    };
    let opacities = |page: &Page| page.log.borrow().states.values().filter(|s| s.opacity < 1.0).map(|s| s.opacity).collect::<Vec<_>>();
    page.frame(0.0);
    page.frame(100.0);
    let before = pictures(&page);
    page.frame(200.0);
    page.frame(300.0);
    assert_eq!(page.value(3, "opacity"), "0.3");
    assert_eq!(pictures(&page), before);
    page.engine.scroll_to(page.engine.node_of(1), [0.0, 3000.0]);
    page.frame(400.0);
    page.frame(500.0);
    assert_eq!(opacities(&page), [0.5]);
    // It ends where nobody sees it. The scroll bar fades away too.
    page.engine.scroll_to(page.engine.node_of(1), [0.0, 0.0]);
    for now in [600.0, 900.0, 1100.0, 1600.0, 2200.0] {
        page.frame(now);
    }
    assert_eq!(opacities(&page), [0.0; 0]);

    for (hides, still) in [("visibility: hidden;", true), ("", false)] {
        let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", &format!("{hides}{fade}"))]);
        page.frame(0.0);
        page.frame(100.0);
        let before = pictures(&page);
        page.frame(200.0);
        assert_eq!(pictures(&page) == before, still, "{hides}");
    }

    // Right below the window only a shadow can look in.
    for (look, still) in [("", true), ("box-shadow: 0 0 40px red;", false)] {
        let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", &format!("position: fixed; top: calc(100vh + 10px); left: 0; width: 20px; {look}{fade}"))]);
        page.frame(0.0);
        page.frame(100.0);
        let before = pictures(&page);
        page.frame(200.0);
        assert_eq!(pictures(&page) == before, still, "{look}");
    }
}
