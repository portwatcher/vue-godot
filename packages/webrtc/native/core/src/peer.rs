//! One connection. It gets commands, packets and the time, and gives actions and events. It never waits and never
//! touches the system, so the tests can run it with a clock and a network of their own.

use crate::LinkId;
use crate::channels::{self, Channels};
use crate::protocol::{ChannelInit, Command, Event, Failure, Kind, MediaLine, RequestId};
use crate::relay::{Change, Refusal, Relay};
use crate::servers::{Server, Transport, parse_all};
use crate::stun::Query;
use rustls::pki_types::{CertificateDer, pem::PemObject};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::{Duration, Instant};
use str0m::change::{SdpAnswer, SdpOffer, SdpPendingOffer};
use str0m::media::{MediaKind, Mid};
use str0m::net::{Protocol, Receive, Transmit};
use str0m::stats::{MediaEgressStats, MediaIngressStats, PeerStats};
use str0m::{Candidate, IceConnectionState, Input, Output, Rtc, RtcConfig};

/// A name server, a TCP connection or a TURN server that takes longer than this does not count.
const RELAY_TIMEOUT: Duration = Duration::from_secs(10);
/// str0m tries for ever. A browser gives up, and pages wait for `failed` to start again.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
const DISCONNECTED_TIMEOUT: Duration = Duration::from_secs(20);
const STATS_INTERVAL: Duration = Duration::from_millis(250);
/// str0m takes a message only when it fits in the free part of this, and a message has up to 256 KiB.
const SCTP_BUFFER: usize = 1024 * 1024;
const EARLY_PACKETS: usize = 8;
/// How many addresses of the other side to remember.
const KNOWN_ADDRESSES: usize = 16;
const IDLE: Duration = Duration::from_secs(3600);

/// What the owner of the sockets has to do.
#[derive(Debug, PartialEq)]
pub enum Action {
    /// A UDP socket for each address of this computer that has none: `bound()`, and `all_bound()` at the end.
    Bind,
    /// Ask the name service: `resolved()`.
    Resolve { ticket: u32, host: String, port: u16 },
    /// A socket to one server: `connected()` or `disconnected()`.
    Connect { link: LinkId, tcp: bool, address: SocketAddr },
    /// `to` is None for a link to one server.
    Send { link: LinkId, to: Option<SocketAddr>, data: Vec<u8> },
    Close(LinkId),
}

enum Lookup {
    Server(Server),
    /// The words of a candidate with a name for its address, as browsers send it to hide the local address.
    Candidate(Vec<String>),
}

/// The way to one TURN server, from the first packet to the end of the allocation.
struct Allocation {
    server: Server,
    /// More addresses of the server, for when this one does not answer.
    rest: VecDeque<SocketAddr>,
    link: LinkId,
    address: SocketAddr,
    relay: Option<Relay>,
    /// None once there is an address on the server.
    deadline: Option<Instant>,
}

struct Offer {
    pending: SdpPendingOffer,
    /// The credentials of an ICE restart. str0m uses them when the answer is here.
    ufrag: Option<String>,
    /// The channel that asked for the `m=application` line.
    channel: Option<(ChannelInit, str0m::channel::ChannelId)>,
    /// str0m changes directions at once. This is what they were.
    directions: Vec<(Mid, str0m::media::Direction)>,
}

struct Local {
    candidate: Candidate,
    kind: &'static str,
    /// The server that gave the address.
    url: Option<String>,
    relay: Option<&'static str>,
}

#[derive(Default)]
struct Stats {
    peer: Option<PeerStats>,
    inbound: BTreeMap<String, MediaIngressStats>,
    outbound: BTreeMap<String, MediaEgressStats>,
    /// Requests from before the first numbers of a connection.
    asked: Vec<u32>,
}

