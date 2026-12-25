//! The data channels: names for JavaScript, and a queue for what str0m does not take yet.

use crate::protocol::{ChannelInit, Event};
use serde_json::{Value, json};
use std::collections::VecDeque;
use str0m::change::SdpApi;
use str0m::channel::{ChannelConfig, ChannelData, ChannelId, Reliability};
use str0m::error::SctpError;
use str0m::{Rtc, RtcError};

/// str0m takes a message only when it fits in the free part of this, and a message has up to 256 KiB.
pub const BUFFER: usize = 1024 * 1024;
/// str0m writes the label and the protocol in a packet of 1500 bytes that has 12 bytes of its own.
const MAX_NAMES: usize = 1488;

#[derive(Clone, Copy, PartialEq)]
enum State {
    Opening,
    Open,
    /// str0m knows that it ends.
    Ending,
}

struct Channel {
    key: u32,
    id: ChannelId,
    label: String,
    protocol: String,
    /// The stream of a channel that both sides open themselves.
    negotiated: Option<u16>,
    state: State,
    /// `close()` was called. What is in the queue still goes out.
    closing: bool,
    queue: VecDeque<(bool, Vec<u8>)>,
    /// Bytes in the queue and in str0m, as JavaScript knows them.
    buffered: usize,
    sent: (u64, u64),
    received: (u64, u64),
}

impl Channel {
    fn new(key: u32, id: ChannelId, label: String, protocol: String, negotiated: Option<u16>, state: State) -> Channel {
        Channel { key, id, label, protocol, negotiated, state, closing: false, queue: VecDeque::new(), buffered: 0, sent: (0, 0), received: (0, 0) }
    }

    /// Says that the channel is open, once.
    fn start(&mut self, rtc: &mut Rtc, events: &mut VecDeque<Event>) {
        if self.state == State::Opening {
            self.state = State::Open;
            let stream = rtc.direct_api().sctp_stream_id_by_channel_id(self.id);
            events.push_back(Event::Json(json!({ "type": "channelOpen", "key": self.key, "stream": stream })));
        }
    }

    fn queued(&self) -> usize {
        self.queue.iter().map(|(_, data)| data.len()).sum()
    }
}

pub struct Channels {
    list: Vec<Channel>,
    next_key: u32,
    /// The number for the next channel of `add_line()`.
    unused: u16,
    /// The channels of `add_line()`.
    hidden: Vec<ChannelId>,
}

fn config(init: &ChannelInit) -> ChannelConfig {
    ChannelConfig {
        label: init.label.clone(),
        ordered: init.ordered,
        reliability: match (init.max_packet_life_time, init.max_retransmits) {
            (Some(lifetime), _) => Reliability::MaxPacketLifetime { lifetime },
            (None, Some(retransmits)) => Reliability::MaxRetransmits { retransmits },
            (None, None) => Reliability::Reliable,
        },
        negotiated: init.negotiated,
        protocol: init.protocol.clone(),
    }
}

fn limits(reliability: &Reliability) -> (Option<u16>, Option<u16>) {
    match reliability {
        Reliability::Reliable => (None, None),
        Reliability::MaxPacketLifetime { lifetime } => (None, Some(*lifetime)),
        Reliability::MaxRetransmits { retransmits } => (Some(*retransmits), None),
    }
}

impl Channels {
    pub fn new() -> Channels {
        Channels { list: vec![], next_key: 1, unused: u16::MAX, hidden: vec![] }
    }

    /// Asks for the `m=application` line. str0m has it only together with a channel, and it keeps the channel when nobody
    /// answers the offer. So this channel is none of the app: nothing uses it, and its number is one that an app cannot
    /// ask for. The next offers count down from there. The JavaScript part leaves the last 1024 numbers to them. False when
    /// there is no number left.
    pub fn add_line(&mut self, api: &mut SdpApi) -> bool {
        if self.unused == 0 {
            return false;
        }
        self.hidden.push(api.add_channel_with_config(ChannelConfig { negotiated: Some(self.unused), ..Default::default() }));
        self.unused -= 1;
        true
    }

    /// Opens a channel of this side, or says that it is closed when there cannot be such a channel.
    pub fn open(&mut self, rtc: &mut Rtc, init: &ChannelInit, events: &mut VecDeque<Event>) {
        // The JavaScript part refuses these already. It cannot know a stream that the other side has just taken. str0m
        // would end the process.
        let taken = init.negotiated.is_some_and(|stream| {
            stream > self.unused || rtc.direct_api().channel_id_by_sctp_stream_id(stream).is_some() || self.list.iter().any(|channel| channel.negotiated == Some(stream))
        });
        if taken || init.label.len() + init.protocol.len() > MAX_NAMES {
            let reason = if taken { "its id is in use" } else { "its label and its protocol are too long" };
            events.push_back(Event::Json(json!({ "type": "log", "text": format!("A data channel cannot open: {reason}") })));
            events.push_back(Event::Json(json!({ "type": "channelClosed", "key": init.key })));
            return;
        }
        let id = rtc.direct_api().create_data_channel(config(init));
        self.list.push(Channel::new(init.key, id, init.label.clone(), init.protocol.clone(), init.negotiated, State::Opening));
    }

