//! What content does when a finger or a throw goes past its end. Android stretches it from that end, iOS moves it away and
//! lets it spring back. Only the picture changes: scroll positions and rectangles stay as they are.

use crate::dom::NodeId;
use crate::engine::{is_gone, Engine};
use crate::paint::borders;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum EdgeEffect {
    /// The content stops.
    #[default]
    None,
    Stretch,
    Bounce,
}

/// A box that shows more or less than its content, for each axis.
#[derive(Debug, Clone, Copy)]
pub struct Edge {
    pub node: NodeId,
    /// The way of the finger past the end, in pixels. Below zero past the start.
    pull: [f32; 2],
    /// Pixels each second, without a finger.
    speed: [f32; 2],
    held: bool,
    /// The frame that showed it last, in the time of `Pace`.
    shown: Option<f64>,
}

/// The stretch of Android's `EdgeEffect`: a part that grows with the way, and one that is soon at its most.
const STRETCH: f32 = 0.016;
const SOON: f32 = 0.33;
/// How much of a throw into the end gets into the stretch.
const IMPACT: f32 = 13.0;
/// The springs: turns of the phase each second, and how much they lose.
const STRETCH_SPRING: (f64, f64) = (24.657, 0.98);
const BOUNCE_SPRING: (f64, f64) = (13.0, 1.0);
/// The resistance of a list on iOS.
const RUBBER: f32 = 0.55;
/// Pixels, and pixels each second, below which nothing more shows.
const REST: (f64, f64) = (0.5, 20.0);

/// Place and speed of a spring after `time` seconds.
fn spring(at: f64, speed: f64, time: f64, (frequency, damping): (f64, f64)) -> (f64, f64) {
    let fall = (-damping * frequency * time).exp();
    let turn = frequency * (1.0 - damping * damping).max(0.0).sqrt();
    let drive = speed + damping * frequency * at;
    let (sine, cosine) = if turn > 0.0 { ((turn * time).sin() / turn, (turn * time).cos()) } else { (time, 1.0) };
    let next = fall * (at * cosine + drive * sine);
    (next, fall * (drive * cosine - turn * turn * at * sine) - damping * frequency * next)
}

impl Engine {
    pub fn set_edge_effect(&mut self, effect: EdgeEffect) {
        self.scroll.edge_effect = effect;
    }

    fn edge(&mut self, node: NodeId) -> &mut Edge {
        let edges = &mut self.scroll.edges;
        let index = edges.iter().position(|e| e.node == node).unwrap_or_else(|| {
            edges.push(Edge { node, pull: [0.0; 2], speed: [0.0; 2], held: false, shown: None });
            edges.len() - 1
        });
        &mut edges[index]
    }

    /// The scale of the content, and what it moves by after that. `scroll` is the position without an effect.
    pub(crate) fn edge_view(&self, node: NodeId, scroll: [f32; 2]) -> ([f32; 2], [f32; 2]) {
        let Some(edge) = self.scroll.edges.iter().find(|e| e.node == node) else { return ([1.0; 2], scroll) };
        let (port, [top, _, _, left]) = (self.port(node), borders(&self.nodes[node as usize].style));
        let (mut scale, mut shift) = ([1.0; 2], scroll);
        for i in 0..2 {
            let (pull, size) = (edge.pull[i], port[i].max(1.0));
            let part = (pull.abs() / size).min(1.0);
            match self.scroll.edge_effect {
                EdgeEffect::None => {}
                EdgeEffect::Bounce => shift[i] += pull.signum() * size * (1.0 - 1.0 / (pull.abs() * RUBBER / size + 1.0)),
                EdgeEffect::Stretch => {
                    scale[i] = 1.0 + STRETCH * (part + 1.0 - (-part * std::f32::consts::E / SOON).exp());
                    // The end that is pulled stays where it is.
                    let end = [left, top][i] + if pull > 0.0 { size } else { 0.0 };
                    shift[i] = scale[i] * scroll[i] + end * (scale[i] - 1.0);
                }
            }
        }
        (scale, shift)
    }

