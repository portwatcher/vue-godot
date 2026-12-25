//! The C interface for `native/src/core.h`. No panic gets through to C++, where it would end the process.

use crate::audio::AudioSink;
use crate::decoding::on_threads;
use crate::net::{Handle, finish};
use crate::protocol::Event;
use crate::video::{Decoder, Image, Output, Picture, VideoSink};
use std::ffi::c_void;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::{Arc, OnceLock};
use std::time::Instant;

fn guard<T>(otherwise: T, work: impl FnOnce() -> T) -> T {
    catch_unwind(AssertUnwindSafe(work)).unwrap_or(otherwise)
}

pub struct Connection {
    handle: Handle,
    /// The event that the shell reads now.
    current: Vec<u8>,
}

#[repr(C)]
pub struct VgwEvent {
    /// 0 for JSON, 1 for text and 2 for bytes of a data channel.
    kind: u32,
    key: u32,
    /// Stays valid until the next call with this connection.
    data: *const u8,
    length: usize,
}

/// # Safety
/// `data` has `length` bytes, or `length` is 0.
unsafe fn bytes<'a>(data: *const u8, length: usize) -> &'a [u8] {
    if length == 0 { &[] } else { unsafe { std::slice::from_raw_parts(data, length) } }
}

/// Null when the system gives no thread or no socket.
#[unsafe(no_mangle)]
pub extern "C" fn vgw_open() -> *mut Connection {
    guard(std::ptr::null_mut(), || {
        let decoder = if DECODER.get().is_some() { on_threads(open_decoder) } else { Arc::new(|_| None) };
        Handle::new(decoder).map_or(std::ptr::null_mut(), |handle| Box::into_raw(Box::new(Connection { handle, current: vec![] })))
    })
}

/// False when the text is not a command.
///
/// # Safety
/// `connection` is from `vgw_open` and not closed. `json` has `length` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vgw_command(connection: *mut Connection, json: *const u8, length: usize) -> bool {
    let (connection, json) = unsafe { (&*connection, bytes(json, length)) };
    guard(false, || serde_json::from_slice(json).map(|command| connection.handle.command(command)).is_ok())
}

/// # Safety
/// As for `vgw_command`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vgw_send(connection: *mut Connection, key: u32, binary: bool, data: *const u8, length: usize) {
    let (connection, data) = unsafe { (&*connection, bytes(data, length)) };
    guard((), || connection.handle.send(key, binary, data.to_vec()));
}

/// False when there is no event.
///
/// # Safety
/// As for `vgw_command`. `event` can be written.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vgw_next(connection: *mut Connection, event: *mut VgwEvent) -> bool {
    let connection = unsafe { &mut *connection };
    let (kind, key) = match guard(None, || connection.handle.next()) {
        None => return false,
        Some(Event::Json(value)) => {
            connection.current = value.to_string().into_bytes();
            (0, 0)
        }
        Some(Event::Data { key, binary, data }) => {
            connection.current = data;
            (if binary { 2 } else { 1 }, key)
        }
    };
    unsafe { event.write(VgwEvent { kind, key, data: connection.current.as_ptr(), length: connection.current.len() }) };
    true
}

/// Sends the goodbye from the thread of the connection and returns at once.
///
/// # Safety
/// `connection` is from `vgw_open` and not used again.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vgw_close(connection: *mut Connection) {
    let connection = unsafe { Box::from_raw(connection) };
    guard((), || drop(connection));
}

/// Waits for the threads of closed connections, before the library goes away.
#[unsafe(no_mangle)]
pub extern "C" fn vgw_shutdown() {
    guard((), finish);
}

// ---- Pictures ----

/// The decoder of the system, from the shell.
#[repr(C)]
#[derive(Clone, Copy)]
pub struct VgwDecoder {
    /// Null when there is none. The decoder gives every picture to `vgw_decoded`, from any thread.
    open: unsafe extern "C" fn(output: *const Output) -> *mut c_void,
    decode: unsafe extern "C" fn(decoder: *mut c_void, unit: *const u8, length: usize, ticks: i64) -> bool,
    /// After this there are no more calls of `vgw_decoded`.
    close: unsafe extern "C" fn(decoder: *mut c_void),
    release: unsafe extern "C" fn(image: *mut c_void),
}

