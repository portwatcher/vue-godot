//! The network side of `RTCPeerConnection`: ICE, DTLS, SRTP and data channels from str0m, TURN from
//! turn-client-proto, the jitter buffer of the sound from neteq. `Peer` has no input or output of its own, `net` gives it
//! sockets and a thread, and `ffi` is what the GDExtension calls. The rules of the JavaScript API are in the TypeScript
//! part of the package.

mod audio;
mod channels;
mod clock;
mod decoding;
mod description;
pub mod ffi;
mod microphone;
mod net;
mod peer;
mod protocol;
mod relay;
mod servers;
mod stun;
mod video;

pub use audio::AudioSink;
pub use clock::micros;
pub use decoding::on_threads;
pub use net::Handle;
pub use peer::{Action, Peer};
pub use protocol::{Command, Event};
pub use video::{Decoder, Image, OpenDecoder, Output, Picture, VideoSink};

/// Number of a socket. `Peer` counts, `net` opens them.
pub type LinkId = usize;