    pub fn opened(&mut self, rtc: &mut Rtc, id: ChannelId, label: String, events: &mut VecDeque<Event>) {
        if self.hidden.contains(&id) || self.list.iter().any(|channel| channel.id == id) {
            // `flush()` finds the channels of this side.
            return;
        }
        let stream = rtc.direct_api().sctp_stream_id_by_channel_id(id);
        let config = rtc.channel(id).and_then(|channel| channel.config().cloned()).unwrap_or_default();
        let (max_retransmits, max_packet_life_time) = limits(&config.reliability);
        let key = self.next_key;
        self.next_key += 2;
        self.list.push(Channel::new(key, id, label.clone(), config.protocol.clone(), None, State::Open));
        events.push_back(Event::Json(json!({
            "type": "channel",
            "key": key,
            "stream": stream,
            "label": label,
            "protocol": config.protocol,
            "ordered": config.ordered,
            "maxRetransmits": max_retransmits,
            "maxPacketLifeTime": max_packet_life_time,
        })));
    }

    pub fn received(&mut self, rtc: &mut Rtc, data: ChannelData, events: &mut VecDeque<Event>) {
        if let Some(channel) = self.list.iter_mut().find(|channel| channel.id == data.id) {
            // The other side can send as soon as it knows the channel, and `flush()` comes only after many packets.
            channel.start(rtc, events);
            channel.received.0 += 1;
            channel.received.1 += data.data.len() as u64;
            events.push_back(Event::Data { key: channel.key, binary: data.binary, data: data.data });
        }
    }

    pub fn send(&mut self, key: u32, binary: bool, data: Vec<u8>) {
        if let Some(channel) = self.list.iter_mut().find(|channel| channel.key == key && !channel.closing) {
            channel.buffered += data.len();
            channel.queue.push_back((binary, data));
        }
    }

    pub fn close(&mut self, key: u32) {
        if let Some(channel) = self.list.iter_mut().find(|channel| channel.key == key) {
            channel.closing = true;
        }
    }

    /// The other side closed it, or the closing of this side is over.
    pub fn closed(&mut self, id: ChannelId, events: &mut VecDeque<Event>) {
        if let Some(at) = self.list.iter().position(|channel| channel.id == id) {
            let channel = self.list.remove(at);
            events.push_back(Event::Json(json!({ "type": "channelClosed", "key": channel.key })));
        }
    }

    pub fn close_all(&mut self, rtc: &mut Rtc, events: &mut VecDeque<Event>) {
        for channel in self.list.drain(..) {
            // The connection can go on without them.
            rtc.direct_api().close_data_channel(channel.id);
            events.push_back(Event::Json(json!({ "type": "channelClosed", "key": channel.key })));
        }
    }

    /// Hands over what str0m takes and tells JavaScript what has left the buffers. True when something moved.
    pub fn flush(&mut self, rtc: &mut Rtc, events: &mut VecDeque<Event>) -> bool {
        let mut moved = false;
        for channel in self.list.iter_mut().filter(|channel| channel.state != State::Ending) {
            if rtc.channel(channel.id).is_some() {
                // str0m has an event for this, but not when the other side used the stream first.
                channel.start(rtc, events);
            }
            let Some(mut out) = rtc.channel(channel.id) else { continue };
            while let Some((binary, data)) = channel.queue.front() {
                match out.write(*binary, data) {
                    Ok(true) => {
                        channel.sent.0 += 1;
                        channel.sent.1 += data.len() as u64;
                        channel.queue.pop_front();
                        moved = true;
                    }
                    Ok(false) if data.len() <= BUFFER => break,
                    // The connection is ending. That has an event of its own.
                    Err(RtcError::Sctp(SctpError::WriteBeforeEstablished)) => break,
                    // It will never go. The channel promises every message in its order, so nothing can follow.
                    result => {
                        let reason = result.map_or_else(|error| error.to_string(), |_| "it is too large".into());
                        events.push_back(Event::Json(json!({ "type": "log", "text": format!("A data channel ends, because a message of {} bytes cannot be sent: {reason}", data.len()) })));
                        channel.queue.clear();
                        channel.closing = true;
                    }
                }
            }
            let buffered = channel.queued() + out.buffered_amount();
            if buffered < channel.buffered {
                events.push_back(Event::Json(json!({ "type": "channelSent", "key": channel.key, "bytes": channel.buffered - buffered })));
                channel.buffered = buffered;
            }
            if channel.closing && buffered == 0 {
                channel.state = State::Ending;
                rtc.direct_api().close_data_channel(channel.id);
                moved = true;
            }
        }
        moved
    }

    /// The numbers of all channels, also of the ones that wait for the connection.
    pub fn stats(&self, waiting: &[ChannelInit]) -> Vec<Value> {
        let entry = |key: u32, label: &str, protocol: &str, sent: (u64, u64), received: (u64, u64)| {
            json!({
                "key": key,
                "label": label,
                "protocol": protocol,
                "messagesSent": sent.0,
                "bytesSent": sent.1,
                "messagesReceived": received.0,
                "bytesReceived": received.1,
            })
        };
        let known = self.list.iter().map(|channel| entry(channel.key, &channel.label, &channel.protocol, channel.sent, channel.received));
        known.chain(waiting.iter().map(|init| entry(init.key, &init.label, &init.protocol, (0, 0), (0, 0)))).collect()
    }
}
