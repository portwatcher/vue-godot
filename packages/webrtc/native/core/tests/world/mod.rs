//! A network with its own clock: two peers, address translation, loss, a STUN server and TURN servers.

// Each test file uses its own part of this.
#![allow(dead_code)]

mod certificates;
pub mod pictures;

use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};
use stun_proto::agent::Transmit;
use stun_proto::types::TransportType;
use stun_proto::types::attribute::XorMappedAddress;
use stun_proto::types::message::{Message, MessageWriteVec};
use stun_proto::types::prelude::*;
use turn_server_proto::api::{TurnServerApi, TurnServerPollRet};
use turn_server_proto::server::TurnServer;
use vuegodot_webrtc_core::{Action, Event, Peer};

pub const STUN: &str = "203.0.113.1:3478";
const LATENCY: Duration = Duration::from_millis(20);

fn address(text: &str) -> SocketAddr {
    text.parse().unwrap()
}

#[derive(Clone, Copy, PartialEq)]
enum Way {
    Udp,
    Stream,
}

struct Packet {
    at: Instant,
    way: Way,
    from: SocketAddr,
    to: SocketAddr,
    data: Vec<u8>,
}

pub struct Side {
    pub peer: Peer,
    links: HashMap<usize, (Way, SocketAddr, Option<SocketAddr>)>,
    pub events: VecDeque<Event>,
    /// Every event so far, for the tests that look at all of them.
    pub seen: Vec<Value>,
    public: SocketAddr,
    private: SocketAddr,
    next_request: u32,
    /// Checks go out from this port, and everything else from the old one, as Chrome does for some seconds after an ICE
    /// restart.
    pub moved: Option<u16>,
}

struct Turn {
    server: TurnServer,
    listen: SocketAddr,
    way: Way,
    tls: Option<Arc<rustls::ServerConfig>>,
    sessions: HashMap<SocketAddr, rustls::ServerConnection>,
    sockets: Vec<SocketAddr>,
}

/// What the buffer of a socket has room for, about.
const SOCKET_PACKETS: usize = 100;

/// How long a packet takes. None for one that gets lost.
pub type Fate = Box<dyn FnMut(&[u8]) -> Option<Duration>>;

pub struct World {
    start: Instant,
    pub now: Instant,
    packets: Vec<Packet>,
    pub sides: [Side; 2],
    turns: Vec<Turn>,
    /// Whether the private addresses reach each other.
    pub direct: bool,
    /// In per cent, for UDP.
    pub loss: u64,
    /// Packets arrive only at multiples of this time, all that are due together.
    pub batch: Duration,
    pub cut: bool,
    /// The system has stopped this side, as Android does with an app in the background. Its sockets take some packets.
    pub stopped: Option<usize>,
    kept: Vec<Packet>,
    /// Decides about each RTP packet: how much later it comes, or None for never. RTCP does not count.
    pub fate: Option<Fate>,
    seed: u64,
    next_port: u16,
    pub certificates: String,
    pub names: HashMap<&'static str, SocketAddr>,
    /// The names that somebody asked for.
    pub lookups: Vec<String>,
    /// How many of a hundred packets get other bytes. Not the ones to a STUN server or over TLS.
    pub damage: u64,
    /// Bytes that side 0 sent.
    pub sent: usize,
    /// How many packets the TURN servers passed on.
    pub relayed: usize,
}

impl World {
    pub fn new() -> World {
        let start = Instant::now();
        let side = |n: u8| Side {
            peer: Peer::new(start, pictures::decoder()),
            links: HashMap::new(),
            events: VecDeque::new(),
            seen: vec![],
            public: format!("198.51.100.{n}:0").parse().unwrap(),
            private: format!("10.0.{n}.2:0").parse().unwrap(),
            next_request: 1,
            moved: None,
        };
        World {
            start,
            now: start,
            packets: vec![],
            sides: [side(1), side(2)],
            turns: vec![],
            direct: true,
            loss: 0,
            batch: Duration::ZERO,
            cut: false,
            stopped: None,
            kept: vec![],
            fate: None,
            seed: 7,
            next_port: 40000,
            certificates: String::new(),
            names: HashMap::new(),
            lookups: vec![],
            damage: 0,
            sent: 0,
            relayed: 0,
        }
    }

