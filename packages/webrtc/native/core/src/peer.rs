//! One connection. It gets commands, packets and the time, and gives actions and events. It never waits and never
//! touches the system, so the tests can run it with a clock and a network of their own.

use crate::LinkId;
use crate::audio::{self, AudioSink};
use crate::channels::{BUFFER, Channels};
use crate::clock::{StreamClock, micros};
use crate::description::{self, Names};
use crate::microphone::Microphone;
use crate::protocol::{ChannelInit, Command, Event, Failure, Kind, MediaLine, RequestId};
use crate::relay::{Change, Refusal, Relay};
use crate::servers::{Server, Transport, parse_all};
use crate::stun::Query;
use crate::video::{self, OpenDecoder, Unit, VideoSink, VideoTrack};
use rustls::pki_types::{CertificateDer, pem::PemObject};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::{Duration, Instant};
use str0m::change::{SdpAnswer, SdpOffer, SdpPendingOffer};
use str0m::media::{Frequency, KeyframeRequestKind, MediaData, MediaKind, MediaTime, Mid};
use str0m::net::{Protocol, Receive, Transmit};
use str0m::stats::{MediaEgressStats, MediaIngressStats, PeerStats};
use str0m::{Candidate, IceConnectionState, IceCreds, Input, Output, Rtc, RtcConfig};

/// A name server, a TCP connection or a TURN server that takes longer than this does not count.
const RELAY_TIMEOUT: Duration = Duration::from_secs(10);
/// str0m tries for ever. A browser gives up, and pages wait for `failed` to start again.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
const DISCONNECTED_TIMEOUT: Duration = Duration::from_secs(20);
const STATS_INTERVAL: Duration = Duration::from_millis(250);
const EARLY_PACKETS: usize = 8;
/// Packets to have at hand when the app takes events again: `hold()`.
const HELD_PACKETS: usize = 8;
/// Candidates of the other side. More than this many addresses for one computer are an attack.
const MAX_REMOTES: usize = 100;
/// Names in candidates that the name service works on at the same time.
const MAX_NAMES: usize = 16;
/// The longest user name in a STUN message (RFC 5389).
const MAX_USER_NAME: usize = 513;
/// The way to the other side and back, as long as nobody has measured it.
const USUAL_TRIP: Duration = Duration::from_millis(100);
/// How many addresses of the other side to remember.
const KNOWN_ADDRESSES: usize = 16;
const IDLE: Duration = Duration::from_secs(3600);
/// Between two questions for a key frame that the app hears of.
const KEY_FRAME_PAUSE: Duration = Duration::from_millis(100);

/// What the owner of the sockets has to do.
#[derive(Debug, PartialEq)]
pub enum Action {
    /// A UDP socket for each address of this computer that has none: `bound()`, and `all_bound()` at the end.
    Bind,
    /// Ask the name service: `resolved()`. The names of servers are from the app, all others from the other side.
    Resolve { ticket: u32, host: String, port: u16, server: bool },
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
    /// The link does not take packets as fast as they come.
    crowded: bool,
    /// More addresses of the server, for when this one does not answer.
    rest: VecDeque<SocketAddr>,
    link: LinkId,
    address: SocketAddr,
    relay: Option<Relay>,
    /// None once there is an address on the server.
    deadline: Option<Instant>,
}

/// What an offer asks for.
#[derive(PartialEq)]
struct Plan {
    media: Vec<MediaLine>,
    /// The place of a new `m=application` line between the media lines.
    application: Option<usize>,
    ice_restart: bool,
}

