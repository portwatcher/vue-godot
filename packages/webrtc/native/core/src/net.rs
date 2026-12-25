//! The sockets of a `Peer` and the thread that waits for them.

use crate::LinkId;
use crate::audio::AudioSink;
use crate::peer::{Action, Peer};
use crate::protocol::{Command, Event, Failure};
use crate::video::{OpenDecoder, VideoSink};
use mio::net::{TcpStream, UdpSocket};
use mio::{Interest, Poll, Token, Waker};
use std::collections::{HashMap, VecDeque};
use std::io::{ErrorKind, Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, ToSocketAddrs};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

const WAKE: Token = Token(0);
/// Packets to read from one socket before the others, the timers and the sending get their turn.
const BATCH: usize = 64;
/// Bytes for a TURN server that the system has not taken. With more than this, new packets are lost.
const TCP_BACKLOG: usize = 256 * 1024;
/// Bytes that wait for the app. With more than this, no messages come in until half of it is gone.
const EVENT_BACKLOG: usize = 8 * 1024 * 1024;
/// Names from the other sides of all connections: how many at the same time, and how many wait.
const NAME_THREADS: usize = 4;
const NAME_QUEUE: usize = 64;

enum Message {
    Command(Command),
    Send { key: u32, binary: bool, data: Vec<u8> },
    Show { mid: String, sink: Arc<VideoSink> },
    Play { mid: String, sink: Arc<AudioSink> },
    Speak { mid: String, samples: Vec<i16>, rate: u32, at: Instant },
    Resolved(u32, Result<Vec<SocketAddr>, String>),
    Close,
    #[cfg(test)]
    Panic,
}

/// What the app has not taken yet. It takes nothing while it is in the background or busy.
#[derive(Default)]
struct Queue {
    list: VecDeque<Event>,
    bytes: usize,
    full: bool,
}

impl Queue {
    fn add(&mut self, events: impl IntoIterator<Item = Event>) {
        for event in events {
            self.bytes += event.size();
            self.list.push_back(event);
        }
        self.full |= self.bytes > EVENT_BACKLOG;
    }

    /// The next event, and whether there is room again now.
    fn take(&mut self) -> (Option<Event>, bool) {
        let event = self.list.pop_front();
        self.bytes -= event.as_ref().map_or(0, Event::size);
        let room = self.full && self.bytes < EVENT_BACKLOG / 2;
        self.full &= !room;
        (event, room)
    }
}

type Events = Arc<Mutex<Queue>>;

/// What the owner of a connection holds. Dropping it closes the connection.
pub struct Handle {
    input: Sender<Message>,
    waker: Arc<Waker>,
    events: Events,
}

struct Running {
    thread: JoinHandle<()>,
    /// To end the thread of a connection that nobody has closed. The others end without that.
    connection: Option<(Sender<Message>, Arc<Waker>)>,
}

/// The threads of connections and of closed decoders. They need some milliseconds to end, and the library must not go away
/// before that.
static RUNNING: Mutex<Vec<Running>> = Mutex::new(Vec::new());

fn locked<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Handle {
    pub fn new(decoder: Arc<OpenDecoder>) -> std::io::Result<Handle> {
        let poll = Poll::new()?;
        let waker = Arc::new(Waker::new(poll.registry(), WAKE)?);
        let (input, messages) = channel();
        let events = Events::default();
        let worker = Worker {
            poll,
            peer: Peer::new(Instant::now(), decoder),
            links: HashMap::new(),
            unread: vec![],
            held: false,
            messages,
            input: input.clone(),
            waker: waker.clone(),
            events: events.clone(),
        };
        let thread = std::thread::Builder::new().name("webrtc".into()).spawn(move || worker.run())?;
        remember(Running { thread, connection: Some((input.clone(), waker.clone())) });
        Ok(Handle { input, waker, events })
    }

    fn tell(&self, message: Message) {
        // Both fail only when the thread has ended.
        let _ = self.input.send(message);
        let _ = self.waker.wake();
    }

    pub fn command(&self, command: Command) {
        self.tell(Message::Command(command));
    }

    pub fn send(&self, key: u32, binary: bool, data: Vec<u8>) {
        self.tell(Message::Send { key, binary, data });
    }

    pub fn show(&self, mid: String, sink: Arc<VideoSink>) {
        self.tell(Message::Show { mid, sink });
    }

    pub fn play(&self, mid: String, sink: Arc<AudioSink>) {
        self.tell(Message::Play { mid, sink });
    }

    pub fn speak(&self, mid: String, samples: Vec<i16>, rate: u32) {
        self.tell(Message::Speak { mid, samples, rate, at: Instant::now() });
    }

    pub fn next(&self) -> Option<Event> {
        let (event, room) = locked(&self.events).take();
        if room {
            let _ = self.waker.wake();
        }
        event
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        self.tell(Message::Close);
    }
}

