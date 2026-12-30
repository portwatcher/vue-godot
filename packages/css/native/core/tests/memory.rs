//! Memory has to come back after a page goes. The only test of this program, because it counts the bytes of the process.

mod common;

use common::Page;
use vuegodot_css_core::heap;

/// Mounts 200 elements with classes and changing `calc()` values, runs them for some frames, and takes them out.
fn visit(page: &mut Page, classes: &[&str], next: &mut u32, round: usize) {
    let first = *next;
    page.engine.create_element(first, "div");
    for index in 1..200u32 {
        let id = first + index;
        page.engine.create_element(id, ["div", "span", "input", "button", "svg"][index as usize % 5]);
        page.engine.set_attribute(id, "class", Some(classes[index as usize % classes.len()]));
        page.engine.insert(id, if index % 7 == 0 { first } else { first + index / 7 }, 0);
        page.engine.create_text(first + 200 + index, "some words");
        page.engine.insert(first + 200 + index, id, 0);
    }
    page.engine.insert(first, 1, 0);
    for time in 0..4 {
        let style = format!("width: calc(50% - {}px); transition: all 50ms; overflow: scroll", round * 4 + time);
        page.engine.set_attribute(first + 3, "style", Some(&style));
        page.engine.frame((round * 1000 + time * 16) as f64);
        page.flush();
        while page.engine.next_event().is_some() {
            page.engine.answer(false);
        }
        // The surface takes these every frame too. Nobody else empties the queue.
        while page.engine.backdrops.next().is_some() {}
    }
    page.engine.remove(first);
    page.flush();
    // What the surface does in the frames after it, a part each time.
    while page.engine.sweep(64) > 0 {}
    // The renderer gives numbers back, so the same ones come again.
    *next = 2;
}

#[test]
fn visits_do_not_add_up() {
    let mut page = Page::new(&[(1, 0, "div", "", "")]);
    page.engine.load(include_bytes!("ua.vgcss"), true).unwrap();
    page.engine.load(include_bytes!("app.vgcss"), false).unwrap();
    let classes: Vec<&str> = include_str!("app.classes.txt").lines().collect();
    let mut next = 2;
    let mut most = [0usize; 2];
    for round in 0..240 {
        visit(&mut page, &classes, &mut next, round);
        // The high mark of the first and of the second half: tables grow in steps and are swept from time to time.
        let half = round / 120;
        most[half] = most[half].max(heap::live());
        let mut log = page.log.borrow_mut();
        (log.let_go, log.vectors, log.fonts, log.words, log.rects, log.placed, log.shadows, log.inks) = Default::default();
        drop(log);
    }
    assert!(page.engine.nodes.len() < 1500, "{} nodes", page.engine.nodes.len());
    assert!(most[1] < most[0] + 64 * 1024, "{} KB, then {} KB", most[0] / 1024, most[1] / 1024);
    println!("{} KB, then {} KB", most[0] / 1024, most[1] / 1024);
}
