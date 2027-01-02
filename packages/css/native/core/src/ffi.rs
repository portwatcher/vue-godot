//! C ABI for the GDExtension shell. See `native/src/core.h`.

use crate::access::{AccessAction, AccessNode};
use crate::dom::{Kind, NONE};
use crate::edges::EdgeEffect;
use crate::input::{Align, Modifiers, PointerInput, PointerKind, TopKind};
use crate::keys::Key;
use crate::caret::Step;
use crate::engine::{Engine, Env, Stats};
use crate::host::{BoxPaint, Host, ItemState, Run, Seg, TextInput};
use crate::sight::Margins;
use crate::value::Rgba;
use std::ffi::c_void;

#[repr(C)]
pub struct CRun {
    text: *const u8,
    length: usize,
    font: u32,
    size: f32,
    letter_spacing: f32,
    width: f32,
    features: u32,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Vtable {
    user: *mut c_void,
    font: extern "C" fn(*mut c_void, *const u8, usize, u16, bool, *const u8, usize) -> u32,
    font_metrics: extern "C" fn(*mut c_void, u32, f32, *mut f32),
    shape: extern "C" fn(*mut c_void, *const CRun, usize, *mut f32) -> u32,
    /// Fills at most `capacity` segments and returns how many the paragraph has.
    wrap: extern "C" fn(*mut c_void, u32, f32, u32, *mut Seg, usize) -> usize,
    free_paragraph: extern "C" fn(*mut c_void, u32),
    new_item: extern "C" fn(*mut c_void) -> u32,
    free_item: extern "C" fn(*mut c_void, u32),
    update_item: extern "C" fn(*mut c_void, u32, *const ItemState),
    clear_item: extern "C" fn(*mut c_void, u32),
    draw_box: extern "C" fn(*mut c_void, u32, *const BoxPaint),
    draw_text: extern "C" fn(*mut c_void, u32, u32, f32, f32, *const Rgba),
    draw_rect: extern "C" fn(*mut c_void, u32, *const f32, *const Rgba),
    draw_polygon: extern "C" fn(*mut c_void, u32, *const [f32; 2], usize, *const Rgba),
    caret_x: extern "C" fn(*mut c_void, u32, u32) -> f32,
    hit_char: extern "C" fn(*mut c_void, u32, f32) -> u32,
    /// Fills at most `capacity` positions and returns how many there are.
    breaks: extern "C" fn(*mut c_void, *const u8, usize, bool, *mut u32, usize) -> usize,
    /// Fills at most `capacity` bytes and returns the length of the text.
    clipboard_get: extern "C" fn(*mut c_void, *mut u8, usize) -> usize,
    clipboard_set: extern "C" fn(*mut c_void, *const u8, usize),
    text_input: extern "C" fn(*mut c_void, *const CTextInput),
    draw_picture: extern "C" fn(*mut c_void, u32, u32, *const f32, *const f32, *const [f32; 2]),
    let_go: extern "C" fn(*mut c_void, u32),
    draw_mesh: extern "C" fn(*mut c_void, u32, *const [f32; 2], *const Rgba, usize),
    /// The last pointer is null for a drawing with its own colours.
    draw_vector: extern "C" fn(*mut c_void, u32, *const u8, usize, *const f32, *const Rgba, bool),
    mask: extern "C" fn(*mut c_void, u32, u32),
    pick_color: extern "C" fn(*mut c_void, u32, *const u8, usize),
    cut: extern "C" fn(*mut c_void, u32, f32, bool) -> f32,
    draw_blurred: extern "C" fn(*mut c_void, u32, u32, f32, *const BoxPaint, *const f32, *const f32, *const [f32; 2]),
    show_item: extern "C" fn(*mut c_void, u32, bool),
    hit_whole: extern "C" fn(*mut c_void, u32, u32, f32) -> u32,
    /// Fills at most `capacity` pairs and returns how many there are.
    selection: extern "C" fn(*mut c_void, u32, u32, u32, *mut [f32; 2], usize) -> usize,
}

#[repr(C)]
pub struct CTextInput {
    active: bool,
    restart: bool,
    kind: u32,
    text: *const u8,
    length: usize,
    selection: [u32; 2],
    caret: [f32; 4],
}

/// Calls `fill` again with a larger buffer until everything fits.
fn collect<T: Clone + Default>(mut fill: impl FnMut(*mut T, usize) -> usize) -> Vec<T> {
    let mut out = vec![T::default(); 256];
    loop {
        let count = fill(out.as_mut_ptr(), out.len());
        let fits = count <= out.len();
        out.resize(count, T::default());
        if fits {
            return out;
        }
    }
}

struct ForeignHost {
    table: Vtable,
    segs: Vec<Seg>,
}

impl Host for ForeignHost {
    fn font(&mut self, family: &str, weight: u16, italic: bool, language: &str) -> u32 {
        (self.table.font)(self.table.user, family.as_ptr(), family.len(), weight, italic, language.as_ptr(), language.len())
    }
    fn font_metrics(&mut self, font: u32, size: f32) -> (f32, f32) {
        let mut out = [0.0f32; 2];
        (self.table.font_metrics)(self.table.user, font, size, out.as_mut_ptr());
        (out[0], out[1])
    }
    fn shape(&mut self, runs: &[Run]) -> (u32, f32) {
        let runs: Vec<CRun> = runs
            .iter()
            .map(|r| CRun {
                text: r.text.as_ptr(),
                length: r.text.len(),
                font: r.font,
                size: r.size,
                letter_spacing: r.letter_spacing,
                width: r.width,
                features: r.features,
            })
            .collect();
        let mut width = 0.0;
        let paragraph = (self.table.shape)(self.table.user, runs.as_ptr(), runs.len(), &mut width);
        (paragraph, width)
    }
    fn wrap(&mut self, paragraph: u32, width: f32, flags: u32, out: &mut Vec<Seg>) {
        if self.segs.is_empty() {
            self.segs.resize(32, Seg::default());
        }
        loop {
            let count =
                (self.table.wrap)(self.table.user, paragraph, width, flags, self.segs.as_mut_ptr(), self.segs.len());
            if count <= self.segs.len() {
                out.extend_from_slice(&self.segs[..count]);
                return;
            }
            self.segs.resize(count, Seg::default());
        }
    }
    fn free_paragraph(&mut self, paragraph: u32) {
        if paragraph != 0 {
            (self.table.free_paragraph)(self.table.user, paragraph);
        }
    }
    fn new_item(&mut self) -> u32 {
        (self.table.new_item)(self.table.user)
    }
    fn free_item(&mut self, item: u32) {
        (self.table.free_item)(self.table.user, item);
    }
    fn update_item(&mut self, item: u32, state: &ItemState) {
        (self.table.update_item)(self.table.user, item, state);
    }
    fn show_item(&mut self, item: u32, shows: bool) {
        (self.table.show_item)(self.table.user, item, shows);
    }
    fn clear_item(&mut self, item: u32) {
        (self.table.clear_item)(self.table.user, item);
    }
    fn draw_box(&mut self, item: u32, paint: &BoxPaint) {
        (self.table.draw_box)(self.table.user, item, paint);
    }
    fn draw_text(&mut self, item: u32, seg: u32, x: f32, baseline: f32, color: Rgba) {
        (self.table.draw_text)(self.table.user, item, seg, x, baseline, &color);
    }
    fn draw_rect(&mut self, item: u32, rect: [f32; 4], color: Rgba) {
        (self.table.draw_rect)(self.table.user, item, rect.as_ptr(), &color);
    }
    fn draw_polygon(&mut self, item: u32, corners: &[[f32; 2]], color: Rgba) {
        (self.table.draw_polygon)(self.table.user, item, corners.as_ptr(), corners.len(), &color);
    }
    fn draw_picture(&mut self, item: u32, node: u32, rect: [f32; 4], part: [f32; 4], radius: &[[f32; 2]; 4]) {
        (self.table.draw_picture)(self.table.user, item, node, rect.as_ptr(), part.as_ptr(), radius.as_ptr());
    }
    fn draw_blurred(&mut self, item: u32, node: u32, blur: f32, plain: &BoxPaint, rect: [f32; 4], part: [f32; 4], radius: &[[f32; 2]; 4]) {
        (self.table.draw_blurred)(self.table.user, item, node, blur, plain, rect.as_ptr(), part.as_ptr(), radius.as_ptr());
    }
    fn draw_mesh(&mut self, item: u32, points: &[[f32; 2]], colors: &[Rgba]) {
        (self.table.draw_mesh)(self.table.user, item, points.as_ptr(), colors.as_ptr(), points.len().min(colors.len()));
    }
    fn draw_vector(&mut self, item: u32, markup: &str, rect: [f32; 4], tone: Option<Rgba>, moves: bool) {
        let tone = tone.as_ref().map_or(std::ptr::null(), |t| t as *const Rgba);
        (self.table.draw_vector)(self.table.user, item, markup.as_ptr(), markup.len(), rect.as_ptr(), tone, moves);
    }
    fn pick_color(&mut self, node: u32, value: &str) {
        (self.table.pick_color)(self.table.user, node, value.as_ptr(), value.len())
    }
    fn cut(&mut self, seg: u32, width: f32, keep_one: bool) -> f32 {
        (self.table.cut)(self.table.user, seg, width, keep_one)
    }
    fn mask(&mut self, item: u32, part: u32) {
        (self.table.mask)(self.table.user, item, part);
    }
    fn let_go(&mut self, node: u32) {
        (self.table.let_go)(self.table.user, node);
    }
    fn caret_x(&mut self, seg: u32, character: u32) -> f32 {
        (self.table.caret_x)(self.table.user, seg, character)
    }
    fn hit_char(&mut self, seg: u32, x: f32) -> u32 {
        (self.table.hit_char)(self.table.user, seg, x)
    }
    fn hit_whole(&mut self, seg: u32, count: u32, x: f32) -> u32 {
        (self.table.hit_whole)(self.table.user, seg, count, x)
    }
    fn selection(&mut self, seg: u32, start: u32, end: u32) -> Vec<[f32; 2]> {
        collect(|out, capacity| (self.table.selection)(self.table.user, seg, start, end, out, capacity))
    }
    fn breaks(&mut self, text: &str, words: bool) -> Vec<u32> {
        collect(|out, capacity| (self.table.breaks)(self.table.user, text.as_ptr(), text.len(), words, out, capacity))
    }
    fn clipboard_get(&mut self) -> String {
        let bytes = collect(|out, capacity| (self.table.clipboard_get)(self.table.user, out, capacity));
        String::from_utf8_lossy(&bytes).into_owned()
    }
    fn clipboard_set(&mut self, text: &str) {
        (self.table.clipboard_set)(self.table.user, text.as_ptr(), text.len());
    }
    fn text_input(&mut self, input: &TextInput) {
        let state = CTextInput {
            active: input.active,
            restart: input.restart,
            kind: input.kind,
            text: input.text.as_ptr(),
            length: input.text.len(),
            selection: input.selection,
            caret: input.caret,
        };
        (self.table.text_input)(self.table.user, &state);
    }
}

/// Opcodes of the change batch. Keep in step with `src/ops.ts`.
mod op {
    /// Gives a string a number. The operations after it use the number.
    pub const DEFINE_STRING: u32 = 1;
    pub const CREATE_TEXT: u32 = 2;
    pub const CREATE_COMMENT: u32 = 3;
    pub const INSERT: u32 = 4;
    pub const REMOVE: u32 = 5;
    pub const SET_TEXT: u32 = 6;
    pub const SET_ATTRIBUTE: u32 = 7;
    pub const REMOVE_ATTRIBUTE: u32 = 8;
    pub const SET_ROOT: u32 = 9;
    pub const SET_STATE: u32 = 10;
    pub const NATURAL_SIZE: u32 = 11;
    pub const FALLBACK_TEXT: u32 = 15;
    pub const DETACH: u32 = 12;
    pub const CREATE_ELEMENT: u32 = 13;
    /// An attribute whose value is not in the string table.
    pub const SET_LONG_ATTRIBUTE: u32 = 14;
    /// For these two the number after the code is the key of the target, not a node.
    pub const WATCH: u32 = 16;
    pub const UNWATCH: u32 = 17;
}

struct Batch<'a> {
    numbers: &'a [u8],
    /// The texts that are left.
    texts: &'a str,
}