pub struct Peer {
    rtc: Rtc,
    start: Instant,
    servers: Vec<Server>,
    relay_only: bool,
    tls: Option<Arc<rustls::ClientConfig>>,
    next_link: LinkId,
    hosts: Vec<(LinkId, SocketAddr)>,
    /// The servers that tell the public address, once their names are known.
    mirrors: Vec<(String, SocketAddr)>,
    queries: Vec<Query>,
    allocations: Vec<Allocation>,
    lookups: HashMap<u32, Lookup>,
    next_ticket: u32,
    binding: bool,
    /// The credentials that the last gathering was for.
    gathered: Option<String>,
    gathering: bool,
    locals: Vec<Local>,
    remotes: Vec<Candidate>,
    offer: Option<Offer>,
    channels: Channels,
    /// Channels that wait for the `m=application` line.
    waiting: Vec<ChannelInit>,
    has_channels: bool,
    ice: &'static str,
    was_connected: bool,
    /// When to report `failed`.
    gives_up: Option<Instant>,
    stats: Stats,
    /// Media lines that had a packet.
    flowing: Vec<Mid>,
    /// DTLS that came before the answer to our own check. str0m would drop it, and the other side sends it again only
    /// after a second or more.
    early: Vec<(SocketAddr, SocketAddr, Vec<u8>)>,
    /// Where data came from so far. After an ICE restart the other side uses the old way until it has chosen a new one,
    /// but str0m forgets the old one at once. What comes from there is still encrypted and checked.
    known: Vec<SocketAddr>,
    dead: bool,
    pub actions: VecDeque<Action>,
    pub events: VecDeque<Event>,
}

fn sdp_failure(error: impl ToString) -> Failure {
    Failure("InvalidAccessError", error.to_string())
}

fn family(a: IpAddr, b: SocketAddr) -> bool {
    a.is_ipv4() == b.is_ipv4()
}

/// The description without its candidates. They go the same way as the ones that come later, for the names in them.
fn split_candidates(sdp: &str) -> (String, Vec<String>) {
    let (candidates, rest): (Vec<&str>, Vec<&str>) = sdp.lines().partition(|line| line.starts_with("a=candidate:"));
    (rest.join("\r\n") + "\r\n", candidates.into_iter().map(String::from).collect())
}

fn milliseconds(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1000.0
}

impl Peer {
    pub fn new(now: Instant) -> Peer {
        str0m::crypto::from_feature_flags().install_process_default();
        let rtc = RtcConfig::new()
            .clear_codecs()
            .enable_opus(true, false)
            .enable_h264(true)
            .set_stats_interval(Some(STATS_INTERVAL))
            .set_sctp_max_buffered_amount(SCTP_BUFFER)
            .build(now);
        Peer {
            rtc,
            start: now,
            servers: vec![],
            relay_only: false,
            tls: None,
            next_link: 1,
            hosts: vec![],
            mirrors: vec![],
            queries: vec![],
            allocations: vec![],
            lookups: HashMap::new(),
            next_ticket: 1,
            binding: false,
            gathered: None,
            gathering: false,
            locals: vec![],
            remotes: vec![],
            offer: None,
            channels: Channels::new(),
            waiting: vec![],
            has_channels: false,
            ice: "new",
            was_connected: false,
            gives_up: None,
            stats: Stats::default(),
            flowing: vec![],
            early: vec![],
            known: vec![],
            dead: false,
            actions: VecDeque::new(),
            events: VecDeque::new(),
        }
    }

    /// turn-client-proto counts from a start of its own.
    fn turn_time(&self, now: Instant) -> stun_proto::Instant {
        stun_proto::Instant::from_nanos((now - self.start).as_nanos() as i64)
    }

    fn say(&mut self, event: Value) {
        self.events.push_back(Event::Json(event));
    }

    // ---- Commands ----

    pub fn command(&mut self, command: Command, now: Instant) {
        match command {
            Command::Configure { servers, relay_only, certificates } => {
                self.servers = parse_all(&servers);
                self.relay_only = relay_only;
                if let Some(pem) = certificates {
                    self.trust(&pem);
                }
            }
            Command::CreateOffer { id, media, ice_restart } => {
                let result = self.create_offer(media, ice_restart);
                self.events.push_back(Event::reply(id, result));
            }
            Command::CheckOffer { id, sdp } => {
                let result = SdpOffer::from_sdp_string(&split_candidates(&sdp).0).map(|_| Value::Null).map_err(sdp_failure);
                self.events.push_back(Event::reply(id, result));
            }
            Command::AcceptOffer { id, sdp } => {
                self.rollback();
                let (sdp, candidates) = split_candidates(&sdp);
                let answer = SdpOffer::from_sdp_string(&sdp).map_err(sdp_failure).and_then(|offer| self.rtc.sdp_api().accept_offer(offer).map_err(sdp_failure));
                self.described(id, answer.map(|answer| json!({ "sdp": answer.to_sdp_string() })), &sdp, candidates, now);
            }
            Command::AcceptAnswer { id, sdp } => {
                let (sdp, candidates) = split_candidates(&sdp);
                let result = self.accept_answer(&sdp);
                self.described(id, result, &sdp, candidates, now);
            }
            Command::Rollback => self.rollback(),
            Command::Gather => self.gather(now),
            Command::AddCandidate { id, candidate } => {
                let result = self.add_candidate(&candidate, now);
                self.events.push_back(Event::reply(id, result.map(|()| Value::Null)));
            }
            Command::OpenChannel(init) => {
                self.waiting.push(init);
                self.open_waiting();
            }
            Command::CloseChannel { key } => {
                let count = self.waiting.len();
                self.waiting.retain(|init| init.key != key);
                if self.waiting.len() < count {
                    self.say(json!({ "type": "channelClosed", "key": key }));
                } else {
                    self.channels.close(key);
                }
            }
            Command::Stats { id } => {
                self.stats.asked.push(id);
                self.answer_stats(now);
            }
        }
    }

