//! What the engine needs from the host (Godot, or the test double).

use crate::value::Rgba;

pub struct Run<'a> {
    /// Empty for an inline object, which has `width` instead.
    pub text: &'a str,
    pub font: u32,
    pub size: f32,
    pub letter_spacing: f32,
    pub width: f32,
    /// Bits of `features`, `line_break` and `hold`, or one of `object` for an inline object.
    pub features: u32,
}

/// What an inline object is, because a line can end next to a box, but not between an edge and its content.
pub mod object {
    pub const BOX: u32 = 1;
    pub const OPENING_EDGE: u32 = 2;
    pub const CLOSING_EDGE: u32 = 4;
}

/// OpenType features of `font-variant-numeric`.
pub mod features {
    pub const TABULAR: u32 = 1;
    pub const PROPORTIONAL: u32 = 2;
    pub const LINING: u32 = 4;
    pub const OLDSTYLE: u32 = 8;
    pub const SLASHED_ZERO: u32 = 16;
    pub const FRACTIONS: u32 = 32;
    pub const STACKED_FRACTIONS: u32 = 64;
    pub const ORDINAL: u32 = 128;
}

/// `line-break`, in the bits of `Run::features` after those of the font. None is `auto`.
pub mod line_break {
    pub const LOOSE: u32 = 256;
    pub const NORMAL: u32 = 512;
    pub const STRICT: u32 = 1024;
}

/// Where a text inside of another one has its own `white-space`, in the bits after those of `line_break`. An inline object
/// has the second one too.
pub mod hold {
    /// No line ends in this run.
    pub const INSIDE: u32 = 2048;
    /// No line ends between this run and the one before it.
    pub const BEFORE: u32 = 4096;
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
    /// Characters of the run in this part.
    pub start: u32,
    pub end: u32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
#[repr(C)]
pub struct BoxPaint {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    /// Horizontal and vertical radius of each corner, clockwise from the top left one.
    pub radius: [[f32; 2]; 4],
    pub fill: Rgba,
    pub border: [f32; 4],
    pub border_color: [Rgba; 4],
    /// Blur and spread of an outer shadow.
    pub blur: f32,
    pub spread: f32,
    /// Only the shadow of the box, with the colour in `fill`.
    pub shadow: bool,
    /// The shadow does not show inside the box that throws it, whose top left corner is at `from`.
    pub hollow: bool,
    pub from: [f32; 2],
}

impl BoxPaint {
    /// A box that shows nothing yet.
    pub fn plain(size: [f32; 2]) -> BoxPaint {
        let none = Rgba::TRANSPARENT;
        BoxPaint { x: 0.0, y: 0.0, w: size[0], h: size[1], radius: [[0.0; 2]; 4], fill: none, border: [0.0; 4], border_color: [none; 4], blur: 0.0, spread: 0.0, shadow: false, hollow: false, from: [0.0; 2] }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
#[repr(C)]
pub struct ItemState {
    pub parent: u32,
    pub index: i32,
    /// 2D matrix, column major: x axis, y axis, origin.
    pub matrix: [f32; 6],
    pub opacity: f32,
    /// 1 clips the content to `clip_rect`, given in the coordinates of the box. 2 also cuts it with what is recorded
    /// between `mask(item, mask::CONTENT)` and `mask(item, mask::END)`.
    pub clip: u32,
    pub clip_rect: [f32; 4],
    /// Another item, recorded between `mask(item, mask::ITEM)` and `mask(item, mask::END)`, says with its alpha what of this one shows.
    pub masked: u32,
    /// The content moves by the negative of this, after `scale`.
    pub scroll: [f32; 2],
    /// The size of the content on each axis, 1 but for a stretched end, see `edges`.
    pub scale: [f32; 2],
    /// 1 for an item that is in the box of `parent` and not in its content: above all of it, not moved and not cut with it.
    pub above: u32,
}

/// What the drawing that follows belongs to.
pub mod mask {
    pub const END: u32 = 0;
    /// The mask of the whole item.
    pub const ITEM: u32 = 1;
    /// The shape that cuts the content.
    pub const CONTENT: u32 = 2;
    /// No mask, but the content itself: boxes that are cut off and scroll with the text.
    pub const INSIDE: u32 = 3;
}

pub mod wrap {
    /// Break inside words when a word does not fit.
    pub const ANYWHERE: u32 = 1;
    /// Return handles that `draw_text` can use. They stay valid until the next committed wrap or `free_paragraph`.
    pub const COMMIT: u32 = 2;
    /// White space at the end of a line belongs to the part, for editable text.
    pub const KEEP_SPACES: u32 = 4;
    /// Break between any two letters.
    pub const BREAK_ALL: u32 = 8;
    /// Never break between two letters, also not in Chinese and Japanese.
    pub const KEEP_ALL: u32 = 16;
    /// Lines of about the same length.
    pub const BALANCE: u32 = 32;
    /// No short last line.
    pub const PRETTY: u32 = 64;
}

/// The text control that has the focus, for the IME and the screen keyboard.
pub struct TextInput<'a> {
    pub active: bool,
    /// The text changed behind the back of the keyboard: start it again.
    pub restart: bool,
    /// Numbers of Godot's `VirtualKeyboardType`.
    pub kind: u32,
    pub text: &'a str,
    /// Selection in characters.
    pub selection: [u32; 2],
    /// The caret in the viewport.
    pub caret: [f32; 4],
}

pub trait Host {
    /// `language` is a BCP 47 tag or empty.
    fn font(&mut self, family: &str, weight: u16, italic: bool, language: &str) -> u32;
    /// Ascent and descent in pixels.
    fn font_metrics(&mut self, font: u32, size: f32) -> (f32, f32);
    /// Shapes a paragraph. Returns its handle and its width on one line.
    fn shape(&mut self, runs: &[Run]) -> (u32, f32);
    fn wrap(&mut self, paragraph: u32, width: f32, flags: u32, out: &mut Vec<Seg>);
    fn free_paragraph(&mut self, paragraph: u32);
    /// Shortens a committed part to the letters that fit into `width` and returns its new width. The first letter can stay in any case.
    fn cut(&mut self, seg: u32, width: f32, keep_one: bool) -> f32;
    /// Position of the caret before a character of a committed part.
    fn caret_x(&mut self, seg: u32, character: u32) -> f32;
    /// The caret position nearest to `x`, in characters.
    fn hit_char(&mut self, seg: u32, x: f32) -> u32;
    /// The same for a part that `cut` made shorter, as if all of its `count` characters were still there.
    fn hit_whole(&mut self, seg: u32, count: u32, x: f32) -> u32;
    /// Left and right of the characters `start..end` of a committed part. Text in two directions can have several of them.
    fn selection(&mut self, seg: u32, start: u32, end: u32) -> Vec<[f32; 2]>;
    /// Ends of the characters as the user sees them, or pairs of start and end of the words.
    fn breaks(&mut self, text: &str, words: bool) -> Vec<u32>;
    fn clipboard_get(&mut self) -> String;
    fn clipboard_set(&mut self, text: &str);
    fn text_input(&mut self, input: &TextInput);
    /// Lets the user choose a colour, `#rrggbb`. The answers go to `Engine::picked`.
    fn pick_color(&mut self, node: u32, value: &str);