#[repr(C)]
pub struct VgwPicture {
    image: *mut c_void,
    /// Keeps the image: `vgw_let_go`.
    owner: *const Image,
    width: u32,
    height: u32,
}

static DECODER: OnceLock<VgwDecoder> = OnceLock::new();

struct SystemDecoder {
    system: VgwDecoder,
    handle: *mut c_void,
    /// The decoder has its address.
    _output: Arc<Output>,
}

// SAFETY: only one thread at a time uses a decoder, and the shell does not care which one.
unsafe impl Send for SystemDecoder {}

impl Decoder for SystemDecoder {
    fn decode(&mut self, unit: &[u8], ticks: i64) -> bool {
        unsafe { (self.system.decode)(self.handle, unit.as_ptr(), unit.len(), ticks) }
    }
}

impl Drop for SystemDecoder {
    fn drop(&mut self) {
        unsafe { (self.system.close)(self.handle) }
    }
}

fn open_decoder(output: Arc<Output>) -> Option<Box<dyn Decoder>> {
    let system = *DECODER.get()?;
    let handle = unsafe { (system.open)(Arc::as_ptr(&output)) };
    (!handle.is_null()).then(|| Box::new(SystemDecoder { system, handle, _output: output }) as Box<dyn Decoder>)
}

/// Call it before the first connection.
///
/// # Safety
/// The functions keep to what `VgwDecoder` says.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vgw_set_decoder(decoder: *const VgwDecoder) {
    let _ = DECODER.set(unsafe { *decoder });
}

/// `image` is null for a unit that gave no picture.
///
/// # Safety
/// `output` is the one of a decoder that is open. The image now belongs to the core.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vgw_decoded(output: *const Output, image: *mut c_void, ticks: i64, width: u32, height: u32) {
    let output = unsafe { &*output };
    guard((), || {
        let picture = match DECODER.get() {
            Some(system) if !image.is_null() => Some(Picture { ticks, width, height, image: Arc::new(Image::new(image, system.release)) }),
            _ => None,
        };
        output.picture(picture, Instant::now());
    });
}

/// The pictures that nobody has let go yet, of all screens. For tests.
#[unsafe(no_mangle)]
pub extern "C" fn vgw_pictures() -> usize {
    Image::count()
}

#[unsafe(no_mangle)]
pub extern "C" fn vgw_screen_open() -> *const VideoSink {
    Arc::into_raw(Arc::default())
}

/// # Safety
/// `screen` is from `vgw_screen_open` and not used again.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vgw_screen_close(screen: *const VideoSink) {
    let screen = unsafe { Arc::from_raw(screen) };
    guard((), || screen.close());
}

/// Another handle to what a pointer from `Arc::into_raw` stands for.
///
/// # Safety
/// The pointer is not closed.
unsafe fn shared<T>(pointer: *const T) -> Arc<T> {
    unsafe {
        Arc::increment_strong_count(pointer);
        Arc::from_raw(pointer)
    }
}

/// Shows the pictures of the line `mid`.
///
/// # Safety
/// `connection` and `screen` are open. `mid` has `length` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vgw_show(connection: *const Connection, mid: *const u8, length: usize, screen: *const VideoSink) {
    let (connection, mid, screen) = unsafe { (&*connection, bytes(mid, length), shared(screen)) };
    guard((), || connection.handle.show(String::from_utf8_lossy(mid).into_owned(), screen));
}

/// The picture then waits for the sound that belongs to it, and the sound for the picture. Null for no sound.
///
/// # Safety
/// `screen` is open, and `speaker` is not free, or null.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vgw_screen_follow(screen: *const VideoSink, speaker: *const AudioSink) {
    let speaker = (!speaker.is_null()).then(|| unsafe { shared(speaker) });
    let screen = unsafe { &*screen };
    guard((), || screen.follow(speaker));
}