    /// A finger moves the content by `delta`. What takes back a pull does not scroll. Returns the rest.
    pub(crate) fn give_back_pull(&mut self, node: NodeId, delta: [f32; 2]) -> [f32; 2] {
        if !self.scroll.edges.iter().any(|e| e.node == node) {
            return delta;
        }
        let edge = self.edge(node);
        edge.held = true;
        edge.speed = [0.0; 2];
        let rest = std::array::from_fn(|i| {
            let back = if delta[i] * edge.pull[i] < 0.0 { delta[i].abs().min(edge.pull[i].abs()).copysign(delta[i]) } else { 0.0 };
            edge.pull[i] += back;
            delta[i] - back
        });
        self.show_edge(node);
        rest
    }

    /// The finger went on by `way` after the content was at its end.
    pub(crate) fn pull_edge(&mut self, node: NodeId, way: [f32; 2]) {
        let plain = self.nodes[node as usize].style.plain_edge;
        let way: [f32; 2] = std::array::from_fn(|i| if plain[i] || way[i].abs() < 0.01 { 0.0 } else { way[i] });
        if way == [0.0; 2] || self.scroll.edge_effect == EdgeEffect::None || self.env.reduced_motion {
            return;
        }
        let edge = self.edge(node);
        edge.held = true;
        edge.speed = [0.0; 2];
        for (pull, way) in edge.pull.iter_mut().zip(way) {
            *pull += way;
        }
        self.show_edge(node);
    }

    /// The finger went up. Returns the part of its speed that still throws the content: not what goes further past the end.
    pub(crate) fn let_go_of_edge(&mut self, node: NodeId, velocity: [f32; 2]) -> [f32; 2] {
        let Some(edge) = self.scroll.edges.iter_mut().find(|e| e.node == node) else { return velocity };
        edge.held = false;
        edge.shown = None;
        std::array::from_fn(|i| if velocity[i] * edge.pull[i] > 0.0 { 0.0 } else { velocity[i] })
    }

    /// A throw came to the end of the content with this speed on one axis, in pixels each second.
    pub(crate) fn hit_edge(&mut self, node: NodeId, axis: usize, speed: f32) {
        let factor = match self.scroll.edge_effect {
            EdgeEffect::None => return,
            EdgeEffect::Stretch => IMPACT,
            EdgeEffect::Bounce => 1.0,
        };
        if self.nodes[node as usize].style.plain_edge[axis] || self.env.reduced_motion {
            return;
        }
        let edge = self.edge(node);
        if !edge.held {
            edge.speed[axis] = speed * factor;
        }
    }

    /// One frame of the springs.
    pub(crate) fn advance_edges(&mut self, now: f64) {
        if self.scroll.edges.is_empty() {
            return;
        }
        let law = if self.scroll.edge_effect == EdgeEffect::Bounce { BOUNCE_SPRING } else { STRETCH_SPRING };
        let mut changed = Vec::new();
        for edge in self.scroll.edges.iter_mut().filter(|e| !e.held) {
            let time = (now - edge.shown.replace(now).unwrap_or(now)).max(0.0) / 1000.0;
            for i in 0..2 {
                let (pull, speed) = spring(f64::from(edge.pull[i]), f64::from(edge.speed[i]), time, law);
                let rests = pull.abs() < REST.0 && speed.abs() < REST.1;
                // It comes back to the end and never goes past it.
                let turned = pull * f64::from(edge.pull[i]) < 0.0;
                (edge.pull[i], edge.speed[i]) = if rests || turned { (0.0, 0.0) } else { (pull as f32, speed as f32) };
            }
            changed.push(edge.node);
        }
        for node in changed {
            self.show_edge(node);
        }
        self.scroll.edges.retain(|e| e.held || e.pull != [0.0; 2] || e.speed != [0.0; 2]);
    }

    fn show_edge(&mut self, node: NodeId) {
        if self.nodes[node as usize].layout.is_none() {
            return;
        }
        self.refresh_item(node);
        for index in 0..self.scroll.sleeved.len() {
            self.refresh_sleeve(self.scroll.sleeved[index]);
        }
    }

    pub(crate) fn forget_edges(&mut self) {
        let nodes = &self.nodes;
        self.scroll.edges.retain(|e| !is_gone(nodes, e.node));
    }
}
