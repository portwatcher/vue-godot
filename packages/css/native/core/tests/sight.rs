//! What an `IntersectionObserver` hears of its targets.

mod common;

use common::Page;
use vuegodot_css_core::ffi::{vgcss_apply, vgcss_scroll_to};
use vuegodot_css_core::sight::Margins;

const NEVER: u32 = u32::MAX;

/// What came into view or left it: key, level and part, and the boxes of target and root.
type Found = (u32, u32, f32, [f32; 4], [f32; 4]);

impl Page {
    fn look(&mut self) -> Vec<Found> {
        self.look_at(0.0)
    }
    fn look_at(&mut self, now: f64) -> Vec<Found> {
        self.engine.frame(now);
        let mut out = Vec::new();
        while let Some(json) = self.engine.next_event() {
            self.engine.answer(false);
            let Some((_, list)) = json.split_once("\"found\":[") else { continue };
            for entry in list.trim_end_matches("]}").split("],") {
                let n: Vec<f32> = entry.trim_matches(['[', ']']).split(',').map(|n| n.parse().unwrap()).collect();
                out.push((n[0] as u32, n[1] as u32, n[2], [n[3], n[4], n[5], n[6]], [n[7], n[8], n[9], n[10]]));
            }
        }
        out
    }
    fn levels(&mut self) -> Vec<(u32, u32)> {
        self.look().into_iter().map(|(key, level, ..)| (key, level)).collect()
    }
    fn watch(&mut self, key: u32, target: u32, root: u32, thresholds: &[f32]) {
        self.engine.watch(key, target, root, NEVER, Margins::default(), thresholds.to_vec());
    }
    fn scroll(&mut self, top: f32) {
        unsafe { vgcss_scroll_to(&mut self.engine, 2, f32::NAN, top, 1) };
    }
}

/// A box of 100 by 100 that scrolls, with ten rows of 50.
fn rows() -> Page {
    let mut nodes = vec![(1, 0, "div", "", ""), (2, 1, "div", "", "height: 100px; width: 100px; overflow: auto")];
    nodes.extend((10..20).map(|id| (id, 2, "div", "", "height: 50px")));
    let mut page = Page::new(&nodes);
    page.engine.listen(1, "intersection", true);
    page
}

#[test]
fn the_first_look_tells_all_and_the_next_ones_what_changed() {
    let mut page = rows();
    for id in 10..20 {
        page.watch(id, id, 2, &[0.0]);
    }
    // The third row touches the edge, which counts as in Chrome.
    let first = page.look();
    assert_eq!(first.iter().map(|f| f.1).collect::<Vec<_>>(), [2, 2, 2, 0, 0, 0, 0, 0, 0, 0]);
    assert_eq!(first[1], (11, 2, 1.0, [0.0, 50.0, 100.0, 50.0], [0.0, 0.0, 100.0, 100.0]));
    assert_eq!(page.look(), []);
    page.scroll(20.0);
    assert_eq!(page.levels(), []);
    page.scroll(60.0);
    assert_eq!(page.levels(), [(10, 0), (13, 2)]);
    for top in (60..=400).step_by(7) {
        page.scroll(top as f32);
        page.look();
    }
    page.scroll(400.0);
    page.look();
    page.scroll(0.0);
    let mut back = page.levels();
    back.sort();
    assert_eq!(back, [(10, 2), (11, 2), (12, 2), (17, 0), (18, 0), (19, 0)]);
}

#[test]
fn small_steps_miss_nothing() {
    let mut page = rows();
    for id in 10..20 {
        page.watch(id, id, 2, &[0.0]);
    }
    let mut known = [0; 10];
    let mut top = 0.0;
    for step in 0..300 {
        for (key, level) in page.levels() {
            known[key as usize - 10] = level;
        }
        for (index, level) in known.iter().enumerate() {
            let y = index as f32 * 50.0 - top;
            assert_eq!(*level > 0, y <= 100.0 && y + 50.0 >= 0.0, "row {index} at {y} in step {step}");
        }
        top = ((step * 37) % 400) as f32 / if step % 3 == 0 { 1.0 } else { 7.0 };
        page.scroll(top);
    }
}

#[test]
fn thresholds_margins_and_the_viewport() {
    let mut page = rows();
    page.watch(1, 12, 2, &[0.0, 0.5, 1.0]);
    let margins = Margins { pixels: [0.0, 0.0, 60.0, 0.0], parts: [0.0; 4] };
    page.engine.watch(2, 13, 2, NEVER, margins, vec![0.0]);
    let parts = Margins { pixels: [0.0; 4], parts: [0.0, 0.0, 1.5, 0.0] };
    page.engine.watch(3, 14, 2, NEVER, parts, vec![0.0]);
    page.watch(4, 2, 0, &[0.0]);
    let first = page.look();
    assert_eq!(first.iter().map(|f| (f.0, f.1)).collect::<Vec<_>>(), [(1, 2), (2, 2), (3, 2), (4, 2)]);
    assert_eq!(first[1].4, [0.0, 0.0, 100.0, 160.0]);
    assert_eq!(first[2].4, [0.0, 0.0, 100.0, 250.0]);
    let env = &page.engine.env;
    assert_eq!(first[3].4, [0.0, 0.0, env.width, env.height]);
    page.scroll(24.0);
    assert_eq!(page.levels(), []);
    page.scroll(26.0);
    assert_eq!(page.levels(), [(1, 3)]);
    page.scroll(50.0);
    assert_eq!(page.levels(), [(1, 4)]);
}