    pub fn send(&mut self, key: u32, binary: bool, data: Vec<u8>) {
        if data.is_empty() {
            // str0m 0.26 takes it and sends nothing.
            self.say(json!({ "type": "log", "text": "An empty message cannot be sent" }));
            return;
        }
        self.channels.send(key, binary, data);
    }

    /// Says goodbye to the other side and to the TURN servers. The actions still have to go out.
    pub fn close(&mut self, now: Instant) {
        if !self.dead {
            self.channels.flush(&mut self.rtc, &mut self.events);
            self.drain(now);
            let _ = self.rtc.close();
            self.drain(now);
        }
        self.dead = true;
        let turn_now = self.turn_time(now);
        for allocation in &mut self.allocations {
            let mut out = vec![];
            if let Some(relay) = &mut allocation.relay {
                relay.close(turn_now, &mut out);
            }
            let link = allocation.link;
            self.actions.extend(out.into_iter().map(|data| Action::Send { link, to: None, data }));
        }
    }

    fn trust(&mut self, pem: &str) {
        let mut roots = rustls::RootCertStore::empty();
        roots.add_parsable_certificates(CertificateDer::pem_slice_iter(pem.as_bytes()).filter_map(Result::ok));
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let builder = rustls::ClientConfig::builder_with_provider(provider).with_safe_default_protocol_versions();
        self.tls = builder.ok().map(|builder| Arc::new(builder.with_root_certificates(roots).with_no_client_auth()));
    }

    // ---- Descriptions ----

    fn create_offer(&mut self, media: Vec<MediaLine>, ice_restart: bool) -> Result<Value, Failure> {
        self.rollback();
        let before: Vec<_> = media.iter().filter_map(|line| self.rtc.media(line.mid.as_deref()?.into())).map(|line| (line.mid(), line.direction())).collect();
        let empty = media.is_empty() && !self.has_channels && self.waiting.is_empty();
        let mut api = self.rtc.sdp_api();
        let mids: Vec<String> = media
            .into_iter()
            .map(|line| match line.mid {
                Some(mid) => {
                    api.set_direction(mid.as_str().into(), line.direction.into());
                    mid
                }
                None => {
                    let kind = match line.kind {
                        Kind::Audio => MediaKind::Audio,
                        Kind::Video => MediaKind::Video,
                    };
                    api.add_media(kind, line.direction.into(), line.stream, line.track, None).to_string()
                }
            })
            .collect();
        let first = self.waiting.first().filter(|_| !self.has_channels);
        let channel = first.map(|init| (init.clone(), api.add_channel_with_config(channels::config(init))));
        // str0m makes no offer without a change. A restart is a change that is always possible.
        let ufrag = (ice_restart || !api.has_changes()).then(|| api.ice_restart(true).ufrag);
        if empty {
            return Err(Failure("OperationError", "There is nothing to offer: add a track, a transceiver or a data channel first".into()));
        }
        let Some((offer, pending)) = api.apply() else {
            return Err(Failure("OperationError", "There is nothing to offer".into()));
        };
        self.offer = Some(Offer { pending, ufrag, channel, directions: before });
        Ok(json!({ "sdp": offer.to_sdp_string(), "mids": mids }))
    }

    fn accept_answer(&mut self, sdp: &str) -> Result<Value, Failure> {
        let answer = SdpAnswer::from_sdp_string(sdp).map_err(sdp_failure)?;
        let offer = self.offer.take().ok_or(Failure("InvalidStateError", "There is no offer to answer".into()))?;
        self.rtc.sdp_api().accept_answer(offer.pending, answer).map_err(sdp_failure)?;
        if let Some((init, id)) = offer.channel {
            // It may be closed by now. Then the other side sees it open and close.
            if self.waiting.iter().any(|waiting| waiting.key == init.key) {
                self.waiting.retain(|waiting| waiting.key != init.key);
                self.channels.add(&init, id);
            } else {
                self.rtc.direct_api().close_data_channel(id);
            }
        }
        Ok(Value::Null)
    }