impl<'a> Batch<'a> {
    fn u32(&mut self) -> Option<u32> {
        let (number, rest) = self.numbers.split_first_chunk::<4>()?;
        self.numbers = rest;
        Some(u32::from_le_bytes(*number))
    }
    fn f32(&mut self) -> Option<f32> {
        self.u32().map(f32::from_bits)
    }
    fn floats(&mut self) -> Option<[f32; 4]> {
        Some([self.f32()?, self.f32()?, self.f32()?, self.f32()?])
    }
    /// The next text. Its length counts UTF-16 units, as `String.length` in JavaScript.
    fn str(&mut self) -> Option<&'a str> {
        let units = self.u32()? as usize;
        let end = match self.texts.as_bytes().get(..units) {
            Some(bytes) if bytes.is_ascii() => units,
            _ => {
                let mut left = units;
                let mut end = 0;
                let mut chars = self.texts.chars();
                while left > 0 {
                    let next = chars.next()?;
                    left = left.checked_sub(next.len_utf16())?;
                    end += next.len_utf8();
                }
                end
            }
        };
        let (text, rest) = self.texts.split_at(end);
        self.texts = rest;
        Some(text)
    }
}

/// Applies a batch. Returns the number of operations, or `None` for a malformed batch.
pub fn apply(engine: &mut Engine, numbers: &[u8], texts: &str) -> Option<u32> {
    let mut batch = Batch { numbers, texts };
    let mut count = 0;
    while !batch.numbers.is_empty() {
        let code = batch.u32()?;
        let id = batch.u32()?;
        match code {
            op::DEFINE_STRING => {
                engine.define_string(id, batch.str()?)?;
                continue;
            }
            op::CREATE_ELEMENT => {
                let tag = engine.string(batch.u32()?)?;
                engine.create_element_of(id, tag.atom);
            }
            op::CREATE_TEXT => engine.create_text(id, batch.str()?),
            op::CREATE_COMMENT => engine.create_comment(id),
            op::INSERT => {
                let (parent, before) = (batch.u32()?, batch.u32()?);
                engine.insert(id, parent, before);
            }
            op::REMOVE => engine.remove(id),
            op::DETACH => engine.take_out(id),
            op::SET_TEXT => engine.set_text(id, batch.str()?),
            op::SET_ATTRIBUTE => {
                let (name, value) = (engine.string(batch.u32()?)?.atom, engine.string(batch.u32()?)?.text);
                engine.set_attribute_of(id, name, Some(value));
            }
            op::SET_LONG_ATTRIBUTE => {
                let name = engine.string(batch.u32()?)?.atom;
                engine.set_attribute_of(id, name, Some(batch.str()?.into()));
            }
            op::REMOVE_ATTRIBUTE => {
                let name = engine.string(batch.u32()?)?.atom;
                engine.set_attribute_of(id, name, None);
            }
            op::SET_ROOT => engine.set_root(id),
            op::SET_STATE => {
                let (bits, on) = (batch.u32()?, batch.u32()?);
                engine.set_state(id, bits, on != 0);
            }
            op::NATURAL_SIZE => {
                let (width, height) = (batch.f32()?, batch.f32()?);
                engine.set_natural_size(id, width, height);
            }
            op::FALLBACK_TEXT => {
                let text = batch.str()?;
                engine.set_fallback_text(id, Some(text));
            }
            op::WATCH => {
                let (node, root, level) = (batch.u32()?, batch.u32()?, batch.u32()?);
                let margins = Margins { pixels: batch.floats()?, parts: batch.floats()? };
                let count = batch.u32()?;
                let thresholds = (0..count).map(|_| batch.f32()).collect::<Option<Vec<f32>>>()?;
                engine.watch(id, node, root, level, margins, thresholds);
            }
            op::UNWATCH => engine.unwatch(id),
            _ => return None,
        }
        count += 1;
    }
    Some(count)
}

