//! Tells when an element comes into view or leaves it, for `IntersectionObserver`. A script would have to ask for the boxes
//! of all targets after each change of the page. Here a target costs nothing until the content went far enough to change
//! something for it, and the script runs only when something did change.

use crate::dom::{NodeId, NONE};
use crate::engine::{is_gone, Engine};
use crate::input::Act;
use std::fmt::Write;

/// How far a target reaches into its root.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Reach {
    /// 0 outside of the root, else 1 more than the thresholds that are reached.
    level: u32,
    /// The part of the target that is inside.
    ratio: f32,
    /// So far the content can go until the level changes.
    free: f32,
}

/// The box that the target is compared with.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Root {
    Viewport,
    Node(NodeId),
}

/// One target of one observer.
pub struct Sight {
    /// The name that the caller gave it.
    key: u32,
    /// `NONE` when it left the document. The caller hears of that once.
    node: NodeId,
    root: Root,
    margins: Margins,
    thresholds: Vec<f32>,
    /// What the caller knows.
    level: u32,
    /// Until the content went this far, the level stays the same.
    due: f64,
}

/// How much is added above, right of, below and left of the root: pixels, and parts of its size.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Margins {
    pub pixels: [f32; 4],
    pub parts: [f32; 4],
}

#[derive(Default)]
pub struct Sights {
    list: Vec<Sight>,
    /// How far the content went since the last look at everything. Infinite when something else than a scroll moved it.
    way: f64,
    /// The smallest `due`.
    due: f64,
    /// Something moved or began since the last look.
    woken: bool,
}

impl Sights {
    pub fn is_empty(&self) -> bool {
        self.list.is_empty()
    }
    /// Something moved, and nobody knows how far.
    pub fn stir(&mut self) {
        self.way = f64::INFINITY;
        self.woken = true;
    }
    /// A scroll moved everything by this much at most.
    pub fn go(&mut self, distance: f32) {
        // A transform without an end has none.
        self.way += if distance.is_nan() { f64::INFINITY } else { f64::from(distance) };
        self.woken = true;
    }
}

impl Engine {
    /// Watches a node. `level` is the last one that the caller knows, `u32::MAX` for none. Without a root (0) it is the viewport.
    pub fn watch(&mut self, key: u32, target: u32, root: u32, level: u32, margins: Margins, thresholds: Vec<f32>) {
        self.unwatch(key);
        let node = self.node_of(target);
        let root = if root == 0 { Root::Viewport } else { Root::Node(self.node_of(root)) };
        self.sights.list.push(Sight { key, node, root, margins, thresholds, level, due: 0.0 });
        self.sights.due = 0.0;
        self.sights.woken = true;
    }

    pub fn unwatch(&mut self, key: u32) {
        self.sights.list.retain(|s| s.key != key);
    }

    /// The slots of nodes that are gone belong to other nodes soon.
    pub fn forget_sights(&mut self) {
        let nodes = &self.nodes;
        for sight in &mut self.sights.list {
            let gone = is_gone(nodes, sight.node);
            if gone {
                sight.node = NONE;
            }
            if let Root::Node(root) = &mut sight.root {
                if is_gone(nodes, *root) {
                    *root = NONE;
                }
            }
            if gone {
                (self.sights.way, self.sights.woken) = (f64::INFINITY, true);
            }
        }
    }

    /// Once in a frame, after everything moved. The event names all targets with another level than before.
    pub fn look(&mut self) {
        if self.sights.is_empty() {
            return;
        }
        self.update();
        if !std::mem::take(&mut self.sights.woken) || self.sights.way < self.sights.due {
            return;
        }
        // An endless way reaches every target, and the count starts again.
        let reached = self.sights.way;
        let way = if reached.is_finite() { reached } else { 0.0 };
        let mut list = std::mem::take(&mut self.sights.list);
        let mut roots: Vec<(Root, Option<[f32; 4]>)> = Vec::new();
        let mut found = String::new();
        for sight in list.iter_mut().filter(|s| s.due <= reached) {
            let root = match roots.iter().find(|(root, _)| *root == sight.root) {
                Some((_, rect)) => *rect,
                None => {
                    let rect = match sight.root {
                        Root::Viewport => Some([0.0, 0.0, self.env.width, self.env.height]),
                        Root::Node(node) => self.rect(node),
                    };
                    roots.push((sight.root, rect));
                    rect
                }
            };
            self.stats.looked += 1;
            let bounds = root.map(|r| sight.margins.around(r));
            let rect = self.rect(sight.node);
            let reach = reach(rect, bounds, &sight.thresholds);
            sight.due = way + f64::from(reach.free);
            if reach.level == sight.level {
                continue;
            }
            sight.level = reach.level;
            let ([x, y, w, h], [rx, ry, rw, rh]) = (rect.unwrap_or([0.0; 4]), bounds.unwrap_or([0.0; 4]));
            let comma = if found.is_empty() { "" } else { "," };
            let _ = write!(found, "{comma}[{},{},{},{x},{y},{w},{h},{rx},{ry},{rw},{rh}]", sight.key, reach.level, reach.ratio);
        }
        list.retain(|s| s.node != NONE);
        self.sights.way = way;
        self.sights.due = list.iter().map(|s| s.due).fold(f64::INFINITY, f64::min);
        self.sights.list = list;
        if !found.is_empty() {
            self.push_event("intersection", self.public(self.root), &format!("\"found\":[{found}]"), Act::None);
        }
    }
}

impl Margins {
    fn around(&self, [x, y, width, height]: [f32; 4]) -> [f32; 4] {
        let side = |index: usize, size: f32| self.pixels[index] + self.parts[index] * size;
        let (top, right, bottom, left) = (side(0, height), side(1, width), side(2, height), side(3, width));
        [x - left, y - top, width + left + right, height + top + bottom]
    }
}

/// Compares with the root only. A scroll container between target and root does not clip.
fn reach(rect: Option<[f32; 4]>, bounds: Option<[f32; 4]>, thresholds: &[f32]) -> Reach {
    let (Some([left, top, width, height]), Some([x, y, w, h])) = (rect, bounds) else {
        // A scroll cannot give a box to an element that has none.
        return Reach { level: 0, ratio: 0.0, free: f32::INFINITY };
    };
    let across = (left + width).min(x + w) - left.max(x);
    let down = (top + height).min(y + h) - top.max(y);
    if across < 0.0 || down < 0.0 {
        // Both gaps have to close.
        return Reach { level: 0, ratio: 0.0, free: spare((-across).max(0.0) + (-down).max(0.0)) };
    }
    let area = width * height;
    let ratio = if area > 0.0 { across * down / area } else { 1.0 };
    let level = 1 + thresholds.iter().filter(|t| ratio >= **t).count() as u32;
    // Without other thresholds, nothing changes until it is out on one side.
    let plain = thresholds.iter().all(|t| *t == 0.0);
    let edge = (left + width - x).min(x + w - left).min(top + height - y).min(y + h - top);
    Reach { level, ratio, free: if plain { spare(edge) } else { 0.0 } }
}

/// A pixel for the rounding of the numbers.
fn spare(way: f32) -> f32 {
    (way - 1.0).max(0.0)
}
