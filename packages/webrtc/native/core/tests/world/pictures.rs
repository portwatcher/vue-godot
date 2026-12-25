//! A camera that makes something like H.264, and a decoder that checks it.

use std::cell::Cell;
use std::ffi::c_void;
use std::sync::Arc;
use std::time::Instant;
use vuegodot_webrtc_core::{Decoder, Image, OpenDecoder, Output, Picture};

thread_local! {
    /// Images that nobody has released. Each test has its own thread.
    pub static IMAGES: Cell<usize> = const { Cell::new(0) };
    /// What the decoder makes from now on.
    pub static SIZE: Cell<(u32, u32)> = const { Cell::new((1280, 720)) };
    /// The decoder makes no picture from the next unit, and tells it later.
    pub static BROKEN: Cell<bool> = const { Cell::new(false) };
    /// The time in the world, for the decoder.
    pub static NOW: Cell<Option<Instant>> = const { Cell::new(None) };
}

unsafe extern "C" fn release(_: *mut c_void) {
    IMAGES.set(IMAGES.get() - 1);
}

/// Decodes only when each unit follows the one before.
struct Checker {
    output: Arc<Output>,
    last: Option<u8>,
}

pub fn decoder() -> Arc<OpenDecoder> {
    Arc::new(|output| Some(Box::new(Checker { output, last: None })))
}

/// An access unit of about this many bytes. `count` is inside, for the checker.
pub fn unit(count: u8, is_key: bool, size: usize) -> Vec<u8> {
    let nal = |kind: u8, body: &[u8]| [&[0, 0, 0, 1, kind], body].concat();
    let body = [&[0x88, count.max(4)], &vec![0x55; size][..]].concat();
    if is_key {
        // Sequence and picture parameters, as an encoder makes them, and an IDR slice.
        [nal(0x67, &[0x42, 0xe0, 0x1f, 0x8c, 0x8d, 0x40, 0x50, 0x1e, 0xd0]), nal(0x68, &[0xce, 0x3c, 0x80]), nal(0x65, &body)].concat()
    } else {
        nal(0x41, &body)
    }
}

impl Decoder for Checker {
    fn decode(&mut self, unit: &[u8], ticks: i64) -> bool {
        let slice = unit.windows(5).position(|part| part[..4] == [0, 0, 0, 1] && [0x65, 0x41].contains(&part[4])).expect("a slice");
        let (is_key, count) = (unit[slice + 4] == 0x65, unit[slice + 6]);
        assert!(is_key || self.last.is_some_and(|last| last + 1 == count), "picture {count} after {:?}", self.last);
        self.last = Some(count);
        if BROKEN.take() {
            self.output.picture(None, NOW.get().unwrap());
            return true;
        }
        IMAGES.set(IMAGES.get() + 1);
        let image = Arc::new(Image::new(std::ptr::null_mut(), release));
        let (width, height) = SIZE.get();
        self.output.picture(Some(Picture { ticks, width, height, image }), NOW.get().unwrap());
        true
    }
}
