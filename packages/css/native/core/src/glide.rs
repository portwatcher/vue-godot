//! Frames while a script runs. Scripts and drawing share a thread, so a script that takes long would stop everything that
//! moves by itself. What needs neither a style nor a layout can go on: a throw, a smooth scroll, the finger on a list, and a
//! transition of a transform or an opacity. Browsers do that in a thread of their own.

use crate::dom::{NodeId, NONE};
use crate::engine::Engine;

impl Engine {
    /// Moves everything that can go on without the script to the time `now`. The events wait for the next frame.
    pub fn glide(&mut self, now: f64) {
        if self.root == NONE || self.draft {
            return;
        }
        // Also for a finger that moved something before this.
        self.scroll.glided = true;
        self.input.now = now;
        // An animation can last forever, so it is no reason for more pictures.
        if !self.scroll.motions.is_empty() || !self.scroll.edges.is_empty() || self.slides() {
            let shown = self.scroll.pace.next(now);
            self.advance_scrolls(shown);
            self.advance_light_motions(now);
        }
        // What the last frame or the finger changed, such as a color or `:active`.
        self.update();
        self.paint();
    }

    /// The script reads a scroll position, maybe to set another one from it.
    pub fn note_read(&mut self, node: NodeId) {
        let at = self.scroll_of(node);
        self.scroll.read.retain(|(n, _)| *n != node);
        self.scroll.read.push((node, at));
    }

    /// How far the content went on after the script read where it is. What the script makes of that position has to go on by
    /// the same way.
    pub fn glided_since_read(&mut self, node: NodeId) -> [f32; 2] {
        let Some(index) = self.scroll.read.iter().position(|(n, _)| *n == node) else { return [0.0; 2] };
        let (_, read) = self.scroll.read.swap_remove(index);
        let at = self.scroll_of(node);
        if self.scroll.glided { std::array::from_fn(|i| at[i] - read[i]) } else { [0.0; 2] }
    }

    /// A frame begins: the script reads everything anew.
    pub fn forget_glide(&mut self) {
        self.scroll.read.clear();
        self.scroll.glided = false;
    }
}