    /// What follows from a description of the other side.
    fn described(&mut self, id: RequestId, result: Result<Value, Failure>, sdp: &str, candidates: Vec<String>, now: Instant) {
        if result.is_ok() {
            self.has_channels |= sdp.lines().any(|line| line.starts_with("m=application ") && !line.starts_with("m=application 0 "));
            self.open_waiting();
            for candidate in candidates {
                let _ = self.add_candidate(&candidate, now);
            }
        }
        self.events.push_back(Event::reply(id, result));
    }

    fn rollback(&mut self) {
        if let Some(offer) = self.offer.take() {
            let mut api = self.rtc.sdp_api();
            for (mid, direction) in offer.directions {
                api.set_direction(mid, direction);
            }
        }
    }

    fn open_waiting(&mut self) {
        if self.has_channels {
            for init in std::mem::take(&mut self.waiting) {
                let id = self.rtc.direct_api().create_data_channel(channels::config(&init));
                self.channels.add(&init, id);
            }
        }
    }

    // ---- Candidates ----

    fn local_ufrag(&mut self) -> String {
        let offered = self.offer.as_ref().and_then(|offer| offer.ufrag.clone());
        offered.unwrap_or_else(|| self.rtc.direct_api().local_ice_credentials().ufrag)
    }

    fn gather(&mut self, now: Instant) {
        let ufrag = self.local_ufrag();
        if self.gathered.as_ref() == Some(&ufrag) {
            return;
        }
        self.gathered = Some(ufrag);
        self.gathering = true;
        self.say(json!({ "type": "gathering", "state": "gathering" }));
        for at in 0..self.locals.len() {
            self.say_candidate(at);
        }
        if !self.relay_only {
            self.binding = true;
            self.actions.push_back(Action::Bind);
        }
        self.mirrors.clear();
        for server in self.servers.clone() {
            let running = self.allocations.iter().any(|allocation| allocation.server == server);
            if !(running || self.relay_only && !server.relays) {
                let (host, port) = (server.host.clone(), server.port);
                self.look_up(Lookup::Server(server), host, port, now);
            }
        }
        self.check_gathered();
    }

    fn look_up(&mut self, lookup: Lookup, host: String, port: u16, now: Instant) {
        let ticket = self.next_ticket;
        self.next_ticket += 1;
        self.lookups.insert(ticket, lookup);
        match host.parse::<IpAddr>() {
            Ok(address) => self.resolved(ticket, Ok(vec![SocketAddr::new(address, port)]), now),
            Err(_) => self.actions.push_back(Action::Resolve { ticket, host, port }),
        }
    }

    pub fn resolved(&mut self, ticket: u32, result: Result<Vec<SocketAddr>, String>, now: Instant) {
        match (self.lookups.remove(&ticket), result) {
            (Some(Lookup::Server(server)), Ok(addresses)) => {
                if server.transport == Transport::Udp && !self.relay_only {
                    for v4 in [true, false] {
                        if let Some(address) = addresses.iter().find(|address| address.is_ipv4() == v4) {
                            self.mirrors.push((server.url.clone(), *address));
                        }
                    }
                    let hosts = self.hosts.clone();
                    for (link, local) in hosts {
                        self.ask_mirrors(link, local, Some(&server.url), now);
                    }
                }
                if server.relays {
                    self.allocate(server, addresses.into(), now);
                }
            }
            (Some(Lookup::Server(server)), Err(reason)) => self.say_failure(&server.url, &reason.as_str().into()),
            (Some(Lookup::Candidate(mut words)), Ok(addresses)) => {
                if let Some(address) = addresses.first() {
                    words[4] = address.ip().to_string();
                    let _ = self.add_candidate(&words.join(" "), now);
                }
            }
            (Some(Lookup::Candidate(_)), Err(_)) | (None, _) => {}
        }
        self.check_gathered();
    }

    pub fn bound(&mut self, local: SocketAddr, now: Instant) -> LinkId {
        let link = self.next_link;
        self.next_link += 1;
        self.hosts.push((link, local));
        if let Ok(candidate) = Candidate::host(local, "udp") {
            self.add_local(Local { candidate, kind: "host", url: None, relay: None });
        }
        self.ask_mirrors(link, local, None, now);
        link
    }

    pub fn all_bound(&mut self) {
        self.binding = false;
        self.check_gathered();
    }