fn remember(running: Running) {
    let mut all = locked(&RUNNING);
    all.retain(|one| !one.thread.is_finished());
    all.push(running);
}

/// For a thread that ends without `finish`, but not at once.
pub fn finish_later(thread: JoinHandle<()>) {
    remember(Running { thread, connection: None });
}

/// Ends all connections and waits for the threads. No other connection may start meanwhile.
pub fn finish() {
    loop {
        // The end of a connection can add the thread of its decoder.
        let all = std::mem::take(&mut *locked(&RUNNING));
        if all.is_empty() {
            return;
        }
        for (input, waker) in all.iter().filter_map(|one| one.connection.as_ref()) {
            let _ = input.send(Message::Close);
            let _ = waker.wake();
        }
        for one in all {
            let _ = one.thread.join();
        }
    }
}

enum Link {
    Host(UdpSocket),
    Udp(UdpSocket),
    Tcp { stream: TcpStream, connected: bool, out: Vec<u8>, crowded: bool },
}

struct Worker {
    poll: Poll,
    peer: Peer,
    links: HashMap<LinkId, Link>,
    /// Links that still had packets after the last batch. The system tells that only once.
    unread: Vec<LinkId>,
    /// Whether the peer lets no messages in.
    held: bool,
    messages: Receiver<Message>,
    input: Sender<Message>,
    waker: Arc<Waker>,
    events: Events,
}

/// The address that a packet to the open internet would leave from. Nothing is sent for this. The system prefers its
/// temporary IPv6 address here, so the lasting one stays private.
fn outgoing(any: IpAddr, target: IpAddr) -> Option<IpAddr> {
    let socket = std::net::UdpSocket::bind((any, 0)).ok()?;
    socket.connect((target, 9)).ok()?;
    Some(socket.local_addr().ok()?.ip())
}

/// The addresses to offer: every IPv4 address and the one IPv6 address that the system uses.
fn local_addresses() -> Vec<IpAddr> {
    let all: Vec<IpAddr> = if_addrs::get_if_addrs().unwrap_or_default().iter().map(|interface| interface.ip()).collect();
    let mut chosen: Vec<IpAddr> = all.iter().copied().filter(|ip| matches!(ip, IpAddr::V4(ip) if !ip.is_loopback() && !ip.is_link_local() && !ip.is_unspecified())).collect();
    if chosen.is_empty() {
        chosen.extend(outgoing(Ipv4Addr::UNSPECIFIED.into(), Ipv4Addr::new(192, 0, 2, 1).into()));
    }
    let v6 = outgoing(Ipv6Addr::UNSPECIFIED.into(), Ipv6Addr::new(0x2001, 0xdb8, 0, 0, 0, 0, 0, 1).into());
    chosen.extend(v6.filter(|ip| matches!(ip, IpAddr::V6(ip) if !ip.is_loopback() && !ip.is_unicast_link_local() && !ip.is_unspecified())));
    if chosen.is_empty() {
        // Without a network two programs on this computer can still talk.
        chosen.push(Ipv4Addr::LOCALHOST.into());
    }
    chosen.sort();
    chosen.dedup();
    chosen
}

type Lookup = Box<dyn FnOnce() + Send>;

/// Looks up names that the other sides sent. They are few, but somebody could send many, so they share some threads.
#[derive(Default)]
struct NameService {
    waiting: VecDeque<Lookup>,
    threads: usize,
}

static NAMES: Mutex<NameService> = Mutex::new(NameService { waiting: VecDeque::new(), threads: 0 });

impl NameService {
    /// False when too many wait already.
    fn add(lookup: Lookup) -> bool {
        let mut names = locked(&NAMES);
        if names.waiting.len() >= NAME_QUEUE {
            return false;
        }
        names.waiting.push_back(lookup);
        if names.threads < NAME_THREADS && start_name_thread(NameService::run) {
            names.threads += 1;
        }
        names.threads > 0
    }

    fn run() {
        loop {
            let mut names = locked(&NAMES);
            let Some(lookup) = names.waiting.pop_front() else {
                names.threads -= 1;
                return;
            };
            drop(names);
            lookup();
        }
    }
}

fn start_name_thread(work: impl FnOnce() + Send + 'static) -> bool {
    std::thread::Builder::new().name("webrtc-names".into()).spawn(work).is_ok()
}

