//! The network side of `RTCPeerConnection`: ICE, DTLS, SRTP and data channels from str0m, TURN from
//! turn-client-proto. `Peer` has no input or output of its own, `net` gives it sockets and a thread, and `ffi` is
//! what the GDExtension calls. The rules of the JavaScript API are in the TypeScript part of the package.

mod channels;
mod description;
pub mod ffi;
mod net;
mod peer;
mod protocol;
mod relay;
mod servers;
mod stun;

pub use net::Handle;
pub use peer::{Action, Peer};
pub use protocol::{Command, Event};

/// Number of a socket. `Peer` counts, `net` opens them.
pub type LinkId = usize;