    /// Asks the servers, or the one with this URL, how this socket looks from outside.
    fn ask_mirrors(&mut self, link: LinkId, local: SocketAddr, url: Option<&str>, now: Instant) {
        let mirrors = self.mirrors.iter().filter(|(name, address)| url.is_none_or(|url| url == name) && family(address.ip(), local));
        self.queries.extend(mirrors.map(|(url, address)| Query::new(url.clone(), link, *address, now)));
    }

    fn add_local(&mut self, local: Local) {
        // None for an address that is there already, such as the public one of a computer without NAT.
        if self.rtc.add_local_candidate(local.candidate.clone()).is_some() {
            self.locals.push(local);
            self.say_candidate(self.locals.len() - 1);
        }
    }

    fn say_candidate(&mut self, at: usize) {
        let ufrag = self.local_ufrag();
        let local = &mut self.locals[at];
        local.candidate.set_ufrag(&ufrag);
        let event = json!({
            "type": "candidate",
            "candidate": local.candidate.to_sdp_string(),
            "ufrag": ufrag,
            "url": local.url,
            "relayProtocol": local.relay,
        });
        self.say(event);
    }

    fn say_failure(&mut self, url: &str, reason: &Refusal) {
        self.say(json!({ "type": "candidateError", "url": url, "code": reason.code, "text": reason.text }));
    }

    fn check_gathered(&mut self) {
        let servers = self.lookups.values().any(|lookup| matches!(lookup, Lookup::Server(_)));
        let relays = self.allocations.iter().any(|allocation| allocation.deadline.is_some());
        if self.gathering && !self.binding && !servers && !relays && self.queries.is_empty() {
            self.gathering = false;
            self.say(json!({ "type": "gathering", "state": "complete" }));
        }
    }

    fn add_candidate(&mut self, text: &str, now: Instant) -> Result<(), Failure> {
        let failure = |reason: &str| Failure("OperationError", format!("Wrong ICE candidate: {reason}"));
        let words: Vec<String> = text.trim().trim_start_matches("a=").split_whitespace().map(String::from).collect();
        if words.len() < 8 || !words[0].starts_with("candidate:") {
            return Err(failure("it has not all fields"));
        }
        // All media goes over UDP here, and RTCP uses the port of RTP.
        if !words[2].eq_ignore_ascii_case("udp") || words[1] != "1" {
            return Ok(());
        }
        if words[4].parse::<IpAddr>().is_err() {
            let (host, port) = (words[4].clone(), words[5].parse().map_err(|_| failure("the port"))?);
            self.look_up(Lookup::Candidate(words), host, port, now);
            return Ok(());
        }
        let candidate = Candidate::from_sdp_string(&words.join(" ")).map_err(|error| failure(&error.to_string()))?;
        let peer = candidate.addr().ip();
        self.remotes.push(candidate.clone());
        self.rtc.add_remote_candidate(candidate);
        let turn_now = self.turn_time(now);
        for relay in self.allocations.iter_mut().filter_map(|allocation| allocation.relay.as_mut()) {
            relay.permit(peer, turn_now);
        }
        if self.gives_up.is_some() {
            self.gives_up = Some(now + CONNECT_TIMEOUT);
        }
        Ok(())
    }

    // ---- TURN ----

    fn allocate(&mut self, server: Server, mut rest: VecDeque<SocketAddr>, now: Instant) {
        let Some(address) = rest.pop_front() else {
            self.say_failure(&server.url, &"The name has no address".into());
            return;
        };
        let link = self.next_link;
        self.next_link += 1;
        self.actions.push_back(Action::Connect { link, tcp: server.transport != Transport::Udp, address });
        self.allocations.push(Allocation { server, rest, link, address, relay: None, deadline: Some(now + RELAY_TIMEOUT) });
    }

    pub fn connected(&mut self, link: LinkId, local: SocketAddr, now: Instant) {
        let tls = self.tls.clone();
        let Some(allocation) = self.allocations.iter_mut().find(|allocation| allocation.link == link) else { return };
        match Relay::new(&allocation.server, allocation.address, local, tls) {
            Ok(relay) => allocation.relay = Some(relay),
            Err(reason) => self.lost(link, &reason.as_str().into(), now),
        }
    }

    pub fn disconnected(&mut self, link: LinkId, reason: &str, now: Instant) {
        self.lost(link, &reason.into(), now);
    }

