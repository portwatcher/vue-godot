//! C ABI for the GDExtension shell. See `native/src/core.h`.

use crate::dom::{Kind, NONE};
use crate::engine::{Engine, Env, Stats};
use crate::host::{BoxPaint, Host, ItemState, Run, Seg};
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
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Vtable {
    user: *mut c_void,
    font: extern "C" fn(*mut c_void, *const u8, usize, u16, bool) -> u32,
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
}

struct ForeignHost {
    table: Vtable,
    segs: Vec<Seg>,
}

impl Host for ForeignHost {
    fn font(&mut self, family: &str, weight: u16, italic: bool) -> u32 {
        (self.table.font)(self.table.user, family.as_ptr(), family.len(), weight, italic)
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
    fn clear_item(&mut self, item: u32) {
        (self.table.clear_item)(self.table.user, item);
    }
    fn draw_box(&mut self, item: u32, paint: &BoxPaint) {
        (self.table.draw_box)(self.table.user, item, paint);
    }
    fn draw_text(&mut self, item: u32, seg: u32, x: f32, baseline: f32, color: Rgba) {
        (self.table.draw_text)(self.table.user, item, seg, x, baseline, &color);
    }
}

/// Opcodes of the change batch. Keep in step with `src/ops.ts`.
mod op {
    pub const CREATE_ELEMENT: u8 = 1;
    pub const CREATE_TEXT: u8 = 2;
    pub const CREATE_COMMENT: u8 = 3;
    pub const INSERT: u8 = 4;
    pub const REMOVE: u8 = 5;
    pub const SET_TEXT: u8 = 6;
    pub const SET_ATTRIBUTE: u8 = 7;
    pub const REMOVE_ATTRIBUTE: u8 = 8;
    pub const SET_ROOT: u8 = 9;
    pub const SET_STATE: u8 = 10;
    pub const NATURAL_SIZE: u8 = 11;
    pub const DETACH: u8 = 12;
}

struct Batch<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> Batch<'a> {
    fn u32(&mut self) -> Option<u32> {
        let bytes = self.data.get(self.pos..self.pos + 4)?;
        self.pos += 4;
        Some(u32::from_le_bytes(bytes.try_into().ok()?))
    }
    fn str(&mut self) -> Option<&'a str> {
        let length = self.u32()? as usize;
        let bytes = self.data.get(self.pos..self.pos.checked_add(length)?)?;
        self.pos += length;
        std::str::from_utf8(bytes).ok()
    }
}

/// Applies a batch. Returns the number of operations, or `None` for a malformed batch.
pub fn apply(engine: &mut Engine, data: &[u8]) -> Option<u32> {
    let mut batch = Batch { data, pos: 0 };
    let mut count = 0;
    while batch.pos < data.len() {
        let code = data[batch.pos];
        batch.pos += 1;
        let id = batch.u32()?;
        match code {
            op::CREATE_ELEMENT => engine.create_element(id, batch.str()?),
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
                let name = batch.str()?;
                engine.set_attribute(id, name, Some(batch.str()?));
            }
            op::REMOVE_ATTRIBUTE => engine.set_attribute(id, batch.str()?, None),
            op::SET_ROOT => engine.set_root(id),
            op::SET_STATE => {
                let (bits, on) = (batch.u32()?, batch.u32()?);
                engine.set_state(id, bits, on != 0);
            }
            op::NATURAL_SIZE => {
                let (width, height) = (f32::from_bits(batch.u32()?), f32::from_bits(batch.u32()?));
                engine.set_natural_size(id, width, height);
            }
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

/// # Safety
/// `engine` must be live.
#[no_mangle]
pub unsafe extern "C" fn vgcss_set_env(engine: *mut Engine, width: f32, height: f32, dark: bool, reduced_motion: bool, hover: bool) {
    (*engine).set_env(Env { width, height, dark, reduced_motion, hover });
}

/// Returns the number of operations applied, or -1 for a malformed batch.
/// # Safety
/// `engine` must be live and `data` must hold `length` bytes.
#[no_mangle]
pub unsafe extern "C" fn vgcss_apply(engine: *mut Engine, data: *const u8, length: usize) -> i32 {
    apply(&mut *engine, bytes(data, length)).map_or(-1, |n| n as i32)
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

#[no_mangle]
pub extern "C" fn vgcss_heap_bytes() -> usize {
    crate::heap::live()
}