struct Offer {
    plan: Plan,
    /// None when str0m has made another offer since, or has refused an answer. Then it has to make this one again.
    pending: Option<SdpPendingOffer>,
    sdp: String,
    mids: Vec<String>,
    /// The credentials of an ICE restart. str0m uses them when the answer is here.
    credentials: Option<IceCreds>,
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

/// The media that comes in on one line of the description.
struct Inbound {
    mid: String,
    /// None until the first packet.
    clock: Option<StreamClock>,
    /// The number that the sender gives its packets. A new one means that it counts anew.
    source: Option<u32>,
    /// JavaScript knows that something comes.
    told: bool,
    sounds: Vec<Arc<AudioSink>>,
    /// None for sound, and for a line that nobody has looked at yet.
    video: Option<VideoTrack>,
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
    /// The name of the ICE credentials that the other side has now.
    remote_name: Option<String>,
    /// The offer that JavaScript created last.
    offer: Option<Offer>,
    /// The offer that is the local description and waits for its answer.
    local_offer: Option<Offer>,
    names: Names,
    channels: Channels,
    /// Channels that wait for the `m=application` line, or for the end of the DTLS handshake.
    waiting: Vec<ChannelInit>,
    /// There is an `m=application` line, and both sides use it.
    has_channels: bool,
    /// There is one, but the other side may have refused it.
    has_line: bool,
    secure: bool,
    ice: &'static str,
    was_connected: bool,
    /// When to report `failed`.
    gives_up: Option<Instant>,
    stats: Stats,
    inbound: Vec<Inbound>,
    microphones: HashMap<String, Microphone>,
    /// When the app heard that the other side wants a key frame.
    wanted: HashMap<String, Instant>,
    decoder: Arc<OpenDecoder>,
    /// DTLS that came before the answer to our own check. str0m would drop it, and the other side sends it again only
    /// after a second or more.
    early: Vec<(SocketAddr, SocketAddr, Vec<u8>)>,
    /// Where data came from so far. After an ICE restart the other side uses the old way until it has chosen a new one,
    /// but str0m forgets the old one at once. What comes from there is still encrypted and checked.
    known: Vec<SocketAddr>,
    /// Nobody takes the events now. These are the last packets that came since.
    held: Option<VecDeque<(SocketAddr, SocketAddr, Vec<u8>)>>,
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

/// The number of the format and of its repeated packets, whether big pictures may be cut into packets, and the profile.
/// The sender takes the first one it can. With the profile 42001f Chrome sends hardly any pictures in the first second or
/// two, with 42e01f it sends them from the start. Every browser has that one.
const H264: [(u8, u8, bool, u32); 7] = [
    (108, 109, true, 0x42e01f),
    (127, 121, true, 0x42001f),
    (123, 119, true, 0x4d001f),
    (114, 115, true, 0x64001f),
    (124, 120, false, 0x42e01f),
    (125, 107, false, 0x42001f),
    (35, 36, false, 0x4d001f),
];

impl Peer {
    /// `decoder` is the one of the system.
    pub fn new(now: Instant, decoder: Arc<OpenDecoder>) -> Peer {
        str0m::crypto::from_feature_flags().install_process_default();
        let mut config = RtcConfig::new().clear_codecs().enable_opus(true, false);
        for (number, resend, whole, profile) in H264 {
            config.codec_config().add_h264(number.into(), Some(resend.into()), whole, profile);
        }
        let rtc = config
            // The jitter buffer of the sound sorts the packets itself.
            .set_reordering_size_audio(0)
            .set_stats_interval(Some(STATS_INTERVAL))
            .set_sctp_max_buffered_amount(BUFFER)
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
            remote_name: None,
            offer: None,
            local_offer: None,
            names: Names::default(),
            channels: Channels::new(),
            waiting: vec![],
            has_channels: false,
            has_line: false,
            secure: false,
            ice: "new",
            was_connected: false,
            gives_up: None,
            stats: Stats::default(),
            inbound: vec![],
            microphones: HashMap::new(),
            wanted: HashMap::new(),
            decoder,
            early: vec![],
            known: vec![],
            held: None,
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
                let (sdp, _) = split_candidates(&sdp);
                let result = self.read_offer(&sdp).map(|_| Value::Null);
                self.events.push_back(Event::reply(id, result));
            }
            Command::AcceptOffer { id, sdp } => {
                let (sdp, candidates) = split_candidates(&sdp);
                let result = self.accept_offer(&sdp);
                self.described(id, result, &sdp, false, candidates, now);
            }
            Command::AcceptAnswer { id, sdp } => {
                let (sdp, candidates) = split_candidates(&sdp);
                let result = self.accept_answer(&sdp);
                self.described(id, result, &sdp, true, candidates, now);
            }
            Command::UseOffer => {
                if let Some(offer) = self.offer.take() {
                    self.local_offer = Some(offer);
                }
            }
            Command::Rollback => self.rollback(),
            Command::Gather => self.gather(now),
            Command::AddCandidate { id, candidate } => {
                let result = self.add_candidate(&candidate, now);
                self.events.push_back(Event::reply(id, result.map(|()| Value::Null)));
            }
            Command::OpenChannel(init) => {
                self.waiting.push(init);
                self.open_waiting(true);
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
        self.channels.send(key, binary, data);
    }