    /// The way to a TURN server is gone. While it was still opening, its next address gets a try.
    fn lost(&mut self, link: LinkId, reason: &Refusal, now: Instant) {
        let Some(at) = self.allocations.iter().position(|allocation| allocation.link == link) else { return };
        let allocation = self.allocations.remove(at);
        self.actions.push_back(Action::Close(link));
        let address = allocation.relay.as_ref().and_then(|relay| relay.address);
        if let Some(at) = self.locals.iter().position(|local| local.relay.is_some() && Some(local.candidate.addr()) == address) {
            let local = self.locals.remove(at);
            self.rtc.direct_api().invalidate_candidate(&local.candidate);
        }
        if address.is_none() && !allocation.rest.is_empty() {
            self.allocate(allocation.server, allocation.rest, now);
        } else {
            self.say_failure(&allocation.server.url, reason);
        }
        self.check_gathered();
    }

    fn poll_relays(&mut self, now: Instant) -> Instant {
        let turn_now = self.turn_time(now);
        let mut next = now + IDLE;
        let mut lost = vec![];
        let mut found = vec![];
        for allocation in &mut self.allocations {
            if let Some(relay) = &mut allocation.relay {
                let (mut out, mut changes) = (vec![], vec![]);
                next = next.min(now + relay.poll(turn_now, &mut out, &mut changes));
                let link = allocation.link;
                self.actions.extend(out.into_iter().map(|data| Action::Send { link, to: None, data }));
                for change in changes {
                    match change {
                        Change::Allocated(address) => {
                            allocation.deadline = None;
                            for remote in &self.remotes {
                                relay.permit(remote.addr().ip(), turn_now);
                            }
                            // The permissions have to go out now, not at the next packet.
                            next = now;
                            let protocol = match allocation.server.transport {
                                Transport::Udp => "udp",
                                Transport::Tcp => "tcp",
                                Transport::Tls => "tls",
                            };
                            if let Ok(candidate) = Candidate::relayed(address, relay.local, "udp") {
                                found.push(Local { candidate, kind: "relay", url: Some(allocation.server.url.clone()), relay: Some(protocol) });
                            }
                        }
                        Change::Failed(reason) => lost.push((link, reason)),
                    }
                }
            }
            match allocation.deadline {
                Some(at) if at <= now => lost.push((allocation.link, "The TURN server did not answer in time".into())),
                Some(at) => next = next.min(at),
                None => {}
            }
        }
        for local in found {
            self.add_local(local);
        }
        for (link, reason) in lost {
            self.lost(link, &reason, now);
            next = now;
        }
        self.check_gathered();
        next
    }

    fn poll_queries(&mut self, now: Instant) -> Instant {
        let mut next = now + IDLE;
        let mut failed = vec![];
        self.queries.retain_mut(|query| {
            if query.next <= now {
                match query.send(now) {
                    Some(data) => self.actions.push_back(Action::Send { link: query.link, to: Some(query.server), data }),
                    None => {
                        failed.push(query.url.clone());
                        return false;
                    }
                }
            }
            next = next.min(query.next);
            true
        });
        for url in failed {
            self.say_failure(&url, &"The STUN server did not answer".into());
        }
        self.check_gathered();
        next
    }

    // ---- Packets and time ----

    /// Bytes that came in on a link. `from` counts only for a link without a server of its own.
    pub fn receive(&mut self, link: LinkId, from: SocketAddr, data: &[u8], now: Instant) {
        if let Some(local) = self.hosts.iter().find(|host| host.0 == link).map(|host| host.1) {
            if let Some(at) = self.queries.iter().position(|query| query.link == link && query.read(data).is_some()) {
                let query = self.queries.swap_remove(at);
                if let Some(Ok(candidate)) = query.read(data).map(|address| Candidate::server_reflexive(address, local, "udp")) {
                    self.add_local(Local { candidate, kind: "srflx", url: Some(query.url), relay: None });
                }
                self.check_gathered();
                return;
            }
            self.feed(from, local, data, now);
            return;
        }
        let turn_now = self.turn_time(now);
        let Some(relay) = self.allocations.iter_mut().find(|allocation| allocation.link == link).and_then(|allocation| allocation.relay.as_mut()) else {
            return;
        };
        let mut out = vec![];
        let result = relay.receive(data, turn_now, &mut out);
        let address = relay.address;
        self.actions.extend(out.into_iter().map(|data| Action::Send { link, to: None, data }));
        match (result, address) {
            (Ok(packets), Some(address)) => {
                for (peer, data) in packets {
                    self.feed(peer, address, &data, now);
                }
            }
            (Ok(_), None) => {}
            (Err(reason), _) => self.lost(link, &reason.as_str().into(), now),
        }
    }