impl Worker {
    fn run(mut self) {
        let mut ready = mio::Events::with_capacity(64);
        let mut buffer = vec![0; 65536];
        // A panic is a mistake in this library or in one that it uses, and the other side can have caused it. It ends
        // this connection, but not the app.
        while let Ok(goes_on) = catch_unwind(AssertUnwindSafe(|| self.turn(&mut ready, &mut buffer))) {
            if !goes_on {
                return;
            }
        }
        self.fail();
    }

    /// What is left after a panic. JavaScript ends everything that is open, and new requests get an error.
    fn fail(self) {
        let Worker { peer, links, messages, input, events, .. } = self;
        // Its state may be broken, so this can panic too.
        let _ = catch_unwind(AssertUnwindSafe(|| drop((peer, links))));
        drop(input);
        locked(&events).add([Event::Json(serde_json::json!({ "type": "broken" }))]);
        for message in messages {
            match message {
                Message::Command(command) => {
                    let failure = || Failure("OperationError", "The connection ended because of an internal error".into());
                    locked(&events).add(command.request().map(|id| Event::reply(id, Err(failure()))));
                }
                Message::Close => return,
                _ => {}
            }
        }
    }

    /// One round of work and waiting. False when it was the last one.
    fn turn(&mut self, ready: &mut mio::Events, buffer: &mut [u8]) -> bool {
        let next = self.work();
        let wait = if self.unread.is_empty() { next.saturating_duration_since(Instant::now()) } else { Duration::ZERO };
        match self.poll.poll(ready, Some(wait)) {
            Err(error) if error.kind() != ErrorKind::Interrupted => return false,
            _ => {}
        }
        while let Ok(message) = self.messages.try_recv() {
            let now = Instant::now();
            match message {
                Message::Command(command) => self.peer.command(command, now),
                Message::Send { key, binary, data } => self.peer.send(key, binary, data),
                Message::Show { mid, sink } => self.peer.show(&mid, sink),
                Message::Play { mid, sink } => self.peer.play(&mid, sink),
                Message::Speak { mid, samples, rate, at } => self.peer.speak(&mid, &samples, rate, at),
                Message::Resolved(ticket, result) => self.peer.resolved(ticket, result, now),
                Message::Close => {
                    self.peer.close(now);
                    self.act();
                    return false;
                }
                #[cfg(test)]
                Message::Panic => panic!("a test"),
            }
        }
        let mut links = std::mem::take(&mut self.unread);
        for event in ready.iter().filter(|event| event.token() != WAKE) {
            let link = event.token().0;
            if event.is_writable() {
                self.greet(link);
                self.flush(link);
            }
            if !links.contains(&link) {
                links.push(link);
            }
        }
        links.retain(|link| self.read(*link, buffer));
        self.unread = links;
        true
    }

    /// Lets the peer work until it has nothing more to do, and gives the time of its next work.
    fn work(&mut self) -> Instant {
        loop {
            let next = self.peer.poll(Instant::now());
            if self.act() {
                continue;
            }
            let mut queue = locked(&self.events);
            queue.add(self.peer.events.drain(..));
            let full = queue.full;
            drop(queue);
            if full == self.held {
                return next;
            }
            self.held = full;
            self.peer.hold(full, Instant::now());
        }
    }

    /// True when the peer has to look again.
    fn act(&mut self) -> bool {
        let mut again = false;
        while let Some(action) = self.peer.actions.pop_front() {
            match action {
                Action::Bind => {
                    self.bind();
                    again = true;
                }
                Action::Resolve { ticket, host, port, server } => self.resolve(ticket, host, port, server),
                Action::Connect { link, tcp, address } => {
                    if let Err(error) = self.connect(link, tcp, address) {
                        self.peer.disconnected(link, &error.to_string(), Instant::now());
                    }
                    again = true;
                }
                Action::Send { link, to, data } => self.send(link, to, &data),
                Action::Close(link) => {
                    self.links.remove(&link);
                }
            }
        }
        again
    }

    fn bind(&mut self) {
        let used: Vec<IpAddr> = self
            .links
            .values()
            .filter_map(|link| match link {
                Link::Host(socket) => socket.local_addr().ok().map(|address| address.ip()),
                _ => None,
            })
            .collect();
        for ip in local_addresses().into_iter().filter(|ip| !used.contains(ip)) {
            let Ok(mut socket) = UdpSocket::bind(SocketAddr::new(ip, 0)) else { continue };
            let Ok(local) = socket.local_addr() else { continue };
            let link = self.peer.bound(local, Instant::now());
            if self.poll.registry().register(&mut socket, Token(link), Interest::READABLE).is_ok() {
                self.links.insert(link, Link::Host(socket));
            }
        }
        self.peer.all_bound();
    }