    /// A TURN server for `user` and `pass`. The transport is `udp`, `tcp` or `tls`.
    pub fn add_turn(&mut self, listen: &str, transport: &str) {
        let (kind, way) = if transport == "udp" { (TransportType::Udp, Way::Udp) } else { (TransportType::Tcp, Way::Stream) };
        let mut server = TurnServer::new(kind, address(listen), "test".into());
        server.add_user("user".into(), "pass".into());
        let tls = (transport == "tls").then(|| {
            let (config, authority) = certificates::server("turn.test");
            self.certificates = authority;
            config
        });
        self.turns.push(Turn { server, listen: address(listen), way, tls, sessions: HashMap::new(), sockets: vec![] });
    }

    fn turn_time(&self) -> stun_proto::Instant {
        stun_proto::Instant::from_nanos((self.now - self.start).as_nanos() as i64)
    }

    pub fn tell(&mut self, side: usize, command: Value) {
        self.sides[side].peer.command(serde_json::from_value(command).unwrap(), self.now);
    }

    /// Sends a request and gives its answer: the value or the error.
    pub fn ask(&mut self, side: usize, mut command: Value) -> Result<Value, String> {
        let id = self.sides[side].next_request;
        self.sides[side].next_request += 1;
        command["id"] = json!(id);
        self.tell(side, command);
        self.collect();
        let events = &mut self.sides[side].events;
        let at = events.iter().position(|event| matches!(event, Event::Json(value) if value["type"] == "reply" && value["id"] == id)).expect("an answer");
        let Some(Event::Json(reply)) = events.remove(at) else { unreachable!() };
        match reply.get("error") {
            Some(error) => Err(error["name"].as_str().unwrap().into()),
            None => Ok(reply["value"].clone()),
        }
    }

    fn collect(&mut self) {
        for side in &mut self.sides {
            for event in side.peer.events.drain(..) {
                if let Event::Json(value) = &event {
                    side.seen.push(value.clone());
                }
                side.events.push_back(event);
            }
        }
    }

    fn port(&mut self) -> u16 {
        self.next_port += 1;
        self.next_port
    }

    fn random(&mut self) -> u64 {
        self.seed = self.seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (self.seed >> 33) % 100
    }

    pub fn seed(&mut self, seed: u64) {
        self.seed = seed;
    }

    /// The link of a side to its TURN server.
    pub fn server_link(&self, side: usize) -> usize {
        *self.sides[side].links.iter().find(|link| link.1.2.is_some()).unwrap().0
    }

    /// The TLS servers say goodbye, and send something after that all the same.
    pub fn end_tls(&mut self, more: &[u8]) {
        let mut out = vec![];
        for turn in &mut self.turns {
            for (client, session) in &mut turn.sessions {
                let mut bytes = vec![];
                session.send_close_notify();
                session.write_tls(&mut bytes).unwrap();
                out.push((turn.listen, *client, bytes));
                out.push((turn.listen, *client, more.to_vec()));
            }
        }
        for (from, to, data) in out {
            self.post(Way::Stream, from, to, data);
        }
    }

    /// Other bytes, more bytes or fewer.
    fn damaged(&mut self, mut data: Vec<u8>) -> Vec<u8> {
        for _ in 0..=self.random() % 4 {
            let at = (self.random() * 101 + self.random()) as usize % data.len().max(1);
            match self.random() % 4 {
                0 if data.len() > 1 => data.truncate(at.max(1)),
                1 => data.extend([self.random() as u8; 7]),
                _ => data[at] = (self.random() * 3) as u8,
            }
        }
        data
    }

