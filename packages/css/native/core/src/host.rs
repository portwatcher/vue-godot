//! What the engine needs from the host (Godot, or the test double).

use crate::value::Rgba;

pub struct Run<'a> {
    /// Empty for an inline object, which has `width` instead.
    pub text: &'a str,
    pub font: u32,
    pub size: f32,
    pub letter_spacing: f32,
    pub width: f32,
}

/// A part of one line that belongs to one run.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
#[repr(C)]
pub struct Seg {
    pub line: u32,
    pub run: u32,
    /// Offset from the start of the line.
    pub x: f32,
    pub width: f32,
    /// Host handle for `draw_text`; 0 while only measuring.
    pub handle: u32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
#[repr(C)]
pub struct BoxPaint {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    pub radius: [f32; 4],
    pub fill: Rgba,
    pub border: [f32; 4],
    pub border_color: [Rgba; 4],
    /// Blur and spread of an outer shadow; a plain box has both at zero.
    pub blur: f32,
    pub spread: f32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
#[repr(C)]
pub struct ItemState {
    pub parent: u32,
    pub index: i32,
    /// 2D matrix, column major: x axis, y axis, origin.
    pub matrix: [f32; 6],
    pub opacity: f32,
    /// Clips children to `size`.
    pub clip: u32,
    pub size: [f32; 2],
}

pub mod wrap {
    /// Break inside words when a word does not fit.
    pub const ANYWHERE: u32 = 1;
    /// Return handles that `draw_text` can use. They stay valid until the next committed wrap or `free_paragraph`.
    pub const COMMIT: u32 = 2;
}

pub trait Host {
    fn font(&mut self, family: &str, weight: u16, italic: bool) -> u32;
    /// Ascent and descent in pixels.
    fn font_metrics(&mut self, font: u32, size: f32) -> (f32, f32);
    /// Shapes a paragraph. Returns its handle and its width on one line.
    fn shape(&mut self, runs: &[Run]) -> (u32, f32);
    fn wrap(&mut self, paragraph: u32, width: f32, flags: u32, out: &mut Vec<Seg>);
    fn free_paragraph(&mut self, paragraph: u32);

    fn new_item(&mut self) -> u32;
    fn free_item(&mut self, item: u32);
    fn update_item(&mut self, item: u32, state: &ItemState);
    fn clear_item(&mut self, item: u32);
    fn draw_box(&mut self, item: u32, paint: &BoxPaint);
    fn draw_text(&mut self, item: u32, seg: u32, x: f32, baseline: f32, color: Rgba);
}