    /// The system's name service can take seconds, so it does not work on this thread. A server gets a thread of its own.
    fn resolve(&self, ticket: u32, host: String, port: u16, server: bool) {
        let (input, waker) = (self.input.clone(), self.waker.clone());
        let look_up = move || {
            let result = (host.as_str(), port).to_socket_addrs().map(Iterator::collect).map_err(|error| error.to_string());
            let _ = input.send(Message::Resolved(ticket, result));
            let _ = waker.wake();
        };
        if !(if server { start_name_thread(look_up) } else { NameService::add(Box::new(look_up)) }) {
            let _ = self.input.send(Message::Resolved(ticket, Err("Too many names to look up".into())));
            let _ = self.waker.wake();
        }
    }

    fn connect(&mut self, link: LinkId, tcp: bool, address: SocketAddr) -> std::io::Result<()> {
        if tcp {
            let mut stream = TcpStream::connect(address)?;
            self.poll.registry().register(&mut stream, Token(link), Interest::READABLE | Interest::WRITABLE)?;
            self.links.insert(link, Link::Tcp { stream, connected: false, out: vec![], crowded: false });
        } else {
            let any: IpAddr = if address.is_ipv4() { Ipv4Addr::UNSPECIFIED.into() } else { Ipv6Addr::UNSPECIFIED.into() };
            let mut socket = UdpSocket::bind(SocketAddr::new(any, 0))?;
            socket.connect(address)?;
            self.poll.registry().register(&mut socket, Token(link), Interest::READABLE)?;
            let local = socket.local_addr()?;
            self.links.insert(link, Link::Udp(socket));
            self.peer.connected(link, local, Instant::now());
        }
        Ok(())
    }

    /// A UDP packet that the system does not take now is lost, like one on the way.
    fn send(&mut self, link: LinkId, to: Option<SocketAddr>, data: &[u8]) {
        match (self.links.get_mut(&link), to) {
            (Some(Link::Host(socket)), Some(to)) => drop(socket.send_to(data, to)),
            (Some(Link::Udp(socket)), _) => drop(socket.send(data)),
            (Some(Link::Tcp { out, .. }), _) => {
                out.extend_from_slice(data);
                self.flush(link);
            }
            _ => {}
        }
    }

    fn flush(&mut self, link: LinkId) {
        let Some(Link::Tcp { stream, connected, out, crowded }) = self.links.get_mut(&link) else { return };
        while *connected && !out.is_empty() {
            match stream.write(out) {
                Ok(count) => drop(out.drain(..count)),
                Err(error) if error.kind() == ErrorKind::Interrupted => {}
                // The next event says that there is room again, or that the connection is gone.
                Err(_) => break,
            }
        }
        if *crowded != (out.len() > TCP_BACKLOG) {
            *crowded = !*crowded;
            self.peer.crowded(link, *crowded);
        }
    }

    /// Reads some packets. True when there may be more.
    fn read(&mut self, link: LinkId, buffer: &mut [u8]) -> bool {
        for _ in 0..BATCH {
            let now = Instant::now();
            // Fetched for each packet, because a packet can close the link.
            let result = match self.links.get_mut(&link) {
                Some(Link::Host(socket)) => socket.recv_from(buffer),
                Some(Link::Udp(socket)) => socket.recv(buffer).and_then(|count| Ok((count, socket.peer_addr()?))),
                Some(Link::Tcp { stream, connected: true, .. }) => match stream.read(buffer) {
                    Ok(0) => Err(ErrorKind::ConnectionAborted.into()),
                    result => result.and_then(|count| Ok((count, stream.peer_addr()?))),
                },
                _ => return false,
            };
            match result {
                Ok((count, from)) => self.peer.receive(link, from, &buffer[..count], now),
                Err(error) if error.kind() == ErrorKind::WouldBlock => return false,
                Err(error) if error.kind() == ErrorKind::Interrupted => {}
                // Windows reports an earlier packet that nobody took. The socket still works.
                Err(error) if matches!(self.links.get(&link), Some(Link::Host(_))) => {
                    if error.kind() != ErrorKind::ConnectionReset {
                        return false;
                    }
                }
                Err(error) => {
                    self.peer.disconnected(link, &error.to_string(), now);
                    return false;
                }
            }
        }
        true
    }