/// # Safety
/// `data` must point at `length` readable bytes, or `length` must be 0.
unsafe fn bytes<'a>(data: *const u8, length: usize) -> &'a [u8] {
    if length == 0 { &[] } else { std::slice::from_raw_parts(data, length) }
}

/// # Safety
/// The callbacks in `table` must stay valid until `vgcss_free`.
#[no_mangle]
pub unsafe extern "C" fn vgcss_new(table: *const Vtable) -> *mut Engine {
    Box::into_raw(Box::new(Engine::new(Box::new(ForeignHost { table: *table, segs: Vec::new() }))))
}

/// # Safety
/// `engine` must come from `vgcss_new` and is unusable afterwards.
#[no_mangle]
pub unsafe extern "C" fn vgcss_free(engine: *mut Engine) {
    drop(Box::from_raw(engine));
}

/// Loads a compiled table. Returns 0, or 1 when the table is not usable.
/// # Safety
/// `engine` must be live and `data` must hold `length` bytes.
#[no_mangle]
pub unsafe extern "C" fn vgcss_load(engine: *mut Engine, data: *const u8, length: usize, user_agent: bool) -> i32 {
    i32::from((*engine).load(bytes(data, length), user_agent).is_err())
}

/// Forgets every table. New ones have to follow before the next frame.
/// # Safety
/// `engine` must be live.
#[no_mangle]
pub unsafe extern "C" fn vgcss_clear_tables(engine: *mut Engine) {
    (*engine).clear_tables();
}