    fn new_item(&mut self) -> u32;
    fn free_item(&mut self, item: u32);
    fn update_item(&mut self, item: u32, state: &ItemState);
    /// Draws the item with all that is in it, or not. A new item shows.
    fn show_item(&mut self, item: u32, shows: bool);
    fn clear_item(&mut self, item: u32);
    fn draw_box(&mut self, item: u32, paint: &BoxPaint);
    /// A filled shape with straight edges: x and y of each corner.
    fn draw_polygon(&mut self, item: u32, corners: &[[f32; 2]], color: Rgba);
    /// Triangles: three corners each, with a colour for every corner.
    fn draw_mesh(&mut self, item: u32, points: &[[f32; 2]], colors: &[Rgba]);
    /// An SVG document. With a `tone` only its alpha counts, in that colour. Its size is in pixels of the screen.
    /// One that `moves` is another one in the next frame, so it is not worth keeping.
    fn draw_vector(&mut self, item: u32, markup: &str, rect: [f32; 4], tone: Option<Rgba>, moves: bool);
    /// Says where the next boxes, meshes and SVG documents go: to a mask of an item with `masked`, or into its content.
    fn mask(&mut self, item: u32, part: u32);
    /// A plain rectangle in the content, over what was drawn before.
    fn draw_rect(&mut self, item: u32, rect: [f32; 4], color: Rgba);
    /// A picture that the host has for a node. `part` is the visible part of it: x, y, width and height from 0 to 1.
    fn draw_picture(&mut self, item: u32, node: u32, rect: [f32; 4], part: [f32; 4], radius: &[[f32; 2]; 4]);
    /// The same picture over its own box, both blurred together. `blur` is the standard deviation. Without a picture to see,
    /// `rect` is empty. The host never shows the sharp picture, also not while it prepares the other one.
    fn draw_blurred(&mut self, item: u32, node: u32, blur: f32, plain: &BoxPaint, rect: [f32; 4], part: [f32; 4], radius: &[[f32; 2]; 4]);
    /// The node is gone: the host forgets its picture and its control.
    fn let_go(&mut self, node: u32);
    fn draw_text(&mut self, item: u32, seg: u32, x: f32, baseline: f32, color: Rgba);
}
