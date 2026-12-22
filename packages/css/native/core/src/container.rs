//! Size containers: `container-type`, the `cq*` units and `@container` conditions.
//!
//! Styles below a container depend on its size, which only the layout knows. So the engine lays out with the last known
//! size, and starts again below each container that turns out to have another one.

use crate::dom::{NodeId, NONE};
use crate::engine::{flag, Engine};
use crate::table::{media_matches, MediaEnv};
use crate::value::Units;

/// `container-type`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Containment { Normal, InlineSize, Size }

impl Engine {
    /// The nearest container that `test` accepts. A pseudo element also sees the element that it belongs to.
    fn container_of(&self, node: NodeId, pseudo: u8, test: impl Fn(&Self, NodeId) -> bool) -> NodeId {
        if self.containers.is_empty() {
            return NONE;
        }
        let mut up = if pseudo == 0 { self.nodes[node as usize].parent } else { node };
        while up != NONE {
            if self.nodes[up as usize].style.container != Containment::Normal && test(self, up) {
                return up;
            }
            up = self.nodes[up as usize].parent;
        }
        NONE
    }

    /// What 100cqw and 100cqh are for a node. Without a container they are the viewport.
    pub fn container_size(&self, node: NodeId, pseudo: u8) -> [f32; 2] {
        let measured = |up: NodeId| self.nodes.get(up as usize).and_then(|n| n.measured);
        let wide = measured(self.container_of(node, pseudo, |_, _| true));
        let high = measured(self.container_of(node, pseudo, |e, n| e.nodes[n as usize].style.container == Containment::Size));
        [wide.map_or(self.env.width, |m| m[0]), high.map_or(self.env.height, |m| m[1])]
    }

    pub fn units(&self, em: f32, container: [f32; 2]) -> Units {
        Units { em, rem: self.rem, lh: em * 1.2, vw: self.env.width, vh: self.env.height, cw: container[0], ch: container[1] }
    }

    /// Whether the `@container` rules around a rule hold. `&&` joins nested ones.
    pub fn container_holds(&self, rule: u16, node: NodeId, pseudo: u8) -> bool {
        self.sheet.containers[rule as usize].split("&&").all(|part| {
            let part = part.trim();
            let end = part.find(|c: char| c == '(' || c.is_whitespace()).unwrap_or(part.len());
            let (name, condition) = match &part[..end] {
                "" | "not" | "style" | "scroll-state" => ("", part),
                name => (name, part[end..].trim()),
            };
            if condition.contains("style(") || condition.contains("scroll-state(") {
                return false;
            }
            let both = condition.contains("height") || condition.contains("orientation");
            let found = self.container_of(node, pseudo, |e, n| {
                let style = &e.nodes[n as usize].style;
                let named = name.is_empty() || style.container_name.as_deref().is_some_and(|list| list.split_whitespace().any(|n| n == name));
                named && (!both || style.container == Containment::Size)
            });
            let Some([width, height]) = self.nodes.get(found as usize).and_then(|n| n.measured) else { return false };
            media_matches(condition, &MediaEnv { width, height, dark: self.env.dark, reduced_motion: self.env.reduced_motion, hover: self.env.hover })
        })
    }

    /// Remembers an element that became a container.
    pub fn note_container(&mut self, node: NodeId) {
        if self.nodes[node as usize].style.container != Containment::Normal && !self.containers.contains(&node) {
            self.containers.push(node);
        }
    }

    /// Compares the containers with the sizes that the styles used. Returns whether something has to be styled again.
    pub fn follow_containers(&mut self) -> bool {
        let mut again = false;
        for node in std::mem::take(&mut self.containers) {
            let slot = &self.nodes[node as usize];
            if slot.flags & flag::LIVE == 0 {
                continue;
            }
            if slot.style.container == Containment::Normal {
                if self.nodes[node as usize].measured.take().is_some() {
                    self.mark(node, flag::SUBTREE);
                    again = true;
                }
                continue;
            }
            self.containers.push(node);
            if slot.layout.is_none() {
                continue;
            }
            let [_, _, width, height] = self.content_box(node);
            let old = self.nodes[node as usize].measured;
            let sees_height = slot.style.container == Containment::Size;
            if old.is_some_and(|o| (o[0] - width).abs() < 0.01 && (!sees_height || (o[1] - height).abs() < 0.01)) {
                continue;
            }
            self.nodes[node as usize].measured = Some([width, height]);
            self.mark(node, flag::SUBTREE);
            again = true;
        }
        again
    }
}