/// # Safety
/// `engine` must be live.
#[no_mangle]
pub unsafe extern "C" fn vgcss_set_env(engine: *mut Engine, width: f32, height: f32, dark: bool, reduced_motion: bool, hover: bool) {
    (*engine).set_env(Env { width, height, dark, reduced_motion, hover });
}

/// Scroll bars for a mouse. On by default.
/// # Safety
/// `engine` must be live.
#[no_mangle]
pub unsafe extern "C" fn vgcss_set_scrollbars(engine: *mut Engine, shows: bool) {
    (*engine).show_bars(shows);
}

/// What content does past its end: 0 nothing, 1 stretches as on Android, 2 springs back as on iOS.
/// # Safety
/// `engine` must be live.
#[no_mangle]
pub unsafe extern "C" fn vgcss_set_edge_effect(engine: *mut Engine, effect: u32) {
    (*engine).set_edge_effect(match effect {
        1 => EdgeEffect::Stretch,
        2 => EdgeEffect::Bounce,
        _ => EdgeEffect::None,
    });
}

/// Physical pixels for each CSS pixel, and the safe area: top, right, bottom, left.
/// # Safety
/// `engine` must be live and `safe_area` must hold four floats.
#[no_mangle]
pub unsafe extern "C" fn vgcss_set_screen(engine: *mut Engine, pixel_ratio: f32, safe_area: *const f32) {
    let mut area = [0.0f32; 4];
    std::ptr::copy_nonoverlapping(safe_area, area.as_mut_ptr(), 4);
    (*engine).set_screen(pixel_ratio, area);
}

/// Returns the number of operations applied, or -1 for a malformed batch.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_apply(engine: *mut Engine, numbers: *const u8, length: usize, texts: *const u8, texts_length: usize) -> i32 {
    let Ok(texts) = std::str::from_utf8(bytes(texts, texts_length)) else { return -1 };
    (*engine).draft = true;
    apply(&mut *engine, bytes(numbers, length), texts).map_or(-1, |n| n as i32)
}

/// # Safety
/// `engine` must be live.
#[no_mangle]
pub unsafe extern "C" fn vgcss_restyle(engine: *mut Engine) {
    (*engine).restyle();
}

/// # Safety
/// `engine` must be live.
#[no_mangle]
pub unsafe extern "C" fn vgcss_update(engine: *mut Engine) {
    (*engine).update();
}

/// # Safety
/// `engine` must be live.
#[no_mangle]
pub unsafe extern "C" fn vgcss_paint(engine: *mut Engine) {
    (*engine).paint();
}

/// Whether the last paint left out boxes that do not show.
/// # Safety
/// `engine` must be live.
#[no_mangle]
pub unsafe extern "C" fn vgcss_is_late(engine: *const Engine) -> bool {
    (*engine).has_late_boxes()
}

/// Draws them. The picture stays the same.
/// # Safety
/// `engine` must be live.
#[no_mangle]
pub unsafe extern "C" fn vgcss_paint_late(engine: *mut Engine) {
    (*engine).draw_late();
}

/// Every item is recorded again by the next `vgcss_paint`, also what does not show.
/// # Safety
/// `engine` must be live.
#[no_mangle]
pub unsafe extern "C" fn vgcss_repaint(engine: *mut Engine) {
    (*engine).repaint_at_once();
}

/// Writes x, y, width, height. Returns false when the node has no box.
/// # Safety
/// `engine` must be live and `out` must hold four floats.
#[no_mangle]
pub unsafe extern "C" fn vgcss_rect(engine: *const Engine, id: u32, out: *mut f32) -> bool {
    let engine = &*engine;
    let node = engine.node_of(id);
    if node == NONE {
        return false;
    }
    match engine.rect(node) {
        Some(rect) => {
            std::ptr::copy_nonoverlapping(rect.as_ptr(), out, 4);
            true
        }
        None => false,
    }
}

