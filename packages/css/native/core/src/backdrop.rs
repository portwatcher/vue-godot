//! Pictures of `background-image` that come from an address. The host loads them, and keeps each one while a box shows it.

use crate::background::{LayerSize, Layers};
use crate::dom::{NodeId, NONE};
use crate::engine::{flag, Engine};
use crate::input::quoted;
use std::collections::{HashMap, VecDeque};
use std::rc::Rc;

/// The host has one table for these and for the pictures of the nodes, whose numbers never get this large.
const FIRST: u32 = 1 << 31;

struct Backdrop {
    id: u32,
    size: Option<[f32; 2]>,
    /// The box that it has to fill, in texels. Infinite for the full size of the picture.
    room: [f32; 2],
    users: Vec<NodeId>,
}

#[derive(Default)]
pub struct Backdrops {
    known: HashMap<Rc<str>, Backdrop>,
    last: u32,
    news: VecDeque<String>,
}

impl Backdrops {
    pub fn find(&self, url: &str) -> Option<(u32, [f32; 2])> {
        self.known.get(url).and_then(|b| b.size.map(|size| (b.id, size)))
    }

    /// What the host has to do next, as JSON: load the picture at `url`, or forget it when there is no `url`.
    pub fn next(&mut self) -> Option<String> {
        self.news.pop_front()
    }
}

impl Engine {
    pub(crate) fn ask_for_backdrops(&mut self, node: NodeId, layers: &Layers, size: [f32; 2]) {
        for (url, wanted) in layers.files() {
            let room = match wanted {
                LayerSize::Cover | LayerSize::Contain => size.map(|v| v * self.pixel_ratio),
                _ => [f32::INFINITY; 2],
            };
            let Backdrops { known, last, news } = &mut self.backdrops;
            let backdrop = known.entry(url.clone()).or_insert_with(|| {
                *last += 1;
                Backdrop { id: FIRST | *last, size: None, room: [0.0; 2], users: Vec::new() }
            });
            if !backdrop.users.contains(&node) {
                backdrop.users.push(node);
            }
            // A little larger is no reason to load it again.
            if (0..2).any(|i| room[i] > backdrop.room[i] * 1.1) {
                backdrop.room = std::array::from_fn(|i| room[i].max(backdrop.room[i]));
                let side = |v: f32| if v.is_finite() { v.ceil() } else { 0.0 };
                let [width, height] = backdrop.room.map(side);
                news.push_back(format!("{{\"id\":{},\"url\":{},\"width\":{width},\"height\":{height}}}", backdrop.id, quoted(url)));
            }
        }
    }

    /// The host has the picture now. Returns whether a box still wants it.
    pub fn set_backdrop(&mut self, id: u32, size: [f32; 2]) -> bool {
        let Some(backdrop) = self.backdrops.known.values_mut().find(|b| b.id == id) else { return false };
        if size.iter().any(|v| *v <= 0.0) {
            return false;
        }
        backdrop.size = Some(size);
        for node in backdrop.users.clone() {
            self.redraw(node);
        }
        true
    }

    /// Forgets the pictures that no box shows any more.
    pub(crate) fn drop_backdrops(&mut self) {
        let Backdrops { known, news, .. } = &mut self.backdrops;
        let nodes = &self.nodes;
        known.retain(|url, backdrop| {
            backdrop.users.retain(|node| {
                let slot = &nodes[*node as usize];
                let is_there = slot.flags & flag::LIVE != 0 && (slot.layout.is_some() || slot.box_parent != NONE);
                is_there && slot.style.layers.as_deref().is_some_and(|l| l.files().any(|(u, _)| u == url))
            });
            if backdrop.users.is_empty() {
                news.push_back(format!("{{\"id\":{},\"url\":null}}", backdrop.id));
            }
            !backdrop.users.is_empty()
        });
    }
}
