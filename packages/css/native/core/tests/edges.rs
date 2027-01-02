//! What shows when a finger or a throw goes past the end of the content.

mod common;

use common::Page;
use vuegodot_css_core::edges::EdgeEffect;
use vuegodot_css_core::engine::Env;
use vuegodot_css_core::host::ItemState;
use vuegodot_css_core::input::{Modifiers, PointerInput, PointerKind};

const SCROLLER: &str = "height: 400px; width: 100px; border-top: 2px solid; overflow: auto";
const BOX: u32 = 2;

impl Page {
    /// 0 presses, 1 moves and 2 releases, and then comes a frame.
    fn finger(&mut self, phase: u32, y: f32, now: f64) {
        let input = PointerInput { id: 1, kind: PointerKind::Touch, at: [20.0, y], button: if phase == 1 { -1 } else { 0 }, buttons: u32::from(phase != 2), modifiers: Modifiers::default() };
        self.engine.input.now = now;
        match phase {
            0 => self.engine.pointer_down(input),
            1 => self.engine.pointer_move(input),
            _ => self.engine.pointer_up(input),
        }
        self.engine.frame(now);
    }
    fn top(&self) -> f32 {
        self.engine.scroll_of(self.engine.node_of(BOX))[1]
    }
    fn state(&self) -> ItemState {
        let item = self.engine.nodes[self.engine.node_of(BOX) as usize].layout.as_deref().unwrap().item;
        self.log.borrow().states[&item]
    }
    /// Where a point of the content shows in the box.
    fn shown(&self, y: f32) -> f32 {
        let state = self.state();
        y * state.scale[1] - state.scroll[1]
    }
}

fn list(effect: EdgeEffect, style: &str) -> Page {
    let mut page = Page::new(&[(1, 0, "div", "", ""), (BOX, 1, "div", "", &format!("{SCROLLER}; {style}")), (3, 2, "div", "", "height: 1000px")]);
    page.engine.set_edge_effect(effect);
    page.engine.frame(0.0);
    page.flush();
    page
}

/// A finger at the top of the list goes down by 8 pixels, which start the scroll, and by 100 more.
fn pulled(effect: EdgeEffect, style: &str) -> Page {
    let mut page = list(effect, style);
    page.finger(0, 100.0, 0.0);
    page.finger(1, 108.0, 16.0);
    page.finger(1, 208.0, 32.0);
    page
}

#[test]
fn a_pulled_end_stretches_the_content_from_there() {
    let mut page = pulled(EdgeEffect::Stretch, "");
    assert_eq!(page.top(), 0.0);
    let scale = page.state().scale[1];
    assert!(scale > 1.01 && scale < 1.032, "{scale}");
    assert!((page.shown(2.0) - 2.0).abs() < 0.001, "the top stays at the border: {}", page.shown(2.0));
    assert!(page.shown(400.0) > 404.0);
    // The finger takes the pull back before it scrolls.
    page.finger(1, 158.0, 48.0);
    assert!(page.top() == 0.0 && page.state().scale[1] < scale);
    page.finger(1, 88.0, 64.0);
    assert!((page.top() - 20.0).abs() < 0.01, "{}", page.top());
    assert_eq!(page.state().scale, [1.0; 2]);
}

#[test]
fn the_lower_end_stretches_upward() {
    let mut page = list(EdgeEffect::Stretch, "");
    page.engine.scroll_to(page.engine.node_of(BOX), [0.0, 600.0]);
    page.finger(0, 300.0, 0.0);
    page.finger(1, 292.0, 16.0);
    page.finger(1, 192.0, 32.0);
    assert_eq!(page.top(), 600.0);
    assert!((page.shown(1002.0) - 402.0).abs() < 0.01, "{}", page.shown(1002.0));
    assert!(page.shown(602.0) < -2.0, "{}", page.shown(602.0));
}