    /// A TCP connection is open when the system knows the other end.
    fn greet(&mut self, link: LinkId) {
        let Some(Link::Tcp { stream, connected, .. }) = self.links.get_mut(&link) else { return };
        if *connected {
            return;
        }
        let failure = stream.take_error().ok().flatten();
        match (failure, stream.peer_addr(), stream.local_addr()) {
            (Some(error), ..) => self.peer.disconnected(link, &error.to_string(), Instant::now()),
            (None, Ok(_), Ok(local)) => {
                *connected = true;
                let _ = stream.set_nodelay(true);
                self.peer.connected(link, local, Instant::now());
            }
            // Not yet.
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock::StreamClock;
    use crate::decoding::on_threads;
    use crate::video::{Decoder, Unit, VideoTrack};
    use serde_json::{Value, json};

    /// `finish()` ends the connections of the other tests too.
    static ALONE: Mutex<()> = Mutex::new(());

    fn wait(handle: &Handle, what: impl Fn(&Value) -> bool) -> Value {
        let end = Instant::now() + Duration::from_secs(20);
        while Instant::now() < end {
            match handle.next() {
                Some(Event::Json(event)) if what(&event) => return event,
                Some(_) => {}
                None => std::thread::sleep(Duration::from_millis(1)),
            }
        }
        panic!("too late");
    }

    #[test]
    fn a_panic_ends_one_connection() {
        let _alone = locked(&ALONE);
        let stats = |id| Command::Stats { id };
        let open = || Handle::new(Arc::new(|_| None)).unwrap();
        let (broken, other) = (open(), open());
        broken.tell(Message::Panic);
        broken.command(stats(1));
        wait(&broken, |event| event["type"] == "broken");
        assert_eq!(wait(&broken, |event| event["id"] == 1)["error"]["name"], "OperationError");
        broken.command(stats(2));
        assert_eq!(wait(&broken, |event| event["id"] == 2)["error"]["name"], "OperationError");
        broken.send(0, true, vec![1]);
        other.command(stats(3));
        assert!(wait(&other, |event| event["id"] == 3)["value"].is_object());
        drop((broken, other));
        finish();
    }

    struct Nothing;

    impl Decoder for Nothing {
        fn decode(&mut self, _: &[u8], _: i64) -> bool {
            true
        }
    }

    /// The app ends, and somebody still holds a connection and its picture.
    #[test]
    fn the_library_goes_first() {
        let _alone = locked(&ALONE);
        let connection = Handle::new(Arc::new(|_| None)).unwrap();
        let mut track = VideoTrack::new(on_threads(|_| Some(Box::new(Nothing))));
        track.add(Arc::default());
        let unit = Unit { data: [0; 9].into(), ticks: 0, is_key: true, is_next: true };
        track.receive(unit, StreamClock::new(90_000), Instant::now());
        let (done, ended) = channel();
        std::thread::spawn(move || {
            finish();
            done.send(())
        });
        assert!(ended.recv_timeout(Duration::from_secs(5)).is_ok());
        connection.command(Command::Gather);
        drop((connection, track));
        finish();
    }

    #[test]
    fn a_full_queue() {
        let mut queue = Queue::default();
        let message = || Event::Data { key: 1, binary: true, data: vec![0; EVENT_BACKLOG / 4] };
        queue.add((0..3).map(|_| message()));
        assert!(!queue.full);
        queue.add([message()]);
        assert!(queue.full);
        let room: Vec<bool> = std::iter::repeat_with(|| queue.take()).map_while(|(event, room)| event.map(|_| room)).collect();
        assert_eq!(room, [false, false, true, false]);
        assert_eq!((queue.bytes, queue.full), (0, false));
        // An event counts even when it has no data.
        queue.add((0..EVENT_BACKLOG / 64).map(|n| Event::Json(json!({ "n": n }))));
        assert!(queue.bytes >= EVENT_BACKLOG);
    }

    #[test]
    fn names_wait_for_a_thread() {
        let (done, results) = channel();
        let (go, gate) = channel::<()>();
        let gate = Arc::new(Mutex::new(gate));
        let mut taken = 0;
        for n in 0..200 {
            let (done, gate) = (done.clone(), gate.clone());
            taken += usize::from(NameService::add(Box::new(move || {
                let _ = locked(&gate).recv();
                let _ = done.send(n);
            })));
        }
        assert!((NAME_QUEUE..=NAME_QUEUE + NAME_THREADS).contains(&taken), "{taken}");
        assert!(locked(&NAMES).threads <= NAME_THREADS);
        drop(go);
        for _ in 0..taken {
            results.recv_timeout(Duration::from_secs(20)).unwrap();
        }
    }
}