#[test]
fn a_change_of_the_page_counts_like_a_scroll() {
    let mut page = rows();
    page.watch(1, 19, 2, &[0.0]);
    assert_eq!(page.levels(), [(1, 0)]);
    page.engine.set_attribute(19, "style", Some("height: 50px; transform: translateY(-400px)"));
    assert_eq!(page.levels(), [(1, 2)]);
    page.engine.set_attribute(19, "style", Some("display: none"));
    assert_eq!(page.look(), [(1, 0, 0.0, [0.0; 4], [0.0, 0.0, 100.0, 100.0])]);
    page.engine.set_attribute(2, "style", Some("height: 1000px; width: 100px"));
    page.engine.set_attribute(19, "style", Some("height: 50px"));
    assert_eq!(page.levels(), [(1, 2)]);
}

#[test]
fn a_target_that_goes_is_told_once_and_its_number_is_free() {
    let mut page = rows();
    page.watch(1, 10, 0, &[0.0]);
    page.watch(2, 11, 2, &[0.0]);
    page.watch(3, 12, 0, &[0.0]);
    assert_eq!(page.levels().len(), 3);
    page.engine.remove(10);
    // Takes the place and the number of the old one.
    page.engine.create_element(10, "div");
    page.engine.insert(10, 2, 11);
    page.engine.unwatch(3);
    assert_eq!(page.levels(), [(1, 0)]);
    page.engine.remove(12);
    assert_eq!(page.levels(), []);
    // The caller knows it from before, so only a change counts.
    page.engine.watch(1, 10, 0, 0, Margins::default(), vec![0.0]);
    assert_eq!(page.levels(), [(1, 2)]);
    page.engine.watch(1, 10, 0, 2, Margins::default(), vec![0.0]);
    assert_eq!(page.levels(), []);
    // Without the root nothing is in view.
    page.engine.insert(11, 1, 0);
    page.engine.remove(2);
    let mut left = page.levels();
    left.sort();
    assert_eq!(left, [(1, 0), (2, 0)]);
}

#[test]
fn a_batch_starts_and_stops_it() {
    let mut page = rows();
    let float = f32::to_bits;
    let none = float(0.0);
    let mut apply = |numbers: &[u32]| {
        let bytes: Vec<u8> = numbers.iter().flat_map(|n| n.to_le_bytes()).collect();
        unsafe { vgcss_apply(&mut page.engine, bytes.as_ptr(), bytes.len(), "".as_ptr(), 0) }
    };
    // A bottom margin of half the viewport, and two thresholds.
    assert_eq!(apply(&[16, 7, 10, 0, NEVER, none, none, none, none, none, none, float(0.5), none, 2, none, float(1.0), 16, 8, 11, 0, NEVER, none, none, none, none, none, none, none, none, 0]), 2);
    assert_eq!(apply(&[17, 8]), 1);
    assert_eq!(apply(&[16, 9, 10, 0]), -1);
    let found = page.look();
    let (width, height) = (page.engine.env.width, page.engine.env.height);
    assert_eq!(found, [(7, 3, 1.0, [0.0, 0.0, 100.0, 50.0], [0.0, 0.0, width, height * 1.5])]);
}

#[test]
fn nothing_is_measured_while_the_page_rests_or_hardly_moves() {
    let mut page = rows();
    for id in 10..20 {
        page.watch(id, id, 0, &[0.0, 0.3]);
    }
    page.look();
    page.engine.stats = Default::default();
    for _ in 0..5 {
        page.look();
    }
    assert_eq!(page.engine.stats.looked, 0);
    page.engine.unwatch(10);
    for id in 10..20 {
        page.watch(id, id, 2, &[0.0]);
    }
    page.look();
    page.engine.stats = Default::default();
    page.scroll(1.0);
    page.look();
    // Only the row that touches the edge, and the ones near it.
    assert!(page.engine.stats.looked <= 2, "{} were measured", page.engine.stats.looked);
}

#[test]
fn a_scaled_scroll_goes_further() {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", "height: 100px; width: 100px; overflow: auto; transform: scale(2)"),
        (3, 2, "div", "", "height: 150px"),
        (4, 2, "div", "", "height: 50px"),
        (5, 2, "div", "", "height: 300px"),
    ]);
    page.engine.listen(1, "intersection", true);
    page.watch(1, 4, 2, &[0.0]);
    assert_eq!(page.levels(), [(1, 0)]);
    // The gap is 100 pixels of the viewport, so 50 of the content.
    page.scroll(45.0);
    assert_eq!(page.levels(), []);
    page.scroll(51.0);
    assert_eq!(page.levels(), [(1, 2)]);
}

#[test]
fn a_transition_brings_targets_in_and_out() {
    let mut page = rows();
    page.engine.set_attribute(11, "style", Some("height: 50px; transition: transform 100ms linear"));
    page.watch(1, 11, 2, &[0.0]);
    assert_eq!(page.levels(), [(1, 2)]);
    page.engine.set_attribute(11, "style", Some("height: 50px; transition: transform 100ms linear; transform: translateY(100px)"));
    assert_eq!(page.look_at(16.0), []);
    let told: Vec<(f64, u32)> = (2..10).map(|n| f64::from(n) * 16.0).flat_map(|now| page.look_at(now).into_iter().map(move |f| (now, f.1))).collect();
    assert_eq!(told.len(), 1, "{told:?}");
    assert_eq!(told[0].1, 0);
    assert!(told[0].0 > 48.0 && told[0].0 <= 96.0, "{told:?}");
}