    /// Nobody takes the events, or somebody does again. In between, no messages come in. str0m cannot stop them, so their
    /// packets are dropped here, and the other side sends them again. The checks go on, and the connection stays.
    pub fn hold(&mut self, hold: bool, now: Instant) {
        if hold && self.held.is_none() {
            self.held = Some(VecDeque::new());
        } else if !hold && let Some(packets) = self.held.take() {
            // The other side has waited longer after each packet that was lost. These tell it to go on.
            for (source, destination, data) in packets {
                self.feed(source, destination, &data, now);
            }
        }
    }

    /// Whether the link has a lot of bytes that the system does not take yet. Then packets for the other side are dropped,
    /// as anywhere on a full line, and it gets them slower.
    pub fn crowded(&mut self, link: LinkId, crowded: bool) {
        if let Some(allocation) = self.allocations.iter_mut().find(|allocation| allocation.link == link) {
            allocation.crowded = crowded;
        }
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

    fn create_offer(&mut self, mut media: Vec<MediaLine>, ice_restart: bool) -> Result<Value, Failure> {
        for line in &mut media {
            // A line of an offer that nobody has answered is as new as before.
            line.mid = line.mid.take().filter(|mid| self.rtc.media(self.names.inside(mid).as_str().into()).is_some());
        }
        let before = self.local_offer.as_ref().and_then(|offer| offer.plan.application);
        let application = before.or((!self.has_line && !self.waiting.is_empty()).then_some(media.len()));
        if media.is_empty() && !self.has_line && application.is_none() {
            return Err(Failure("OperationError", "There is nothing to offer: add a track, a transceiver or a data channel first".into()));
        }
        let plan = Plan { media, application, ice_restart };
        let offer = match &self.local_offer {
            // Nothing is new since `setLocalDescription()`.
            Some(offer) if offer.plan == plan => {
                self.offer = None;
                offer
            }
            _ => {
                let offer = self.make(plan)?;
                self.offer.insert(offer)
            }
        };
        Ok(json!({ "sdp": offer.sdp, "mids": offer.mids }))
    }

    /// Lets str0m make an offer. It knows only its last one, so the ones before it have to be made again.
    fn make(&mut self, plan: Plan) -> Result<Offer, Failure> {
        self.undo();
        for offer in [&mut self.offer, &mut self.local_offer].into_iter().flatten() {
            offer.pending = None;
        }
        let lines: Vec<Option<Mid>> = plan.media.iter().map(|line| Some(self.names.inside(line.mid.as_deref()?).as_str().into())).collect();
        let directions = lines.iter().filter_map(|mid| self.rtc.media((*mid)?)).map(|line| (line.mid(), line.direction())).collect();
        let mut api = self.rtc.sdp_api();
        let mut has_line = true;
        let mut mids: Vec<Mid> = vec![];
        for (at, (line, mid)) in plan.media.iter().zip(lines).enumerate() {
            if plan.application == Some(at) {
                has_line = self.channels.add_line(&mut api);
            }
            mids.push(match mid {
                Some(mid) => {
                    api.set_direction(mid, line.direction.into());
                    mid
                }
                None => {
                    let kind = match line.kind {
                        Kind::Audio => MediaKind::Audio,
                        Kind::Video => MediaKind::Video,
                    };
                    api.add_media(kind, line.direction.into(), line.stream.clone(), line.track.clone(), None)
                }
            });
        }
        if plan.application.is_some_and(|at| at >= plan.media.len()) {
            has_line = self.channels.add_line(&mut api);
        }
        // str0m makes no offer without a change. A restart is a change that is always possible.
        let credentials = (plan.ice_restart || !api.has_changes()).then(|| api.ice_restart(true));
        let Some((offer, pending)) = api.apply().filter(|_| has_line) else {
            return Err(Failure("OperationError", "There were too many offers".into()));
        };
        let sdp = offer.to_sdp_string();
        if let Some(local) = &self.local_offer {
            // The other side may know the lines already.
            self.names.pair(&local.sdp, &sdp);
        }
        let mids = mids.iter().map(|mid| self.names.outside(mid)).collect();
        Ok(Offer { plan, pending: Some(pending), sdp: self.names.export(&sdp), mids, credentials, directions })
    }

    /// Gives the lines the directions from before the offers.
    fn undo(&mut self) {
        let mut api = self.rtc.sdp_api();
        for (mid, direction) in [&self.offer, &self.local_offer].into_iter().flatten().flat_map(|offer| &offer.directions) {
            api.set_direction(*mid, *direction);
        }
    }

    fn rollback(&mut self) {
        self.undo();
        self.offer = None;
        if self.local_offer.take().is_some() {
            // The candidates belonged to that description. The next one tells them again.
            self.gathered = None;
        }
    }

    fn read_offer(&mut self, sdp: &str) -> Result<SdpOffer, Failure> {
        description::check(sdp).map_err(sdp_failure)?;
        SdpOffer::from_sdp_string(&self.names.import(sdp)).map_err(sdp_failure)
    }

    fn accept_offer(&mut self, sdp: &str) -> Result<Value, Failure> {
        let offer = self.read_offer(sdp)?;
        self.rollback();
        let answer = self.rtc.sdp_api().accept_offer(offer).map_err(sdp_failure)?;
        Ok(json!({ "sdp": description::refuse_unused(sdp, &self.names.export(&answer.to_sdp_string())) }))
    }

    /// After an error the right answer can still come.
    fn accept_answer(&mut self, sdp: &str) -> Result<Value, Failure> {
        let missing = || Failure("InvalidStateError", "There is no offer to answer".into());
        let offer = self.local_offer.as_ref().ok_or_else(missing)?;
        description::check_answer(&offer.sdp, sdp).map_err(sdp_failure)?;
        if offer.pending.is_none() {
            // The names in `offer.sdp` stay. The other side has seen those.
            let again = self.make(Plan { media: offer.plan.media.clone(), ..offer.plan })?;
            self.local_offer.as_mut().ok_or_else(missing)?.pending = again.pending;
        }
        let answer = SdpAnswer::from_sdp_string(&self.names.import(sdp)).map_err(sdp_failure)?;
        let pending = self.local_offer.as_mut().and_then(|offer| offer.pending.take()).ok_or_else(missing)?;
        self.rtc.sdp_api().accept_answer(pending, answer).map_err(sdp_failure)?;
        self.offer = None;
        let credentials = self.local_offer.take().and_then(|offer| offer.credentials);
        if let Some(credentials) = credentials.filter(|_| description::ice_name(sdp) != self.remote_name) {
            // str0m has other ones when it made the offer again, and it does not look at them for the first answer.
            self.rtc.direct_api().set_local_ice_credentials(credentials);
        }
        Ok(Value::Null)
    }

    /// What follows from a description of the other side.
    fn described(&mut self, id: RequestId, result: Result<Value, Failure>, sdp: &str, is_answer: bool, candidates: Vec<String>, now: Instant) {
        if result.is_ok() {
            let name = description::ice_name(sdp);
            if name != self.remote_name {
                self.remotes.clear();
                self.remote_name = name;
            }
            if description::has_line(sdp) {
                let takes_channels = description::has_channels(sdp);
                // As in Chrome, a refused line ends all channels. Without one before, they wait for an offer of this side.
                if !takes_channels && (is_answer || self.has_channels) {
                    self.close_channels();
                }
                self.has_channels = takes_channels;
                self.has_line = true;
            }
            for line in &mut self.inbound {
                let media = self.rtc.media(self.names.inside(&line.mid).as_str().into());
                line.told &= media.is_some_and(|media| media.direction().is_receiving());
            }
            self.open_waiting(true);
            for candidate in candidates {
                let _ = self.add_candidate(&candidate, now);
            }
        }
        self.events.push_back(Event::reply(id, result));
    }

    /// Whether channels without a number of their own can open, and some wait for it.
    fn can_open(&self) -> bool {
        self.has_channels && self.secure && !self.waiting.is_empty()
    }

    /// str0m gives a channel the first free number, and it does not look for the ones that the app names itself. So those
    /// open first, and the others get their numbers after the handshake, as in a browser. In a connection there is no such
    /// order: each command wakes the thread, so an ordinary channel mostly has its number before the next command comes.
    /// The JavaScript part knows which number that is, and refuses it for another channel.
    fn open_waiting(&mut self, negotiated: bool) {
        if negotiated && self.has_channels || self.can_open() {
            for init in self.waiting.extract_if(.., |init| init.negotiated.is_some() == negotiated) {
                self.channels.open(&mut self.rtc, &init, &mut self.events);
            }
        }
    }

    /// The end of all channels, also of the ones that still wait for the connection.
    fn close_channels(&mut self) {
        for init in self.waiting.drain(..) {
            self.events.push_back(Event::Json(json!({ "type": "channelClosed", "key": init.key })));
        }
        self.channels.close_all(&mut self.rtc, &mut self.events);
    }

    // ---- Candidates ----

    fn local_ufrag(&mut self) -> String {
        let offered = self.local_offer.as_ref().and_then(|offer| offer.credentials.as_ref()).map(|credentials| credentials.ufrag.clone());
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
        let server = matches!(lookup, Lookup::Server(_));
        self.lookups.insert(ticket, lookup);
        match host.parse::<IpAddr>() {
            Ok(address) => self.resolved(ticket, Ok(vec![SocketAddr::new(address, port)]), now),
            Err(_) => self.actions.push_back(Action::Resolve { ticket, host, port, server }),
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
                if server.relays && server.username.len() > MAX_USER_NAME {
                    self.say_failure(&server.url, &"The user name is too long".into());
                } else if server.relays {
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
            // Browsers hide the local address behind such a name (draft-ietf-mmusic-mdns-ice-candidates). A question for any
            // other one would tell a name service that this app talks with the other side, and so would every one for an
            // app that wants relays only, where such an address is of no use.
            let hidden = words[4].to_ascii_lowercase().strip_suffix(".local").is_some_and(|name| !name.is_empty() && !name.contains('.'));
            let busy = self.lookups.values().filter(|lookup| matches!(lookup, Lookup::Candidate(_))).count();
            if !hidden || self.relay_only || busy >= MAX_NAMES {
                return Ok(());
            }
            let (host, port) = (words[4].clone(), words[5].parse().map_err(|_| failure("the port"))?);
            self.look_up(Lookup::Candidate(words), host, port, now);
            return Ok(());
        }
        let candidate = Candidate::from_sdp_string(&words.join(" ")).map_err(|error| failure(&error.to_string()))?;
        if self.remotes.len() >= MAX_REMOTES || self.remotes.contains(&candidate) {
            return Ok(());
        }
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
        self.allocations.push(Allocation { server, crowded: false, rest, link, address, relay: None, deadline: Some(now + RELAY_TIMEOUT) });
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
        if let Some(held) = self.held.as_mut().filter(|_| matches!(data[0], 20..=63)) {
            if held.len() == HELD_PACKETS {
                held.pop_front();
            }
            held.push_back((source, destination, data.to_vec()));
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
            self.close_channels();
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
                if allocation.crowded {
                    return;
                }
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
            self.open_waiting(false);
            // str0m looks at new candidates and descriptions only when it hears the time.
            if let Err(error) = self.rtc.handle_input(Input::Timeout(now)) {
                self.die(&error.to_string());
            }
            if self.gives_up.is_some_and(|at| at <= now) {
                self.gives_up = None;
                self.set_ice("failed");
            }
            let mut next = self.poll_relays(now).min(self.poll_queries(now)).min(self.drain(now)).min(self.poll_video(now));
            let moved = self.channels.flush(&mut self.rtc, &mut self.events);
            self.answer_stats(now);
            if let Some(at) = self.gives_up {
                next = next.min(at);
            }
            if next > now && !moved && !self.can_open() {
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
            E::Connected => {
                self.secure = true;
                self.say(json!({ "type": "secure" }));
            }
            E::Closed => {
                self.close_channels();
                self.say(json!({ "type": "closed" }));
                self.set_ice("disconnected");
                self.gives_up = Some(now + DISCONNECTED_TIMEOUT);
            }
            E::ChannelOpen(id, label) => self.channels.opened(&mut self.rtc, id, label, &mut self.events),
            E::ChannelData(data) => self.channels.received(&mut self.rtc, data, &mut self.events),
            E::ChannelClose(id) => self.channels.closed(id, &mut self.events),
            E::MediaData(data) => self.media(&data, now),
            // The other side can ask for them on a line of sound too.
            E::KeyframeRequest(request) if self.rtc.media(request.mid).is_some_and(|media| media.kind() == MediaKind::Video) => {
                self.key_frame_wanted(self.names.outside(&request.mid), now);
            }
            E::PeerStats(stats) => self.stats.peer = Some(stats),
            E::MediaIngressStats(stats) => {
                self.stats.inbound.insert(self.names.outside(&stats.mid), stats);
            }
            E::MediaEgressStats(stats) => {
                self.stats.outbound.insert(self.names.outside(&stats.mid), stats);
            }
            _ => {}
        }
    }

    // ---- Sound and pictures ----

    /// By the name that the other side knows. The one inside of str0m changes with an offer that has to be made again.
    fn inbound(&mut self, mid: &str) -> &mut Inbound {
        let at = self.inbound.iter().position(|line| line.mid == mid).unwrap_or_else(|| {
            self.inbound.push(Inbound { mid: mid.into(), clock: None, source: None, told: false, sounds: vec![], video: None });
            self.inbound.len() - 1
        });
        &mut self.inbound[at]
    }

    /// Shows the pictures of a line on one more place.
    pub fn show(&mut self, mid: &str, sink: Arc<VideoSink>) {
        let decoder = self.decoder.clone();
        self.inbound(mid).video.get_or_insert_with(|| VideoTrack::new(decoder)).add(sink);
    }

    /// Plays the sound of a line on one more player.
    pub fn play(&mut self, mid: &str, sink: Arc<AudioSink>) {
        self.inbound(mid).sounds.push(sink);
    }

    fn media(&mut self, data: &MediaData, now: Instant) {
        let is_audio = data.params.spec().codec.is_audio();
        let ticks = data.time.numer() as i64;
        let mid = self.names.outside(&data.mid);
        let source = self.rtc.direct_api().stream_rx_by_mid(data.mid, data.rid).map(|stream| *stream.ssrc());
        let line = self.inbound(&mid);
        if line.source != source {
            line.source = source;
            line.clock = None;
        }
        let clock = line.clock.get_or_insert_with(|| StreamClock::new(if is_audio { audio::RATE } else { video::RATE }));
        let is_new = clock.arrived(ticks, micros(data.network_time));
        if let Some(report) = data.last_sender_info {
            clock.reported(report.rtp_time.numer(), ticks, report.ntp_time);
        }
        let clock = *clock;
        if is_audio {
            line.sounds.retain(|sink| !sink.is_closed());
            for sink in &line.sounds {
                sink.receive(**data.seq_range.start() as u16, ticks, data.data.clone(), clock, is_new);
            }
        } else if let Some(video) = &mut line.video {
            let unit = Unit { data: data.data.clone(), ticks, is_key: data.is_keyframe(), is_next: data.contiguous };
            video.receive(unit, clock, now);
        }
        if !std::mem::replace(&mut line.told, true) {
            self.say(json!({ "type": "media", "mid": mid }));
        }
    }

    /// The other side asks as often as it likes. The app gets one question for a while.
    fn key_frame_wanted(&mut self, mid: String, now: Instant) {
        if self.wanted.get(&mid).is_none_or(|last| now - *last >= KEY_FRAME_PAUSE) {
            self.wanted.insert(mid.clone(), now);
            self.say(json!({ "type": "keyFrameWanted", "mid": mid }));
        }
    }

    /// Asks for the key frames that are missing.
    fn poll_video(&mut self, now: Instant) -> Instant {
        let mut next = now + IDLE;
        if self.dead {
            return next;
        }
        let pair = self.stats.peer.as_ref().and_then(|peer| peer.selected_candidate_pair.as_ref());
        let trip = pair.and_then(|pair| pair.current_round_trip_time).unwrap_or(USUAL_TRIP);
        for line in &mut self.inbound {
            let Some(video) = &mut line.video else { continue };
            let mid = self.names.inside(&line.mid).as_str().into();
            let arrived = self.rtc.direct_api().stream_rx_by_mid(mid, None).and_then(|stream| stream.last_time());
            let (ask, due) = video.poll(now, arrived.map(|time| time.numer() as i64), trip);
            if ask && let Some(mut writer) = self.rtc.writer(mid) {
                let _ = writer.request_keyframe(None, KeyframeRequestKind::Pli);
                // str0m sends it when it hears the time again.
                next = now;
            }
            next = next.min(due.unwrap_or(next));
        }
        next
    }

    /// Sends one encoded frame. `ticks` is its RTP time.
    pub fn write(&mut self, mid: &str, ticks: u64, level: Option<i8>, data: Vec<u8>, now: Instant) {
        let Some(mut writer) = self.rtc.writer(self.names.inside(mid).as_str().into()) else { return };
        let Some(params) = writer.payload_params().next().copied() else { return };
        if let Some(level) = level {
            writer = writer.audio_level(level, level > -50);
        }
        let rate = if params.spec().codec.is_audio() { Frequency::FORTY_EIGHT_KHZ } else { Frequency::NINETY_KHZ };
        if let Err(error) = writer.write(params.pt(), now, MediaTime::new(ticks, rate), data) {
            self.say(json!({ "type": "log", "text": format!("Media was not sent: {error}") }));
        }
    }

    /// Mono samples of a microphone for a line that sends sound.
    pub fn speak(&mut self, mid: &str, samples: &[i16], rate: u32, now: Instant) {
        if self.dead || !self.was_connected || self.rtc.writer(self.names.inside(mid).as_str().into()).is_none() {
            return;
        }
        for packet in self.microphones.entry(mid.into()).or_default().push(samples, rate, now) {
            self.write(mid, packet.ticks, Some(packet.level), packet.data, now);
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

    fn received(&self, mid: &str) -> Option<&Inbound> {
        self.inbound.iter().find(|line| line.mid == mid)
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
                "video": self.received(mid).and_then(|line| line.video.as_ref()).map(VideoTrack::stats),
                "audio": self.received(mid).and_then(|line| line.sounds.first()).map(|sink| sink.stats()),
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
            "channels": self.channels.stats(&self.waiting),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn many_questions_for_key_frames() {
        let now = Instant::now();
        let mut peer = Peer::new(now, Arc::new(|_| None));
        for n in 0..2000 {
            peer.key_frame_wanted("0".into(), now + Duration::from_millis(n));
            peer.key_frame_wanted("1".into(), now + Duration::from_millis(n));
        }
        assert_eq!(peer.events.len(), 2 * 20);
        // A line that is not known, or not one of pictures.
        let request = str0m::media::KeyframeRequest { mid: "7".into(), rid: None, kind: KeyframeRequestKind::Pli };
        peer.event(str0m::Event::KeyframeRequest(request), now);
        assert_eq!(peer.events.len(), 2 * 20);
    }
}
