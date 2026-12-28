//! Boxes in rows that do not show are drawn after the picture. Whatever happens until then, a row that shows is complete.

mod common;

use common::{Page, Undrawn};
use vuegodot_css_core::engine::Env;

/// A box that scrolls, with rows of 100 px that hold a text, a box with a background and a round picture frame. 10 to 109 are the rows,
/// 1010 to 1109 the texts.
fn list(style: &str) -> Page {
    let rows: Vec<(u32, String)> = (10..110).map(|id| (id, format!("height: 100px; background: rgb({id} 0 0); {style}"))).collect();
    let mut nodes = vec![(1, 0, "div", "", ""), (2, 1, "div", "", "height: 700px; overflow-y: auto"), (3, 2, "div", "", "")];
    for (id, style) in &rows {
        nodes.extend([(*id, 3, "div", "", style.as_str()), (2000 + id, *id, "span", "", ""), (3000 + id, *id, "div", "w-20", "height: 20px; border-radius: 9px; overflow: hidden; background: blue")]);
    }
    let mut page = Page::new(&nodes);
    for (id, _) in &rows {
        page.engine.create_text(1000 + id, &format!("row {id}"));
        page.engine.insert(1000 + id, 2000 + id, 0);
    }
    page
}

/// What is on the screen now is what is there with everything drawn. Then nothing waits.
fn complete(page: &mut Page) {
    let undrawn = page.finish();
    assert_eq!(undrawn, Undrawn::default());
    assert!(!page.engine.has_late_boxes());
}

fn scroll(page: &mut Page, to: f32) {
    let scroller = page.engine.node_of(2);
    page.engine.scroll_to(scroller, [0.0, to]);
}

/// As the hot update during development.
fn new_tables(page: &mut Page, table: &[u8]) {
    page.engine.clear_tables();
    page.engine.draw_late();
    page.engine.load(table, false).unwrap();
}

fn texts(page: &Page) -> usize {
    page.log.borrow().content.values().flatten().filter(|(_, what)| what.starts_with("row ")).count()
}

#[test]
fn the_rows_of_the_first_picture_are_drawn_first() {
    let mut page = list("");
    page.flush();
    // 7 rows show. 3 more are near: 200 px, with the row that only touches the end of them.
    assert_eq!(texts(&page), 10);
    assert!(page.engine.has_late_boxes());
    page.engine.stats = Default::default();
    complete(&mut page);
    assert_eq!(texts(&page), 100);
    // The row, its text and its frame, each once.
    assert_eq!(page.engine.stats.painted, 90 * 3);
    // Once is enough.
    page.engine.stats = Default::default();
    page.engine.draw_late();
    page.flush();
    assert_eq!(page.engine.stats.painted, 0);
    assert!(!page.engine.has_late_boxes());
}

#[test]
fn a_scroll_does_not_wait() {
    for to in [250.0, 5000.0, 9300.0] {
        let mut page = list("");
        page.flush();
        scroll(&mut page, to);
        // The rows of the first picture and those around the new place, but not the rows on the way.
        assert!(texts(&page) <= 10 + 13, "{}", texts(&page));
        complete(&mut page);
        // And back, when everything is there.
        scroll(&mut page, 0.0);
        complete(&mut page);
        assert_eq!(texts(&page), 100);
    }
}

