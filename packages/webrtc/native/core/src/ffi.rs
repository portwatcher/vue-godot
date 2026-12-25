//! The C interface for `native/src/core.h`. No panic gets through to C++, where it would end the process.

use crate::net::{Handle, finish};
use crate::protocol::Event;
use std::panic::{AssertUnwindSafe, catch_unwind};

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
        Handle::new().map_or(std::ptr::null_mut(), |handle| Box::into_raw(Box::new(Connection { handle, current: vec![] })))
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
