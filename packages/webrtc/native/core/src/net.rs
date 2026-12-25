//! The sockets of a `Peer` and the thread that waits for them.

use crate::LinkId;
use crate::peer::{Action, Peer};
use crate::protocol::{Command, Event};
use mio::net::{TcpStream, UdpSocket};
use mio::{Interest, Poll, Token, Waker};
use std::collections::{HashMap, VecDeque};
use std::io::{ErrorKind, Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, ToSocketAddrs};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread::JoinHandle;
use std::time::Instant;

const WAKE: Token = Token(0);

enum Message {
    Command(Command),
    Send { key: u32, binary: bool, data: Vec<u8> },
    Resolved(u32, Result<Vec<SocketAddr>, String>),
    Close,
}

type Events = Arc<Mutex<VecDeque<Event>>>;

/// What the owner of a connection holds. Dropping it closes the connection.
pub struct Handle {
    input: Sender<Message>,
    waker: Arc<Waker>,
    events: Events,
    worker: Option<JoinHandle<()>>,
}

/// Threads of closed connections. They end within milliseconds, and the library must not go away before that.
static CLOSING: Mutex<Vec<JoinHandle<()>>> = Mutex::new(Vec::new());

fn locked<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Handle {
    pub fn new() -> std::io::Result<Handle> {
        let poll = Poll::new()?;
        let waker = Arc::new(Waker::new(poll.registry(), WAKE)?);
        let (input, messages) = channel();
        let events = Events::default();
        let worker = Worker {
            poll,
            peer: Peer::new(Instant::now()),
            links: HashMap::new(),
            messages,
            input: input.clone(),
            waker: waker.clone(),
            events: events.clone(),
        };
        let worker = std::thread::Builder::new().name("webrtc".into()).spawn(move || worker.run())?;
        Ok(Handle { input, waker, events, worker: Some(worker) })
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

    pub fn next(&self) -> Option<Event> {
        locked(&self.events).pop_front()
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        self.tell(Message::Close);
        let mut closing = locked(&CLOSING);
        closing.retain(|thread| !thread.is_finished());
        closing.extend(self.worker.take());
    }
}

/// Waits for the threads of closed connections.
pub fn finish() {
    for thread in std::mem::take(&mut *locked(&CLOSING)) {
        let _ = thread.join();
    }
}

enum Link {
    Host(UdpSocket),
    Udp(UdpSocket),
    Tcp { stream: TcpStream, connected: bool, out: Vec<u8> },
}

struct Worker {
    poll: Poll,
    peer: Peer,
    links: HashMap<LinkId, Link>,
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

impl Worker {
    fn run(mut self) {
        let mut ready = mio::Events::with_capacity(64);
        let mut buffer = vec![0; 65536];
        loop {
            let next = self.work();
            let wait = next.saturating_duration_since(Instant::now());
            match self.poll.poll(&mut ready, Some(wait)) {
                Err(error) if error.kind() != ErrorKind::Interrupted => return,
                _ => {}
            }
            while let Ok(message) = self.messages.try_recv() {
                let now = Instant::now();
                match message {
                    Message::Command(command) => self.peer.command(command, now),
                    Message::Send { key, binary, data } => self.peer.send(key, binary, data),
                    Message::Resolved(ticket, result) => self.peer.resolved(ticket, result, now),
                    Message::Close => {
                        self.peer.close(now);
                        self.act();
                        return;
                    }
                }
            }
            for event in ready.iter().filter(|event| event.token() != WAKE) {
                self.serve(event.token().0, event.is_writable(), &mut buffer);
            }
        }
    }

    /// Lets the peer work until it has nothing more to do, and gives the time of its next work.
    fn work(&mut self) -> Instant {
        loop {
            let next = self.peer.poll(Instant::now());
            if !self.act() {
                if !self.peer.events.is_empty() {
                    locked(&self.events).append(&mut self.peer.events);
                }
                return next;
            }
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
                Action::Resolve { ticket, host, port } => self.resolve(ticket, host, port),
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

    /// The system's name service can take seconds, so it gets a thread of its own.
    fn resolve(&self, ticket: u32, host: String, port: u16) {
        let (input, waker) = (self.input.clone(), self.waker.clone());
        let look_up = move || {
            let result = (host.as_str(), port).to_socket_addrs().map(Iterator::collect).map_err(|error| error.to_string());
            let _ = input.send(Message::Resolved(ticket, result));
            let _ = waker.wake();
        };
        let _ = std::thread::Builder::new().name("webrtc-names".into()).spawn(look_up);
    }

    fn connect(&mut self, link: LinkId, tcp: bool, address: SocketAddr) -> std::io::Result<()> {
        if tcp {
            let mut stream = TcpStream::connect(address)?;
            self.poll.registry().register(&mut stream, Token(link), Interest::READABLE | Interest::WRITABLE)?;
            self.links.insert(link, Link::Tcp { stream, connected: false, out: vec![] });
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
        let Some(Link::Tcp { stream, connected: true, out }) = self.links.get_mut(&link) else { return };
        while !out.is_empty() {
            match stream.write(out) {
                Ok(count) => drop(out.drain(..count)),
                Err(error) if error.kind() == ErrorKind::Interrupted => {}
                // The next event says that there is room again, or that the connection is gone.
                Err(_) => return,
            }
        }
    }

    fn serve(&mut self, link: LinkId, writable: bool, buffer: &mut [u8]) {
        if writable {
            self.greet(link);
            self.flush(link);
        }
        loop {
            let now = Instant::now();
            // Fetched for each packet, because a packet can close the link.
            let result = match self.links.get_mut(&link) {
                Some(Link::Host(socket)) => socket.recv_from(buffer),
                Some(Link::Udp(socket)) => socket.recv(buffer).and_then(|count| Ok((count, socket.peer_addr()?))),
                Some(Link::Tcp { stream, connected: true, .. }) => match stream.read(buffer) {
                    Ok(0) => Err(ErrorKind::ConnectionAborted.into()),
                    result => result.and_then(|count| Ok((count, stream.peer_addr()?))),
                },
                _ => return,
            };
            match result {
                Ok((count, from)) => self.peer.receive(link, from, &buffer[..count], now),
                Err(error) if error.kind() == ErrorKind::WouldBlock => return,
                Err(error) if error.kind() == ErrorKind::Interrupted => {}
                // Windows reports an earlier packet that nobody took. The socket still works.
                Err(error) if matches!(self.links.get(&link), Some(Link::Host(_))) => {
                    if error.kind() != ErrorKind::ConnectionReset {
                        return;
                    }
                }
                Err(error) => {
                    self.peer.disconnected(link, &error.to_string(), now);
                    return;
                }
            }
        }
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