/// `getClientRects()`: writes x, y, width, height of at most `capacity` lines and returns how many there are.
/// # Safety
/// `engine` must be live and `out` must hold four floats for each of `capacity`.
#[no_mangle]
pub unsafe extern "C" fn vgcss_line_rects(engine: *const Engine, id: u32, out: *mut [f32; 4], capacity: usize) -> usize {
    let engine = &*engine;
    let node = engine.node_of(id);
    if node == NONE {
        return 0;
    }
    let rects = engine.line_rects(node);
    std::ptr::copy_nonoverlapping(rects.as_ptr(), out, rects.len().min(capacity));
    rects.len()
}

/// # Safety
/// `engine` must be live.
#[no_mangle]
pub unsafe extern "C" fn vgcss_stats(engine: *mut Engine) -> Stats {
    let engine = &mut *engine;
    let live = engine.nodes.iter().filter(|n| n.kind != Kind::Comment && n.flags & crate::engine::flag::LIVE != 0).count();
    let stats = Stats { nodes: live as u32, ..engine.stats };
    engine.stats = Stats::default();
    stats
}

fn modifiers_of(bits: u32) -> Modifiers {
    Modifiers { alt: bits & 1 != 0, ctrl: bits & 2 != 0, meta: bits & 4 != 0, shift: bits & 8 != 0 }
}

/// Milliseconds of a clock that never goes back. Set it before every input.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_time(engine: *mut Engine, now: f64) {
    let engine = &mut *engine;
    engine.input.now = now;
}

/// `phase` is 0 down, 1 move, 2 up, 3 cancel; `kind` is 0 mouse, 1 touch, 2 pen; `modifiers` is alt 1, ctrl 2, meta 4, shift 8.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_pointer(engine: *mut Engine, phase: u32, id: i32, kind: u32, x: f32, y: f32, button: i32, buttons: u32, modifiers: u32) {
    let engine = &mut *engine;
    let kind = match kind {
        0 => PointerKind::Mouse,
        1 => PointerKind::Touch,
        _ => PointerKind::Pen,
    };
    let input = PointerInput { id, kind, at: [x, y], button, buttons, modifiers: modifiers_of(modifiers) };
    match phase {
        0 => engine.pointer_down(input),
        1 => engine.pointer_move(input),
        2 => engine.pointer_up(input),
        _ => engine.pointer_cancel(id),
    }
}

/// The `Control.CursorShape` for what is below the mouse.
/// # Safety
/// `engine` must be live.
#[no_mangle]
pub unsafe extern "C" fn vgcss_cursor(engine: *const Engine) -> u32 {
    u32::from((*engine).cursor())
}

/// Cancels every pointer: the surface hides, or leaves the tree.
/// # Safety
/// `engine` must be live.
#[no_mangle]
pub unsafe extern "C" fn vgcss_cancel_pointers(engine: *mut Engine) {
    (*engine).cancel_pointers();
}

/// Scrolls by pixels. `notch` is a wheel that turns in steps, and not a touch pad.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_wheel(engine: *mut Engine, x: f32, y: f32, dx: f32, dy: f32, notch: bool, modifiers: u32) {
    let engine = &mut *engine;
    engine.wheel([x, y], [dx, dy], notch, modifiers_of(modifiers));
}

/// Whether the screen keyboard is the one of Android, see `Input::android_keyboard`.
/// # Safety
/// `engine` must be live.
#[no_mangle]
pub unsafe extern "C" fn vgcss_set_android_keyboard(engine: *mut Engine, on: bool) {
    (*engine).input.android_keyboard = on;
}

/// Codes as Godot gives them.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_key(engine: *mut Engine, down: bool, keycode: u32, physical: u32, unicode: u32, repeat: bool, modifiers: u32) {
    let engine = &mut *engine;
    engine.key(Key::new(keycode, physical, unicode, repeat, modifiers_of(modifiers)), down);
}

/// Text that the IME composes, empty at the end.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_compose(engine: *mut Engine, data: *const u8, length: usize, caret: u32) {
    let engine = &mut *engine;
    engine.compose(String::from_utf8_lossy(bytes(data, length)).into_owned(), caret as usize);
}

/// Runs motions and collects the events of a frame.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_frame(engine: *mut Engine, now: f64) {
    let engine = &mut *engine;
    engine.frame(now);
}

/// Whether the document is half changed, so that `vgcss_glide` has to wait.
/// # Safety
/// `engine` must be live.
#[no_mangle]
pub unsafe extern "C" fn vgcss_is_draft(engine: *mut Engine) -> bool {
    (*engine).draft
}

/// A frame while a script runs: what moves by itself goes on.
/// # Safety
/// `engine` must be live.
#[no_mangle]
pub unsafe extern "C" fn vgcss_glide(engine: *mut Engine, now: f64) {
    (*engine).glide(now);
}

/// Collects `resize` events after a layout.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_observe(engine: *mut Engine) {
    let engine = &mut *engine;
    engine.observe();
}

/// The next event as JSON; false when there is none. Answer it with `vgcss_answer`.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_next_event(engine: *mut Engine, data: *mut *const u8, length: *mut usize) -> bool {
    let engine = &mut *engine;
    let Some(json) = engine.next_event() else { return false };
    engine.answer = json;
    *data = engine.answer.as_ptr();
    *length = engine.answer.len();
    true
}