    fn post(&mut self, way: Way, from: SocketAddr, to: SocketAddr, data: Vec<u8>) {
        if from.ip() == self.sides[0].private.ip() || from.ip() == self.sides[0].public.ip() {
            self.sent += data.len();
        }
        if self.cut || way == Way::Udp && self.random() < self.loss {
            return;
        }
        let data = if self.damage > 0 && to != address(STUN) && self.random() < self.damage { self.damaged(data) } else { data };
        let mut at = self.now + LATENCY;
        // The first byte tells RTP, and the second one RTCP.
        if way == Way::Udp && data.len() > 12 && (128..192).contains(&data[0]) && !(192..224).contains(&data[1]) && let Some(fate) = &mut self.fate {
            let Some(more) = fate(&data) else { return };
            at += more;
        }
        if !self.batch.is_zero() {
            let time = (at - self.start).as_nanos().next_multiple_of(self.batch.as_nanos());
            at = self.start + Duration::from_nanos(time as u64);
        }
        self.packets.push(Packet { at, way, from, to, data });
    }

    fn act(&mut self, at: usize) -> bool {
        let mut again = false;
        while let Some(action) = self.sides[at].peer.actions.pop_front() {
            again = true;
            match action {
                Action::Bind => {
                    if !self.sides[at].links.values().any(|link| link.2.is_none()) {
                        let local = SocketAddr::new(self.sides[at].private.ip(), self.port());
                        let link = self.sides[at].peer.bound(local, self.now);
                        self.sides[at].links.insert(link, (Way::Udp, local, None));
                    }
                    self.sides[at].peer.all_bound();
                }
                Action::Resolve { ticket, host, port, .. } => {
                    self.lookups.push(host.clone());
                    let result = self.names.get(host.as_str()).map(|address| vec![SocketAddr::new(address.ip(), port)]).ok_or("no such name".into());
                    self.sides[at].peer.resolved(ticket, result, self.now);
                }
                Action::Connect { link, tcp, address } => {
                    let local = SocketAddr::new(self.sides[at].private.ip(), self.port());
                    self.sides[at].links.insert(link, (if tcp { Way::Stream } else { Way::Udp }, local, Some(address)));
                    self.sides[at].peer.connected(link, local, self.now);
                }
                Action::Send { link, to, data } => {
                    // A closed link takes nothing.
                    let Some((way, mut local, server)) = self.sides[at].links.get(&link).copied() else { continue };
                    if let (Some(port), 0..=3) = (self.sides[at].moved, data[0]) {
                        local.set_port(port);
                    }
                    let to = server.or(to).unwrap();
                    let inside = to.ip() == self.sides[0].private.ip() || to.ip() == self.sides[1].private.ip();
                    if inside && !self.direct {
                        continue;
                    }
                    // A router that gives each private port the same public port.
                    let from = if inside { local } else { SocketAddr::new(self.sides[at].public.ip(), local.port()) };
                    self.post(way, from, to, data);
                }
                Action::Close(link) => {
                    self.sides[at].links.remove(&link);
                }
            }
        }
        again
    }