    fn feed(&mut self, source: SocketAddr, destination: SocketAddr, data: &[u8], now: Instant) {
        // Something else than WebRTC, or a packet for an older connection on the same port.
        let Ok(packet) = Receive::new(Protocol::Udp, source, destination, data) else { return };
        let input = Input::Receive(now, packet);
        if self.dead {
            return;
        }
        // The first byte tells the protocol (RFC 7983).
        let check = data[0] < 4;
        if self.rtc.accepts(&input) {
            if !check && !self.known.contains(&source) {
                self.known.truncate(KNOWN_ADDRESSES - 1);
                self.known.insert(0, source);
            }
        } else if check || !self.known.contains(&source) {
            if matches!(data[0], 20..=63) && self.early.len() < EARLY_PACKETS {
                self.early.push((source, destination, data.to_vec()));
            }
            return;
        }
        match self.rtc.handle_input(input) {
            Ok(()) => {
                self.drain(now);
            }
            Err(error) => self.die(&error.to_string()),
        }
        for (source, destination, data) in std::mem::take(&mut self.early) {
            self.feed(source, destination, &data, now);
        }
    }

    fn die(&mut self, reason: &str) {
        if !self.dead {
            self.dead = true;
            self.gives_up = None;
            self.channels.close_all(&mut self.events);
            self.say(json!({ "type": "log", "text": format!("The connection ended: {reason}") }));
            self.set_ice("failed");
        }
    }

    /// Takes everything that str0m has ready. Gives the time of its next work.
    fn drain(&mut self, now: Instant) -> Instant {
        while !self.dead {
            match self.rtc.poll_output() {
                Ok(Output::Timeout(at)) => return at,
                Ok(Output::Transmit(packet)) => self.transmit(&packet, now),
                Ok(Output::Event(event)) => self.event(event, now),
                Err(error) => self.die(&error.to_string()),
            }
        }
        now + IDLE
    }

    fn transmit(&mut self, packet: &Transmit, now: Instant) {
        if let Some((link, _)) = self.hosts.iter().find(|host| host.1 == packet.source) {
            self.actions.push_back(Action::Send { link: *link, to: Some(packet.destination), data: packet.contents.to_vec() });
            return;
        }
        let turn_now = self.turn_time(now);
        for allocation in &mut self.allocations {
            if let Some(relay) = allocation.relay.as_mut().filter(|relay| relay.address == Some(packet.source)) {
                let mut out = vec![];
                relay.send(packet.destination, &packet.contents, turn_now, &mut out);
                let link = allocation.link;
                self.actions.extend(out.into_iter().map(|data| Action::Send { link, to: None, data }));
                return;
            }
        }
    }

    /// Does all work that is due. Call it after every input, and again at the time that it gives.
    pub fn poll(&mut self, now: Instant) -> Instant {
        // Each step can give work to the ones before it. str0m can ask for several timeouts at one time.
        for _ in 0..100 {
            if self.dead {
                return now + IDLE;
            }
            // str0m looks at new candidates and descriptions only when it hears the time.
            if let Err(error) = self.rtc.handle_input(Input::Timeout(now)) {
                self.die(&error.to_string());
            }
            if self.gives_up.is_some_and(|at| at <= now) {
                self.gives_up = None;
                self.set_ice("failed");
            }
            let mut next = self.poll_relays(now).min(self.poll_queries(now)).min(self.drain(now));
            let moved = self.channels.flush(&mut self.rtc, &mut self.events);
            self.answer_stats(now);
            if let Some(at) = self.gives_up {
                next = next.min(at);
            }
            if next > now && !moved {
                return next;
            }
        }
        now + Duration::from_millis(1)
    }

    // ---- Events ----

    fn set_ice(&mut self, state: &'static str) {
        if self.ice != state {
            self.ice = state;
            self.say(json!({ "type": "ice", "state": state }));
        }
    }

