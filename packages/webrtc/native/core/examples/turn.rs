//! A TURN and STUN server on this computer, for `scripts/smoke.mjs`. Only for tests.
//!
//! The first line of the output has the ports and the certificate authority as JSON. TURN_USER and TURN_PASSWORD are
//! the credentials. The server ends with its standard input.

#[path = "../tests/world/certificates.rs"]
mod certificates;

use serde_json::json;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{IpAddr, SocketAddr, TcpListener, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use stun_proto::agent::Transmit;
use stun_proto::types::TransportType;
use turn_server_proto::api::{TurnServerApi, TurnServerPollRet};
use turn_server_proto::server::TurnServer;

struct Client {
    stream: TcpStream,
    tls: Option<rustls::ServerConnection>,
}

impl Client {
    /// Decrypts, and answers for TLS itself.
    fn read(&mut self, mut data: &[u8]) -> Option<Vec<u8>> {
        let Some(tls) = &mut self.tls else { return Some(data.to_vec()) };
        let mut plain = vec![];
        while !data.is_empty() {
            tls.read_tls(&mut data).ok()?;
            let size = tls.process_new_packets().ok()?.plaintext_bytes_to_read();
            let start = plain.len();
            plain.resize(start + size, 0);
            tls.reader().read_exact(&mut plain[start..]).ok()?;
        }
        self.flush();
        Some(plain)
    }

    fn write(&mut self, data: &[u8]) {
        match &mut self.tls {
            Some(tls) => drop(tls.writer().write_all(data)),
            None => drop(self.stream.write_all(data)),
        }
        self.flush();
    }

    fn flush(&mut self) {
        while let Some(tls) = self.tls.as_mut().filter(|tls| tls.wants_write()) {
            if tls.write_tls(&mut self.stream).is_err() {
                return;
            }
        }
    }
}

struct State {
    turn: TurnServer,
    clients: HashMap<SocketAddr, Client>,
    relays: HashMap<SocketAddr, UdpSocket>,
}

struct Server {
    start: Instant,
    kind: TransportType,
    listen: SocketAddr,
    /// Where the relayed addresses are. A browser does not send from a public address to a loopback one.
    outside: IpAddr,
    udp: Option<UdpSocket>,
    /// How many of the packets get lost, in per cent.
    loss: u32,
    packets: AtomicU32,
    state: Mutex<State>,
}

impl Server {
    fn now(&self) -> stun_proto::Instant {
        stun_proto::Instant::from_nanos(self.start.elapsed().as_nanos() as i64)
    }

    fn receive(self: &Arc<Self>, kind: TransportType, from: SocketAddr, to: SocketAddr, data: &[u8]) {
        // Scattered, but the same for each run.
        let number = self.packets.fetch_add(1, Ordering::Relaxed);
        if (number.wrapping_mul(2654435761) >> 16) % 100 < self.loss {
            return;
        }
        let state = &mut *self.state.lock().unwrap();
        if let Some(answer) = state.turn.recv(Transmit::new(data, kind, from, to), self.now()) {
            let answer = answer.build();
            self.send(state, answer.transport, answer.from, answer.to, &answer.data);
        }
        self.serve(state);
    }

    fn send(&self, state: &mut State, kind: TransportType, from: SocketAddr, to: SocketAddr, data: &[u8]) {
        if kind == TransportType::Tcp {
            if let Some(client) = state.clients.get_mut(&to) {
                client.write(data);
            }
        } else if let Some(socket) = state.relays.get(&from).or(self.udp.as_ref()) {
            let _ = socket.send_to(data, to);
        }
    }

    fn serve(self: &Arc<Self>, state: &mut State) {
        let now = self.now();
        loop {
            match state.turn.poll(now) {
                TurnServerPollRet::AllocateSocket { transport, listen_addr, client_addr, allocation_transport, family } => {
                    let socket = UdpSocket::bind((self.outside, 0)).unwrap();
                    let address = socket.local_addr().unwrap();
                    state.relays.insert(address, socket.try_clone().unwrap());
                    let server = self.clone();
                    std::thread::spawn(move || server.listen(&socket, address));
                    state.turn.allocated_socket(transport, listen_addr, client_addr, allocation_transport, family, Ok(address), now);
                }
                TurnServerPollRet::WaitUntil(_) => break,
                // The sockets stay until the end of the test.
                _ => {}
            }
        }
        while let Some(packet) = state.turn.poll_transmit(now) {
            self.send(state, packet.transport, packet.from, packet.to, &packet.data);
        }
    }

    fn listen(self: &Arc<Self>, socket: &UdpSocket, local: SocketAddr) {
        let mut buffer = [0; 65536];
        loop {
            // An error is only the answer to a packet that nobody wanted.
            if let Ok((size, from)) = socket.recv_from(&mut buffer) {
                self.receive(TransportType::Udp, from, local, &buffer[..size]);
            }
        }
    }

    fn accept(self: &Arc<Self>, stream: TcpStream, tls: Option<Arc<rustls::ServerConfig>>) {
        let Ok(from) = stream.peer_addr() else { return };
        let mut reader = stream.try_clone().unwrap();
        let tls = tls.map(|config| rustls::ServerConnection::new(config).unwrap());
        self.state.lock().unwrap().clients.insert(from, Client { stream, tls });
        let server = self.clone();
        std::thread::spawn(move || {
            let mut buffer = [0; 65536];
            while let Ok(size @ 1..) = reader.read(&mut buffer) {
                let plain = server.state.lock().unwrap().clients.get_mut(&from).and_then(|client| client.read(&buffer[..size]));
                let Some(plain) = plain else { break };
                if !plain.is_empty() {
                    server.receive(TransportType::Tcp, from, server.listen, &plain);
                }
            }
            server.state.lock().unwrap().clients.remove(&from);
        });
    }
}

fn start(outside: IpAddr, tls: Option<Arc<rustls::ServerConfig>>, udp: bool, loss: u32) -> u16 {
    let here = ("127.0.0.1", 0);
    let (socket, listener) = if udp { (UdpSocket::bind(here).ok(), None) } else { (None, Some(TcpListener::bind(here).unwrap())) };
    let listen = socket.as_ref().map(|socket| socket.local_addr()).or(listener.as_ref().map(|listener| listener.local_addr())).unwrap().unwrap();
    let kind = if udp { TransportType::Udp } else { TransportType::Tcp };
    let mut turn = TurnServer::new(kind, listen, "test".into());
    turn.add_user(std::env::var("TURN_USER").unwrap(), std::env::var("TURN_PASSWORD").unwrap());
    let state = Mutex::new(State { turn, clients: HashMap::new(), relays: HashMap::new() });
    let server = Arc::new(Server { start: Instant::now(), kind, listen, outside, udp: socket, loss, packets: AtomicU32::new(0), state });
    let timer = server.clone();
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(Duration::from_millis(20));
            timer.serve(&mut timer.state.lock().unwrap());
        }
    });
    std::thread::spawn(move || match (&server.udp, listener) {
        (Some(socket), _) => server.listen(&socket.try_clone().unwrap(), server.listen),
        (None, Some(listener)) => listener.incoming().flatten().for_each(|stream| server.accept(stream, tls.clone())),
        (None, None) => unreachable!("{:?}", server.kind),
    });
    listen.port()
}

fn main() {
    let outside = if_addrs::get_if_addrs()
        .unwrap()
        .into_iter()
        .map(|interface| interface.ip())
        .find(|ip| matches!(ip, IpAddr::V4(ip) if !ip.is_loopback() && !ip.is_link_local()))
        .expect("a network");
    let (config, authority) = certificates::server("localhost");
    let ports = json!({
        "udp": start(outside, None, true, 0),
        "tcp": start(outside, None, false, 0),
        "tls": start(outside, Some(config), false, 0),
        "lossy": start(outside, None, true, 5),
        "authority": authority,
    });
    println!("{ports}");
    let _ = std::io::stdin().read_to_end(&mut vec![]);
}