    fn deliver(&mut self, packet: Packet) {
        if let Some(at) = self.sides.iter().position(|side| [side.public.ip(), side.private.ip()].contains(&packet.to.ip())) {
            if self.stopped == Some(at) {
                if self.kept.len() < SOCKET_PACKETS {
                    self.kept.push(packet);
                }
                return;
            }
            let side = &mut self.sides[at];
            let link = side.links.iter().find(|(_, link)| link.0 == packet.way && (link.1.port() == packet.to.port() || side.moved == Some(packet.to.port())) && link.2.is_none_or(|server| server == packet.from));
            if let Some(link) = link.map(|(link, _)| *link) {
                side.peer.receive(link, packet.from, &packet.data, self.now);
            }
            return;
        }
        if packet.to == address(STUN) {
            let request = Message::from_bytes(&packet.data).unwrap();
            let mut answer = Message::builder_success(&request, MessageWriteVec::new());
            answer.add_attribute(&XorMappedAddress::new(packet.from, request.transaction_id())).unwrap();
            let answer = answer.finish();
            self.post(Way::Udp, packet.to, packet.from, answer);
            return;
        }
        let now = self.turn_time();
        let mut out = vec![];
        for turn in &mut self.turns {
            let from_peer = packet.way == Way::Udp && turn.sockets.contains(&packet.to);
            if !(from_peer || packet.to == turn.listen && packet.way == turn.way) {
                continue;
            }
            let mut data = packet.data.clone();
            if !from_peer && let Some(config) = &turn.tls {
                let session = turn.sessions.entry(packet.from).or_insert_with(|| rustls::ServerConnection::new(config.clone()).unwrap());
                let mut rest = &data[..];
                let mut plain = vec![];
                while !rest.is_empty() {
                    session.read_tls(&mut rest).unwrap();
                    let Ok(state) = session.process_new_packets() else { break };
                    let start = plain.len();
                    plain.resize(start + state.plaintext_bytes_to_read(), 0);
                    session.reader().read_exact(&mut plain[start..]).unwrap();
                }
                let mut bytes = vec![];
                while session.wants_write() {
                    session.write_tls(&mut bytes).unwrap();
                }
                if !bytes.is_empty() {
                    out.push((Way::Stream, packet.to, packet.from, bytes));
                }
                data = plain;
            }
            if data.is_empty() {
                continue;
            }
            let kind = if from_peer || turn.way == Way::Udp { TransportType::Udp } else { TransportType::Tcp };
            if let Some(answer) = turn.server.recv(Transmit::new(&data[..], kind, packet.from, packet.to), now) {
                let answer = answer.build();
                self.relayed += 1;
                out.extend(turn.wrap(answer.transport, answer.from, answer.to, answer.data));
            }
        }
        for (way, from, to, data) in out {
            self.post(way, from, to, data);
        }
        self.serve();
    }

    fn serve(&mut self) {
        let now = self.turn_time();
        let mut out = vec![];
        let mut port = self.next_port;
        for turn in &mut self.turns {
            while let TurnServerPollRet::AllocateSocket { transport, listen_addr, client_addr, allocation_transport, family } = turn.server.poll(now) {
                port += 1;
                let socket = SocketAddr::new(turn.listen.ip(), port);
                turn.sockets.push(socket);
                turn.server.allocated_socket(transport, listen_addr, client_addr, allocation_transport, family, Ok(socket), now);
            }
            while let Some(packet) = turn.server.poll_transmit(now) {
                out.extend(turn.wrap(packet.transport, packet.from, packet.to, packet.data));
            }
        }
        self.next_port = port;
        for (way, from, to, data) in out {
            self.post(way, from, to, data);
        }
    }

    /// Runs the world until `done` is true, for at most this many seconds. Gives the seconds that passed.
    pub fn run(&mut self, seconds: f64, mut done: impl FnMut(&mut World) -> bool) -> Option<f64> {
        let from = self.now;
        let end = from + Duration::from_secs_f64(seconds);
        loop {
            self.collect();
            if done(self) {
                return Some((self.now - from).as_secs_f64());
            }
            let mut next = end;
            if self.stopped.is_none() {
                for packet in std::mem::take(&mut self.kept) {
                    self.deliver(packet);
                }
            }
            for at in 0..2 {
                while self.stopped != Some(at) {
                    let due = self.sides[at].peer.poll(self.now);
                    if !self.act(at) {
                        next = next.min(due);
                        break;
                    }
                }
            }
            if !self.sides.iter().all(|side| side.peer.events.is_empty()) {
                continue;
            }
            if self.now >= end {
                return None;
            }
            next = self.packets.iter().map(|packet| packet.at).fold(next, Instant::min);
            self.now = self.now.max(next);
            pictures::NOW.set(Some(self.now));
            let now = self.now;
            // Packets keep their order, as the vector does.
            let (due, later): (Vec<_>, Vec<_>) = std::mem::take(&mut self.packets).into_iter().partition(|packet| packet.at <= now);
            self.packets = later;
            for packet in due {
                self.deliver(packet);
            }
        }
    }