/// # Safety
/// `screen` is open.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vgw_screen_delay(screen: *const VideoSink, milliseconds: i32) {
    let screen = unsafe { &*screen };
    guard((), || screen.set_delay(milliseconds));
}

/// The picture to show from now on. False when the old one stays.
///
/// # Safety
/// `screen` is open. `picture` can be written.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vgw_screen_take(screen: *const VideoSink, picture: *mut VgwPicture) -> bool {
    let screen = unsafe { &*screen };
    let Some(taken) = guard(None, || screen.take(Instant::now())) else { return false };
    let image = taken.image.handle();
    unsafe { picture.write(VgwPicture { image, owner: Arc::into_raw(taken.image), width: taken.width, height: taken.height }) };
    true
}

/// # Safety
/// `owner` is from a `VgwPicture` and not used again.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vgw_let_go(owner: *const Image) {
    let owner = unsafe { Arc::from_raw(owner) };
    guard((), || drop(owner));
}

// ---- Sound ----

#[unsafe(no_mangle)]
pub extern "C" fn vgw_speaker_open() -> *const AudioSink {
    Arc::into_raw(Arc::default())
}

/// Gives only silence from now on.
///
/// # Safety
/// `speaker` is from `vgw_speaker_open` and not free.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vgw_speaker_close(speaker: *const AudioSink) {
    let speaker = unsafe { &*speaker };
    guard((), || speaker.close());
}

/// # Safety
/// `speaker` is from `vgw_speaker_open` and not used again.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vgw_speaker_free(speaker: *const AudioSink) {
    let speaker = unsafe { Arc::from_raw(speaker) };
    guard((), || speaker.close());
}

/// Plays the sound of the line `mid`.
///
/// # Safety
/// As for `vgw_show`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vgw_play(connection: *const Connection, mid: *const u8, length: usize, speaker: *const AudioSink) {
    let (connection, mid, speaker) = unsafe { (&*connection, bytes(mid, length), shared(speaker)) };
    guard((), || connection.handle.play(String::from_utf8_lossy(mid).into_owned(), speaker));
}

/// Whether an audio thread asks for the samples.
///
/// # Safety
/// `speaker` is from `vgw_speaker_open` and not free.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vgw_speaker_run(speaker: *const AudioSink, running: bool) {
    let speaker = unsafe { &*speaker };
    guard((), || speaker.play(running));
}

/// `latency` is the time from `vgw_speaker_pull` to the ear in seconds, `milliseconds` the shortest wait in the buffer.
///
/// # Safety
/// `speaker` is from `vgw_speaker_open` and not free.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vgw_speaker_delay(speaker: *const AudioSink, latency: f64, milliseconds: i32) {
    let speaker = unsafe { &*speaker };
    guard((), || {
        speaker.set_latency(latency);
        speaker.set_delay(milliseconds);
    });
}

/// Fills in the next samples at 48 kHz, left and right.
///
/// # Safety
/// `speaker` is from `vgw_speaker_open` and not free. `frames` has room for `count` pairs.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vgw_speaker_pull(speaker: *const AudioSink, frames: *mut [f32; 2], count: usize) {
    if count > 0 {
        let (speaker, frames) = unsafe { (&*speaker, std::slice::from_raw_parts_mut(frames, count)) };
        guard((), || speaker.pull(frames, Instant::now()));
    }
}

/// Sends mono samples of a microphone on the line `mid`.
///
/// # Safety
/// `connection` is open. `mid` has `length` bytes and `samples` has `count` numbers, at any address.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn vgw_speak(connection: *const Connection, mid: *const u8, length: usize, samples: *const u8, count: usize, rate: u32) {
    let (connection, mid, samples) = unsafe { (&*connection, bytes(mid, length), bytes(samples, count * 2)) };
    guard((), || {
        let samples = samples.chunks_exact(2).map(|pair| i16::from_le_bytes([pair[0], pair[1]])).collect();
        connection.handle.speak(String::from_utf8_lossy(mid).into_owned(), samples, rate);
    });
}