/// Whether the listener prevented the reaction of the engine.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_answer(engine: *mut Engine, prevented: bool) {
    let engine = &mut *engine;
    engine.answer(prevented);
}

/// Opens a queue for the events of one call, so that a listener gets them before the call returns.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_begin_events(engine: *mut Engine) {
    let engine = &mut *engine;
    engine.begin_events();
}

/// Closes the queue of `vgcss_begin_events`.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_end_events(engine: *mut Engine) {
    let engine = &mut *engine;
    engine.end_events();
}

/// Turns one event type for one node on or off.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_listen(engine: *mut Engine, id: u32, kind: *const u8, length: usize, on: bool) {
    let engine = &mut *engine;
    if let Ok(kind) = std::str::from_utf8(bytes(kind, length)) {
        engine.listen(id, kind, on);
    }
}

/// Sends all events of a pointer to one node.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_capture(engine: *mut Engine, id: u32, pointer: i32, on: bool) {
    let engine = &mut *engine;
    engine.capture(id, pointer, on);
}

/// `visible` is 0 or 1, or -1 when the last input device decides.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_focus(engine: *mut Engine, id: u32, visible: i32, prevent_scroll: bool) -> bool {
    let engine = &mut *engine;
    let node = engine.node_of(id);
    engine.focus_by_script(node, (visible >= 0).then_some(visible > 0), prevent_scroll)
}

/// Takes the focus away.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_blur(engine: *mut Engine) {
    let engine = &mut *engine;
    engine.blur();
}

/// The focused element, or 0.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_focused(engine: *mut Engine) -> u32 {
    let engine = &mut *engine;
    engine.public(engine.input.focused)
}

/// The topmost element at a position, or 0.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_hit_test(engine: *mut Engine, x: f32, y: f32) -> u32 {
    let engine = &mut *engine;
    engine.update();
    engine.public(engine.hit_test([x, y]))
}

/// Whether the document takes a press at a position.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_covers(engine: *mut Engine, x: f32, y: f32) -> bool {
    let engine = &mut *engine;
    engine.update();
    engine.covers([x, y])
}

/// Writes x, y, width, height of the caret of the text control that has the focus. Returns false without one.
/// # Safety
/// `engine` must be live and `out` must hold four floats.
#[no_mangle]
pub unsafe extern "C" fn vgcss_caret(engine: *mut Engine, out: *mut f32) -> bool {
    match (*engine).typing_caret() {
        Some(rect) => {
            std::ptr::copy_nonoverlapping(rect.as_ptr(), out, 4);
            true
        }
        None => false,
    }
}

/// Scrolls a box. NaN keeps an axis; `behavior` is 0 as in CSS, 1 instant, 2 smooth. Returns whether it is at another place now.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_scroll_to(engine: *mut Engine, id: u32, x: f32, y: f32, behavior: u32) -> bool {
    let engine = &mut *engine;
    let node = engine.node_of(id);
    if node == NONE {
        return false;
    }
    engine.update();
    let before = engine.scroll_of(node);
    let old = engine.scroll_goal(node);
    let smooth = behavior == 2 || behavior == 0 && engine.nodes[node as usize].style.smooth_scroll;
    let gone = if smooth { [0.0; 2] } else { engine.glided_since_read(node) };
    let to = [if x.is_nan() { old[0] } else { x + gone[0] }, if y.is_nan() { old[1] } else { y + gone[1] }];
    engine.scroll_toward(node, to, smooth, engine.input.now);
    engine.scroll_of(node) != before
}

/// `block` and `inline` are 0 start, 1 center, 2 end, 3 nearest.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_scroll_into_view(engine: *mut Engine, id: u32, block: u32, inline: u32, smooth: bool) {
    let engine = &mut *engine;
    let node = engine.node_of(id);
    let align = |v: u32| match v {
        0 => Align::Start,
        1 => Align::Center,
        2 => Align::End,
        _ => Align::Nearest,
    };
    if node != NONE {
        engine.scroll_into_view(node, [align(inline), align(block)], smooth);
    }
}

/// Writes 12 floats and returns the id of `offsetParent`.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_metrics(engine: *mut Engine, id: u32, out: *mut f32) -> u32 {
    let engine = &mut *engine;
    engine.update();
    let node = engine.node_of(id);
    if node == NONE {
        return 0;
    }
    engine.note_read(node);
    let (parent, numbers) = engine.metrics(node);
    std::ptr::copy_nonoverlapping(numbers.as_ptr(), out, numbers.len());
    parent
}

/// `kind` is 0 modal, 1 auto, 2 manual.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_show_top_layer(engine: *mut Engine, id: u32, kind: u32) {
    let engine = &mut *engine;
    let kind = match kind {
        0 => TopKind::Modal,
        1 => TopKind::Auto,
        _ => TopKind::Manual,
    };
    engine.show_top_layer(id, kind);
}

/// Takes an element out of the top layer.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_hide_top_layer(engine: *mut Engine, id: u32) {
    let engine = &mut *engine;
    engine.hide_top_layer(id);
}

/// The back button: returns whether an entry of the top layer takes it.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_go_back(engine: *mut Engine) -> bool {
    let engine = &mut *engine;
    engine.dismiss("back")
}