#[test]
fn a_released_end_goes_back_and_then_nothing_runs() {
    for effect in [EdgeEffect::Stretch, EdgeEffect::Bounce] {
        let mut page = pulled(effect, "");
        // The finger rests: nothing goes back.
        page.engine.frame(48.0);
        page.finger(1, 208.0, 64.0);
        let held = page.state();
        page.engine.frame(300.0);
        assert_eq!(page.state(), held);
        page.finger(2, 208.0, 316.0);
        let way: Vec<f32> = (1..60).map(|i| {
            page.engine.frame(316.0 + 16.0 * f64::from(i));
            page.shown(402.0) - 402.0
        }).collect();
        assert!(way[0] > 0.0 && way.windows(2).all(|w| w[1] <= w[0]), "{effect:?} {way:?}");
        assert_eq!(way[40], 0.0, "{effect:?} {way:?}");
        assert!(page.engine.scroll.edges.is_empty());
    }
}

#[test]
fn a_list_that_bounces_follows_the_finger_less_and_less() {
    let page = pulled(EdgeEffect::Bounce, "");
    assert_eq!((page.top(), page.state().scale), (0.0, [1.0; 2]));
    let near = page.shown(2.0) - 2.0;
    assert!(near > 40.0 && near < 55.0, "{near}");
}

#[test]
fn a_throw_into_the_end_shows_there() {
    for (effect, least) in [(EdgeEffect::Stretch, 4.0), (EdgeEffect::Bounce, 20.0), (EdgeEffect::None, 0.0)] {
        let mut page = list(effect, "");
        page.engine.fling(page.engine.node_of(BOX), [0.0, 4000.0], 0.0, false);
        let most = (1..100).map(|i| {
            page.engine.frame(16.0 * f64::from(i));
            602.0 - page.shown(602.0) - page.top()
        }).fold(0.0, f32::max);
        // The place of the content is a whole pixel.
        assert!(if least == 0.0 { most <= 0.5 } else { most > least }, "{effect:?} {most}");
        assert_eq!(page.top(), 600.0);
        assert!(page.engine.scroll.edges.is_empty());
    }
}

#[test]
fn a_style_or_a_user_can_turn_it_off() {
    assert_eq!(pulled(EdgeEffect::Stretch, "overscroll-behavior: none").state().scale, [1.0; 2]);
    assert!(pulled(EdgeEffect::Stretch, "overscroll-behavior: contain").state().scale[1] > 1.0);
    assert_eq!(pulled(EdgeEffect::None, "").state().scale, [1.0; 2]);
    let mut page = list(EdgeEffect::Stretch, "");
    page.engine.set_env(Env { width: 400.0, height: 800.0, dark: false, reduced_motion: true, hover: false });
    page.finger(0, 100.0, 16.0);
    page.finger(1, 250.0, 32.0);
    assert_eq!(page.state().scale, [1.0; 2]);
}

/// A box with a `z-index` in the list is drawn outside of it, and has to go along.
#[test]
fn a_lifted_box_stretches_with_the_list() {
    let mut page = Page::new(&[
        (1, 0, "div", "", ""),
        (BOX, 1, "div", "", SCROLLER),
        (3, 2, "div", "", "height: 300px"),
        (4, 2, "div", "", "position: relative; z-index: 1; height: 20px; width: 20px; background: red"),
        (5, 2, "div", "", "height: 1000px"),
    ]);
    page.engine.set_edge_effect(EdgeEffect::Stretch);
    page.engine.frame(0.0);
    page.flush();
    page.finger(0, 100.0, 0.0);
    page.finger(1, 108.0, 16.0);
    page.finger(1, 208.0, 32.0);
    let list = page.state();
    let log = page.log.borrow();
    let moved: Vec<_> = log.states.values().filter(|s| s.scale[1] > 1.0).collect();
    assert_eq!(moved.len(), 2, "{moved:?}");
    assert!(moved.iter().all(|s| s.scale == list.scale && (s.scroll[1] - list.scroll[1]).abs() < 0.001), "{moved:?}");
}
