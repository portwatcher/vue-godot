//! The data channels: names for JavaScript, and a queue for what str0m does not take yet.

use crate::protocol::{ChannelInit, Event};
use serde_json::{Value, json};
use std::collections::VecDeque;
use str0m::Rtc;
use str0m::channel::{ChannelConfig, ChannelData, ChannelId, Reliability};

struct Channel {
    key: u32,
    id: ChannelId,
    label: String,
    protocol: String,
    open: bool,
    /// `close()` was called. What is in the queue still goes out.
    closing: bool,
    queue: VecDeque<(bool, Vec<u8>)>,
    /// Bytes in the queue and in str0m, as JavaScript knows them.
    buffered: usize,
    sent: (u64, u64),
    received: (u64, u64),
}

impl Channel {
    fn queued(&self) -> usize {
        self.queue.iter().map(|(_, data)| data.len()).sum()
    }
}

pub struct Channels {
    list: Vec<Channel>,
    next_key: u32,
}

pub fn config(init: &ChannelInit) -> ChannelConfig {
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
        Channels { list: vec![], next_key: 1 }
    }

    /// A channel of this side. It opens when the other side has answered.
    pub fn add(&mut self, init: &ChannelInit, id: ChannelId) {
        self.list.push(Channel {
            key: init.key,
            id,
            label: init.label.clone(),
            protocol: init.protocol.clone(),
            open: false,
            closing: false,
            queue: VecDeque::new(),
            buffered: 0,
            sent: (0, 0),
            received: (0, 0),
        });
    }

    pub fn opened(&mut self, rtc: &mut Rtc, id: ChannelId, label: String, events: &mut VecDeque<Event>) {
        let stream = rtc.direct_api().sctp_stream_id_by_channel_id(id);
        if let Some(channel) = self.list.iter_mut().find(|channel| channel.id == id) {
            channel.open = true;
            events.push_back(Event::Json(json!({ "type": "channelOpen", "key": channel.key, "stream": stream })));
            return;
        }
        let config = rtc.channel(id).and_then(|channel| channel.config().cloned()).unwrap_or_default();
        let (max_retransmits, max_packet_life_time) = limits(&config.reliability);
        let key = self.next_key;
        self.next_key += 2;
        self.list.push(Channel {
            key,
            id,
            label: label.clone(),
            protocol: config.protocol.clone(),
            open: true,
            closing: false,
            queue: VecDeque::new(),
            buffered: 0,
            sent: (0, 0),
            received: (0, 0),
        });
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

    pub fn received(&mut self, data: ChannelData, events: &mut VecDeque<Event>) {
        if let Some(channel) = self.list.iter_mut().find(|channel| channel.id == data.id) {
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

    pub fn close_all(&mut self, events: &mut VecDeque<Event>) {
        for channel in self.list.drain(..) {
            events.push_back(Event::Json(json!({ "type": "channelClosed", "key": channel.key })));
        }
    }

    /// Hands over what str0m takes and tells JavaScript what has left the buffers. True when something moved.
    pub fn flush(&mut self, rtc: &mut Rtc, events: &mut VecDeque<Event>) -> bool {
        let mut moved = false;
        for channel in self.list.iter_mut().filter(|channel| channel.open) {
            let Some(mut out) = rtc.channel(channel.id) else { continue };
            while let Some((binary, data)) = channel.queue.front() {
                if !matches!(out.write(*binary, data), Ok(true)) {
                    break;
                }
                channel.sent.0 += 1;
                channel.sent.1 += data.len() as u64;
                channel.queue.pop_front();
                moved = true;
            }
            let buffered = channel.queued() + out.buffered_amount();
            if buffered < channel.buffered {
                events.push_back(Event::Json(json!({ "type": "channelSent", "key": channel.key, "bytes": channel.buffered - buffered })));
                channel.buffered = buffered;
            }
            if channel.closing && buffered == 0 {
                channel.open = false;
                rtc.direct_api().close_data_channel(channel.id);
                moved = true;
            }
        }
        moved
    }

    pub fn stats(&self) -> Vec<Value> {
        self.list
            .iter()
            .map(|channel| {
                json!({
                    "key": channel.key,
                    "label": channel.label,
                    "protocol": channel.protocol,
                    "messagesSent": channel.sent.0,
                    "bytesSent": channel.sent.1,
                    "messagesReceived": channel.received.0,
                    "bytesReceived": channel.received.1,
                })
            })
            .collect()
    }
}
