//! The messages between the JavaScript part and the core. `src/native.ts` has the same types.

use crate::servers::Entry;
use serde::Deserialize;
use serde_json::{Value, json};

/// The name of a request. Its answer is an event of the type `reply` with the same name.
pub type RequestId = u32;

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Command {
    Configure {
        servers: Vec<Entry>,
        relay_only: bool,
        /// The certificate authorities as PEM, only when a server needs TLS.
        certificates: Option<String>,
    },
    CreateOffer {
        id: RequestId,
        media: Vec<MediaLine>,
        ice_restart: bool,
    },
    /// Only reads the offer, so that a wrong one fails in `setRemoteDescription()`.
    CheckOffer { id: RequestId, sdp: String },
    AcceptOffer { id: RequestId, sdp: String },
    AcceptAnswer { id: RequestId, sdp: String },
    Rollback,
    Gather,
    AddCandidate { id: RequestId, candidate: String },
    OpenChannel(ChannelInit),
    CloseChannel { key: u32 },
    Stats { id: RequestId },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaLine {
    /// None for a line that was not in an offer before.
    pub mid: Option<String>,
    pub kind: Kind,
    pub direction: Direction,
    pub stream: Option<String>,
    pub track: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Audio,
    Video,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    Sendrecv,
    Sendonly,
    Recvonly,
    Inactive,
}

impl From<Direction> for str0m::media::Direction {
    fn from(direction: Direction) -> Self {
        match direction {
            Direction::Sendrecv => Self::SendRecv,
            Direction::Sendonly => Self::SendOnly,
            Direction::Recvonly => Self::RecvOnly,
            Direction::Inactive => Self::Inactive,
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelInit {
    /// JavaScript counts even numbers. Channels of the other side get odd ones.
    pub key: u32,
    pub label: String,
    pub protocol: String,
    pub ordered: bool,
    pub max_retransmits: Option<u16>,
    pub max_packet_life_time: Option<u16>,
    /// The stream of a channel that both sides open themselves.
    pub negotiated: Option<u16>,
}

#[derive(Debug, PartialEq)]
pub enum Event {
    Json(Value),
    /// A message of a data channel.
    Data { key: u32, binary: bool, data: Vec<u8> },
}

/// Why a request failed, as the name of a DOMException and a text.
pub struct Failure(pub &'static str, pub String);

impl Event {
    pub fn reply(id: RequestId, result: Result<Value, Failure>) -> Event {
        Event::Json(match result {
            Ok(value) => json!({ "type": "reply", "id": id, "value": value }),
            Err(Failure(name, message)) => json!({ "type": "reply", "id": id, "error": { "name": name, "message": message } }),
        })
    }
}