/// Value and selection (UTF-16 units) of a text control. False for other nodes.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_text_state(engine: *mut Engine, id: u32, data: *mut *const u8, length: *mut usize, selection: *mut u32) -> bool {
    let engine = &mut *engine;
    let node = engine.node_of(id);
    if node == NONE {
        return false;
    }
    let Some((value, start, end)) = engine.text_state(node) else { return false };
    engine.answer = value;
    *data = engine.answer.as_ptr();
    *length = engine.answer.len();
    *selection = start;
    *selection.add(1) = end;
    true
}

/// The colour that the user chose for a node, or no text at the end of the choice.
/// # Safety
/// `engine` must be live, and `data` must hold `length` bytes.
#[no_mangle]
pub unsafe extern "C" fn vgcss_picked(engine: *mut Engine, id: u32, data: *const u8, length: usize, over: bool) {
    (*engine).picked(id, std::str::from_utf8(bytes(data, length)).unwrap_or_default(), over);
}

/// Sets the value unless `data` is null, and the selection unless `start` is negative.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_set_text_state(engine: *mut Engine, id: u32, data: *const u8, length: usize, start: i32, end: i32) {
    let engine = &mut *engine;
    let node = engine.node_of(id);
    if node == NONE {
        return;
    }
    let value = if data.is_null() { None } else { std::str::from_utf8(bytes(data, length)).ok() };
    engine.set_text_state(node, value, (start >= 0).then_some((start as u32, end.max(start) as u32)));
}

/// The document for a screen reader. Nodes and text stay valid until the next call.
/// # Safety
/// `engine` must be live, and the pointers must be valid.
#[no_mangle]
pub unsafe extern "C" fn vgcss_access_tree(engine: *mut Engine, nodes: *mut *const AccessNode, text: *mut *const u8) -> usize {
    let engine = &mut *engine;
    engine.told = engine.access_tree();
    *nodes = engine.told.nodes.as_ptr();
    *text = engine.told.text.as_ptr();
    engine.told.nodes.len()
}

/// What an assistive tool asks for: 0 click, 1 focus, 2 blur, 3 more, 4 less, 5 the number `x`, 6 the text, 7 scroll by parts of
/// the port, 8 scroll to a place, 9 show it.
/// # Safety
/// `engine` must be live, and `data` must hold `length` bytes.
#[no_mangle]
pub unsafe extern "C" fn vgcss_access_action(engine: *mut Engine, id: u32, action: u32, x: f64, y: f64, data: *const u8, length: usize) {
    let engine = &mut *engine;
    let node = engine.node_of(id);
    let point = [x as f32, y as f32];
    let action = match action {
        0 => AccessAction::Click,
        1 => AccessAction::Focus,
        2 => AccessAction::Blur,
        3 => AccessAction::Increment,
        4 => AccessAction::Decrement,
        5 => AccessAction::SetNumber(x),
        6 => AccessAction::SetText(std::str::from_utf8(bytes(data, length)).unwrap_or_default()),
        7 => AccessAction::ScrollBy(point),
        8 => AccessAction::ScrollTo(point),
        9 => AccessAction::ShowIt,
        _ => return,
    };
    engine.access_action(node, action);
}

/// Cut or paste from a menu of the page, as an edit of the user. Returns false for an unknown type.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_edit_text(engine: *mut Engine, id: u32, kind: *const u8, kind_length: usize, data: *const u8, length: usize) -> bool {
    let engine = &mut *engine;
    let node = engine.node_of(id);
    let [kind, text] = [(kind, kind_length), (data, length)].map(|(data, length)| std::str::from_utf8(bytes(data, length)).unwrap_or(""));
    engine.edit_text(node, kind, text)
}

/// Whether something of the page is selected.
/// # Safety
/// `engine` must be live.
#[no_mangle]
pub unsafe extern "C" fn vgcss_has_selection(engine: *const Engine) -> bool {
    (*engine).has_selection()
}

/// Where the selection of the page began and where it ends: a node and a place in it, in UTF-16 units or children. False without one.
/// # Safety
/// `engine` must be live, and `out` must hold 4 numbers.
#[no_mangle]
pub unsafe extern "C" fn vgcss_selection(engine: *const Engine, out: *mut u32) -> bool {
    let Some(ends) = (*engine).selection() else { return false };
    std::ptr::copy_nonoverlapping(ends.as_ptr(), out, 4);
    true
}

/// The same places as `vgcss_selection` gives them. Without two nodes of the document nothing is selected.
/// # Safety
/// `engine` must be live, and `ends` must hold 4 numbers.
#[no_mangle]
pub unsafe extern "C" fn vgcss_set_selection(engine: *mut Engine, ends: *const [u32; 4]) {
    (*engine).set_page_selection(*ends);
}

/// # Safety
/// `engine` must be live. The text stays until the next call that returns one.
#[no_mangle]
pub unsafe extern "C" fn vgcss_selected_text(engine: *mut Engine, data: *mut *const u8, length: *mut usize) {
    let engine = &mut *engine;
    engine.answer = engine.selected_text();
    *data = engine.answer.as_ptr();
    *length = engine.answer.len();
}

/// Where a caret at this place stands in the viewport. False without a place in the document that shows.
/// # Safety
/// `engine` must be live, `place` must hold 2 numbers and `out` 4.
#[no_mangle]
pub unsafe extern "C" fn vgcss_caret_at(engine: *mut Engine, place: *const [u32; 2], out: *mut [f32; 4]) -> bool {
    let engine = &mut *engine;
    let Some(rect) = engine.spot_of_units(*place).and_then(|spot| engine.caret_rect_at(spot)) else { return false };
    *out = rect;
    true
}