    // ---- What the JavaScript part does ----

    /// One round of offer and answer, with the candidates sent as they come.
    pub fn negotiate(&mut self, from: usize, media: Value, ice_restart: bool) -> Value {
        let offer = self.ask(from, json!({ "op": "createOffer", "media": media, "iceRestart": ice_restart })).unwrap();
        self.tell(from, json!({ "op": "useOffer" }));
        self.ask(1 - from, json!({ "op": "checkOffer", "sdp": offer["sdp"] })).unwrap();
        self.tell(from, json!({ "op": "gather" }));
        let answer = self.ask(1 - from, json!({ "op": "acceptOffer", "sdp": offer["sdp"] })).unwrap();
        self.tell(1 - from, json!({ "op": "gather" }));
        self.ask(from, json!({ "op": "acceptAnswer", "sdp": answer["sdp"] })).unwrap();
        json!({ "offer": offer["sdp"], "answer": answer["sdp"], "mids": offer["mids"] })
    }

    /// Carries the candidates to the other side, and runs until both are connected.
    pub fn connect(&mut self) -> Option<f64> {
        let mut connected = [false; 2];
        self.run(60.0, |world| {
            for (at, connected) in connected.iter_mut().enumerate() {
                for event in world.take(at, |value| ["candidate", "secure"].contains(&value["type"].as_str().unwrap())) {
                    match event["type"].as_str() {
                        Some("secure") => *connected = true,
                        _ => drop(world.ask(1 - at, json!({ "op": "addCandidate", "candidate": event["candidate"] })).unwrap()),
                    }
                }
            }
            connected == [true; 2]
        })
    }

    /// Takes the JSON events that match.
    pub fn take(&mut self, at: usize, matches: impl Fn(&Value) -> bool) -> Vec<Value> {
        let mut found = vec![];
        self.sides[at].events.retain(|event| match event {
            Event::Json(value) if matches(value) => {
                found.push(value.clone());
                false
            }
            _ => true,
        });
        found
    }

    pub fn take_type(&mut self, at: usize, kind: &str) -> Vec<Value> {
        self.take(at, |value| value["type"] == kind)
    }

    /// Takes the messages of the data channels.
    pub fn messages(&mut self, at: usize) -> Vec<(u32, bool, Vec<u8>)> {
        let mut found = vec![];
        self.sides[at].events.retain(|event| match event {
            Event::Data { key, binary, data } => {
                found.push((*key, *binary, data.clone()));
                false
            }
            Event::Json(_) => true,
        });
        found
    }

    /// The types of the local candidates so far, without repeats.
    pub fn candidate_types(&self, at: usize) -> Vec<String> {
        let mut types: Vec<String> = self.sides[at]
            .seen
            .iter()
            .filter(|value| value["type"] == "candidate")
            .filter_map(|value| value["candidate"].as_str()?.split(" typ ").nth(1)?.split(' ').next().map(String::from))
            .collect();
        types.sort();
        types.dedup();
        types
    }
}

impl Turn {
    fn wrap(&mut self, kind: TransportType, from: SocketAddr, to: SocketAddr, data: Vec<u8>) -> Option<(Way, SocketAddr, SocketAddr, Vec<u8>)> {
        if kind == TransportType::Udp {
            return Some((Way::Udp, from, to, data));
        }
        let Some(session) = self.sessions.get_mut(&to) else { return Some((Way::Stream, from, to, data)) };
        session.writer().write_all(&data).unwrap();
        let mut bytes = vec![];
        while session.wants_write() {
            session.write_tls(&mut bytes).unwrap();
        }
        Some((Way::Stream, from, to, bytes))
    }
}

/// A data channel as JavaScript asks for it. The key is an even number.
pub fn channel(key: u32, label: &str) -> Value {
    json!({ "op": "openChannel", "key": key, "label": label, "protocol": "", "ordered": true })
}