    fn event(&mut self, event: str0m::Event, now: Instant) {
        use str0m::Event as E;
        match event {
            E::IceConnectionStateChange(state) => {
                let (name, limit) = match state {
                    IceConnectionState::New => ("new", None),
                    IceConnectionState::Checking => ("checking", Some(CONNECT_TIMEOUT)),
                    IceConnectionState::Connected => ("connected", None),
                    IceConnectionState::Completed => ("completed", None),
                    // Before the first connection this only says that no pair works yet.
                    IceConnectionState::Disconnected if self.was_connected => ("disconnected", Some(DISCONNECTED_TIMEOUT)),
                    IceConnectionState::Disconnected => ("checking", Some(CONNECT_TIMEOUT)),
                };
                self.was_connected = state.is_connected() || self.was_connected && name == "disconnected";
                self.gives_up = match (limit, self.gives_up) {
                    // A new reason to wait does not make the time longer.
                    (Some(limit), Some(at)) => Some(at.min(now + limit)),
                    (Some(limit), None) => Some(now + limit),
                    (None, _) => None,
                };
                self.set_ice(name);
            }
            E::Connected => self.say(json!({ "type": "secure" })),
            E::Closed => {
                self.channels.close_all(&mut self.events);
                self.say(json!({ "type": "closed" }));
                self.set_ice("disconnected");
                self.gives_up = Some(now + DISCONNECTED_TIMEOUT);
            }
            E::ChannelOpen(id, label) => self.channels.opened(&mut self.rtc, id, label, &mut self.events),
            E::ChannelData(data) => self.channels.received(data, &mut self.events),
            E::ChannelClose(id) => self.channels.closed(id, &mut self.events),
            E::MediaData(data) => {
                if !self.flowing.contains(&data.mid) {
                    self.flowing.push(data.mid);
                    self.say(json!({ "type": "media", "mid": data.mid.to_string() }));
                }
            }
            E::PeerStats(stats) => self.stats.peer = Some(stats),
            E::MediaIngressStats(stats) => {
                self.stats.inbound.insert(stats.mid.to_string(), stats);
            }
            E::MediaEgressStats(stats) => {
                self.stats.outbound.insert(stats.mid.to_string(), stats);
            }
            _ => {}
        }
    }

    // ---- Statistics ----

    /// The first numbers of a new connection take up to a STATS_INTERVAL. An app that asks before gets them then.
    fn answer_stats(&mut self, now: Instant) {
        let ready = self.stats.peer.as_ref().is_some_and(|peer| peer.selected_candidate_pair.is_some());
        if self.stats.asked.is_empty() || self.was_connected && !ready && !self.dead {
            return;
        }
        let report = self.report(now);
        for id in std::mem::take(&mut self.stats.asked) {
            self.events.push_back(Event::reply(id, Ok(report.clone())));
        }
    }

    fn report(&self, now: Instant) -> Value {
        let candidate = |candidate: &Candidate, kind: &str| {
            json!({
                "address": candidate.addr().ip().to_string(),
                "port": candidate.addr().port(),
                "type": kind,
                "priority": candidate.prio(),
            })
        };
        let peer = self.stats.peer.as_ref();
        json!({
            // How old the numbers are. JavaScript makes the time stamp from it.
            "age": peer.map(|peer| milliseconds(now.saturating_duration_since(peer.timestamp))),
            "bytesSent": peer.map_or(0, |peer| peer.peer_bytes_tx),
            "bytesReceived": peer.map_or(0, |peer| peer.peer_bytes_rx),
            "pair": peer.and_then(|peer| peer.selected_candidate_pair.as_ref()).map(|pair| json!({
                "local": pair.local.addr.to_string(),
                "remote": pair.remote.addr.to_string(),
                "roundTripTime": pair.current_round_trip_time.map(|time| time.as_secs_f64()),
                "totalRoundTripTime": pair.total_round_trip_time.as_secs_f64(),
                "responsesReceived": pair.responses_received,
            })),
            "local": self.locals.iter().map(|local| {
                let mut value = candidate(&local.candidate, local.kind);
                value["url"] = json!(local.url);
                value["relayProtocol"] = json!(local.relay);
                value
            }).collect::<Vec<_>>(),
            "remote": self.remotes.iter().map(|remote| candidate(remote, &remote.kind().to_string())).collect::<Vec<_>>(),
            "inbound": self.stats.inbound.iter().map(|(mid, stats)| json!({
                "mid": mid,
                "bytes": stats.bytes,
                "packets": stats.packets,
                "jitter": stats.jitter,
                "nacks": stats.nacks,
                "plis": stats.plis,
                "firs": stats.firs,
            })).collect::<Vec<_>>(),
            "outbound": self.stats.outbound.iter().map(|(mid, stats)| json!({
                "mid": mid,
                "bytes": stats.bytes,
                "packets": stats.packets,
                "nacks": stats.nacks,
                "plis": stats.plis,
                "firs": stats.firs,
                "roundTripTime": stats.rtt.map(|time| time.as_secs_f64()),
            })).collect::<Vec<_>>(),
            "channels": self.channels.stats(),
        })
    }
}