/// The place in the text at a point of the viewport. False without a text there.
/// # Safety
/// `engine` must be live, and `out` must hold 2 numbers.
#[no_mangle]
pub unsafe extern "C" fn vgcss_place_at(engine: *mut Engine, x: f32, y: f32, out: *mut [u32; 2]) -> bool {
    let engine = &mut *engine;
    engine.update();
    let Some(spot) = engine.spot_at([x, y]) else { return false };
    *out = engine.units_of_spot(spot);
    true
}

/// The place that a key moves the caret to from another one. `step` is 0 letter, 1 word, 2 line, 3 end of the line, 4 end of the
/// text. `goal` is the column in the viewport that a move by lines keeps, or NaN. False at the end of the text.
/// # Safety
/// `engine` must be live, and `place` must hold 2 numbers. The new place goes there.
#[no_mangle]
pub unsafe extern "C" fn vgcss_step_text(engine: *mut Engine, place: *mut [u32; 2], step: u32, forward: bool, goal: f32) -> bool {
    let engine = &mut *engine;
    let step = match step {
        0 => Step::Letter,
        1 => Step::Word,
        2 => Step::Line,
        3 => Step::LineEdge,
        _ => Step::End,
    };
    let goal = Some(goal).filter(|x| !x.is_nan());
    let Some(next) = engine.spot_of_units(*place).and_then(|from| engine.step_from(from, step, forward, goal)) else { return false };
    *place = engine.units_of_spot(next);
    true
}

/// Fills at most `capacity` boxes of the text between two places, and returns how many there are.
/// # Safety
/// `engine` must be live, `ends` must hold 4 numbers, and `out` the boxes.
#[no_mangle]
pub unsafe extern "C" fn vgcss_text_rects(engine: *mut Engine, ends: *const [u32; 4], out: *mut [f32; 4], capacity: usize) -> usize {
    let rects = (*engine).text_rects(*ends);
    std::ptr::copy_nonoverlapping(rects.as_ptr(), out, rects.len().min(capacity));
    rects.len()
}

/// `getComputedStyle`: `pseudo` is 0 for the element, 1 for `::before` and 2 for `::after`. The text lives until the next call.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_computed(engine: *mut Engine, id: u32, name: *const u8, name_length: usize, pseudo: u32, data: *mut *const u8, length: *mut usize) {
    let engine = &mut *engine;
    let name = std::str::from_utf8(bytes(name, name_length)).unwrap_or("");
    engine.answer = engine.computed(id, name, pseudo.min(2) as u8);
    *data = engine.answer.as_ptr();
    *length = engine.answer.len();
}

/// The host has a picture of this size for the node, or none (`width` below 0). Returns whether the node exists.
/// # Safety
/// `engine` must be live.
#[no_mangle]
pub unsafe extern "C" fn vgcss_set_picture(engine: *mut Engine, id: u32, width: f32, height: f32) -> bool {
    (*engine).set_picture(id, (width >= 0.0).then_some([width, height]))
}

/// What the host has to do for the pictures of `background-image`, as JSON; false when there is nothing.
/// # Safety
/// `engine` must be live, and pointers must hold what their length says.
#[no_mangle]
pub unsafe extern "C" fn vgcss_next_backdrop(engine: *mut Engine, data: *mut *const u8, length: *mut usize) -> bool {
    let engine = &mut *engine;
    let Some(json) = engine.backdrops.next() else { return false };
    engine.answer = json;
    *data = engine.answer.as_ptr();
    *length = engine.answer.len();
    true
}

/// The host has the picture of a background, with its size in CSS pixels. Returns whether a box still wants it.
/// # Safety
/// `engine` must be live.
#[no_mangle]
pub unsafe extern "C" fn vgcss_set_backdrop(engine: *mut Engine, id: u32, width: f32, height: f32) -> bool {
    (*engine).set_backdrop(id, [width, height])
}

/// The host has a control for the node, or none. Returns whether the node exists.
/// # Safety
/// `engine` must be live.
#[no_mangle]
pub unsafe extern "C" fn vgcss_set_control(engine: *mut Engine, id: u32, on: bool) -> bool {
    (*engine).set_hosted(id, crate::engine::hosted::CONTROL, on)
}

/// Item of a node with a control, or 0 when it shows nothing. Writes x, y, width and height of the content box
/// in the item, then the matrix from the item to the viewport.
/// # Safety
/// `engine` must be live and `out` must hold ten floats.
#[no_mangle]
pub unsafe extern "C" fn vgcss_slot(engine: *const Engine, id: u32, out: *mut f32) -> u32 {
    let engine = &*engine;
    let Some((item, rect, matrix)) = engine.slot(id) else { return 0 };
    std::ptr::copy_nonoverlapping(rect.as_ptr(), out, 4);
    std::ptr::copy_nonoverlapping(matrix.as_ptr(), out.add(4), 6);
    item
}

/// Gives back the memory of up to `most` boxes and nodes that are gone. Returns how many still wait.
/// # Safety
/// `engine` must be live.
#[no_mangle]
pub unsafe extern "C" fn vgcss_sweep(engine: *mut Engine, most: usize) -> usize {
    (*engine).sweep(most)
}

#[no_mangle]
pub extern "C" fn vgcss_heap_bytes() -> usize {
    crate::heap::live()
}