#[test]
fn a_change_before_the_rest_is_drawn() {
    type Step = (&'static str, fn(&mut Page));
    let steps: [Step; 11] = [
        ("the style of a far row", |page| page.engine.set_attribute(60, "style", Some("height: 40px; background: lime"))),
        ("the text of a far row", |page| page.engine.set_text(1060, "row with more words")),
        ("a far row goes", |page| page.engine.remove(60)),
        ("a far row comes to the front", |page| page.engine.insert(60, 3, 10)),
        ("a new row", |page| {
            page.engine.create_element(500, "div");
            page.engine.set_attribute(500, "style", Some("height: 100px; background: lime"));
            page.engine.insert(500, 3, 60);
        }),
        ("the first rows go", |page| (10..60).for_each(|id| page.engine.remove(id))),
        ("the list no longer scrolls", |page| page.engine.set_attribute(2, "style", Some(""))),
        ("a larger window", |page| page.engine.set_env(Env { width: 500.0, height: 9000.0, dark: false, reduced_motion: false, hover: true })),
        ("the list goes", |page| page.engine.remove(3)),
        // Both ask for the rest while there are no rules at all.
        ("new style tables", |page| new_tables(page, include_bytes!("counters.vgcss"))),
        ("the same style tables again", |page| new_tables(page, include_bytes!("cascade.vgcss"))),
    ];
    for (name, step) in steps {
        for scrolls in [false, true] {
            // Changed while the rest waits.
            let mut page = list("");
            page.flush();
            step(&mut page);
            // Now a far row can hold a text that is gone.
            page.engine.draw_late();
            if scrolls {
                scroll(&mut page, 4800.0);
            }
            page.flush();
            complete(&mut page);
            // The same without a wait.
            let mut other = list("");
            other.flush();
            other.finish();
            step(&mut other);
            if scrolls {
                scroll(&mut other, 4800.0);
            }
            other.flush();
            complete(&mut other);
            assert_eq!(page.contents(), other.contents(), "{name}, scrolls: {scrolls}");
        }
    }
}

#[test]
fn a_row_that_moves_in_is_complete() {
    let mut page = list("transition: transform 100ms linear");
    page.flush();
    page.finish();
    page.engine.frame(0.0);
    page.engine.set_attribute(100, "style", Some("height: 100px; background: lime; transition: transform 100ms linear; transform: translateY(-9000px)"));
    page.flush();
    for frame in 1..=10 {
        page.engine.frame(f64::from(frame) * 16.0);
        complete(&mut page);
        page.flush();
        complete(&mut page);
    }
}

#[test]
fn a_change_in_each_frame_does_not_keep_the_rest_away() {
    let mut page = list("");
    page.flush();
    page.engine.set_text(1010, "row with more words");
    // The script was faster. A text has no lines for now, so nothing is drawn, but the next paint does not wait again.
    page.engine.draw_late();
    assert_eq!(texts(&page), 10);
    assert!(page.engine.has_late_boxes());
    page.flush();
    assert_eq!(texts(&page), 100);
    assert!(!page.engine.has_late_boxes());
    // A style is no reason to wait: boxes keep the one they were painted with until the next flush.
    let mut page = list("");
    page.flush();
    page.engine.set_attribute(60, "style", Some("height: 100px; background: lime"));
    page.engine.draw_late();
    assert_eq!(texts(&page), 100);
    page.flush();
    complete(&mut page);
}

#[test]
fn a_list_in_a_row_that_is_hidden_waits_too() {
    let mut nodes = vec![(1, 0, "div", "", ""), (2, 1, "div", "", "height: 700px; overflow-y: auto")];
    let ids: Vec<(u32, u32)> = (1..=20).flat_map(|row| (0..12).map(move |cell| (row, 100 * row + 10 + cell))).collect();
    nodes.extend((1..=20).flat_map(|row| [(100 * row, 2, "div", "", "height: 100px"), (100 * row + 1, 100 * row, "div", "", "height: 90px; width: 300px; overflow: auto; display: flex")]));
    nodes.extend(ids.iter().map(|(row, id)| (*id, 100 * row + 1, "div", "", "flex: none; width: 100px; height: 50px; background: red")));
    let mut page = Page::new(&nodes);
    page.flush();
    let drawn = |page: &Page| ids.iter().filter(|(_, id)| page.log.borrow().boxes_in.contains_key(&page.engine.item_of(page.engine.node_of(*id)))).count();
    // 10 rows, and in each 300 px and 200 more, with the box that touches the end of them.
    assert_eq!(drawn(&page), 10 * 6);
    let inner = page.engine.node_of(1501);
    page.engine.scroll_to(inner, [600.0, 0.0]);
    assert_eq!(drawn(&page), 10 * 6, "the row around it is still hidden");
    scroll(&mut page, 1300.0);
    complete(&mut page);
    assert_eq!(drawn(&page), ids.len());
}

#[test]
fn a_new_paint_of_everything_leaves_nothing_out() {
    let mut page = list("");
    page.flush();
    page.engine.repaint_at_once();
    page.flush();
    assert_eq!(texts(&page), 100);
    assert!(!page.engine.has_late_boxes());
}

#[test]
fn another_density_leaves_out_what_does_not_show() {
    // An app sets the density before its first picture.
    let mut page = list("");
    page.engine.set_screen(2.0, [0.0; 4]);
    page.flush();
    assert_eq!(texts(&page), 10);
    complete(&mut page);
    // Later, everything has to be drawn again. What does not show still has the drawings of the old density until then.
    page.engine.set_screen(3.0, [0.0; 4]);
    page.engine.stats = Default::default();
    page.flush();
    assert!(page.engine.has_late_boxes());
    assert!(page.engine.stats.painted < 50, "{}", page.engine.stats.painted);
    scroll(&mut page, 5000.0);
    complete(&mut page);
}
