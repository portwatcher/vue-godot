//! Frames while a script runs.

mod common;

use common::Page;
use vuegodot_css_core::ffi::{vgcss_metrics, vgcss_scroll_to};
use vuegodot_css_core::input::{PointerInput, PointerKind};

const SCROLLER: &str = "height: 100px; width: 100px; overflow: auto";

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
    fn style(&mut self, id: u32, style: &str) {
        self.engine.draft = true;
        self.engine.set_attribute(id, "style", Some(style));
    }
    fn top(&self) -> f32 {
        self.engine.scroll_of(self.engine.node_of(2))[1]
    }
    /// `element.scrollTop`, as a script reads and sets it.
    fn read(&mut self) -> f32 {
        let mut numbers = [0.0; 12];
        unsafe { vgcss_metrics(&mut self.engine, 2, numbers.as_mut_ptr()) };
        self.top()
    }
    fn set(&mut self, top: f32) {
        unsafe { vgcss_scroll_to(&mut self.engine, 2, f32::NAN, top, 1) };
    }
    fn left(&self, id: u32) -> f32 {
        self.engine.rect(self.engine.node_of(id)).unwrap()[0]
    }
}

fn thrown() -> Page {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", SCROLLER), (3, 2, "div", "", "height: 9000px"), (4, 3, "div", "", "height: 20px")]);
    page.engine.listen(2, "scroll", true);
    page.frame(0.0);
    page.engine.fling(page.engine.node_of(2), [0.0, 3000.0], 0.0, false);
    page.frame(16.0);
    page.frame(32.0);
    page
}

#[test]
fn a_throw_goes_on_and_its_events_wait() {
    let mut page = thrown();
    let before = page.top();
    page.engine.stats = Default::default();
    page.engine.glide(48.0);
    assert!(page.top() > before);
    assert_eq!((page.engine.stats.painted, page.engine.stats.measured), (0, 0));
    let at = page.top();
    let events = page.frame(64.0);
    assert!(page.top() > at);
    assert_eq!(events.len(), 1, "{events:?}");
}

#[test]
fn a_slide_goes_on_but_a_color_waits() {
    let moved = "position: absolute; left: 0; width: 10px; height: 10px; background: blue; transform: translateX(100px); transition: all 100ms linear";
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (2, 1, "div", "", "position: absolute; left: 0; width: 10px; height: 10px; background: blue; transition: all 100ms linear"),
        (3, 1, "div", "", "height: 9px; background: black; transition: all 100ms linear"),
    ]);
    page.frame(0.0);
    page.style(3, "height: 9px; background: white; transition: all 100ms linear");
    page.style(2, moved);
    page.engine.glide(8.0);
    assert_eq!(page.left(2), 0.0, "the script still works on it");
    page.flush();
    page.frame(16.0);
    page.frame(48.0);
    let before = (page.left(2), page.engine.computed(3, "background-color", 0));
    page.engine.glide(64.0);
    assert!(page.left(2) > before.0 && page.left(2) < 100.0);
    assert_eq!(page.engine.computed(3, "background-color", 0), before.1);
    page.frame(80.0);
    assert_ne!(page.engine.computed(3, "background-color", 0), before.1);
    page.frame(200.0);
    assert_eq!(page.left(2), 100.0);
}

#[test]
fn a_changed_document_waits_for_the_script() {
    let mut page = thrown();
    page.style(4, "height: 40px");
    let before = page.top();
    page.engine.glide(48.0);
    page.engine.update();
    page.engine.glide(52.0);
    assert_eq!(page.top(), before);
    page.flush();
    page.engine.glide(60.0);
    assert!(page.top() > before);
}

#[test]
fn a_correction_of_the_script_keeps_what_went_on() {
    let mut page = thrown();
    let read = page.read();
    page.engine.glide(48.0);
    let gone = page.top() - read;
    assert!(gone > 0.0);
    page.set(read + 50.0);
    assert!((page.top() - (read + 50.0 + gone)).abs() < 0.01);
    // It counts only once, and a place that has nothing to do with the last one stays as it is.
    page.set(300.0);
    assert_eq!(page.top(), 300.0);
    page.frame(64.0);
    page.engine.glide(80.0);
    page.set(0.0);
    assert_eq!(page.top(), 0.0);
}

#[test]
fn a_finger_drags_on_and_its_press_shows() {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (2, 1, "div", "", SCROLLER), (3, 2, "div", "", "height: 9000px")]);
    page.frame(0.0);
    let touch = |y: f32| PointerInput { id: 2, kind: PointerKind::Touch, at: [50.0, y], button: 0, buttons: 1, modifiers: Default::default() };
    page.engine.pointer_down(touch(90.0));
    page.engine.glide(16.0);
    assert!(!page.engine.paint_dirty && !page.engine.layout_dirty);
    page.engine.pointer_move(touch(60.0));
    let first = page.top();
    page.engine.glide(32.0);
    page.engine.pointer_move(touch(40.0));
    page.engine.glide(48.0);
    assert!(first > 0.0);
    assert_eq!(page.top(), first + 20.0);
}
