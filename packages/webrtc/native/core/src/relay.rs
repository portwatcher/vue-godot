//! One allocation on a TURN server, over UDP, TCP or TLS. Without any input or output of its own.

use crate::servers::{Server, Transport};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;
use stun_proto::Instant;
use stun_proto::agent::Transmit;
use stun_proto::types::attribute::ErrorCode;
use stun_proto::types::message::{Message, MessageClass};
use turn_client_proto::api::{DelayedMessageOrChannelSend, TransmitBuild, TurnConfig, TurnEvent, TurnPollRet, TurnRecvRet};
use turn_client_proto::prelude::*;
use turn_client_proto::tcp::TurnClientTcp;
use turn_client_proto::types::TurnCredentials;
use turn_client_proto::types::stun::TransportType;
use turn_client_proto::udp::TurnClientUdp;

turn_client_proto::impl_client!(Client, (Udp, TurnClientUdp), (Tcp, TurnClientTcp));

/// A channel saves 32 bytes for each packet. Fewer packets than this are not worth the request.
const PACKETS_BEFORE_CHANNEL: u32 = 8;
const WAITING_PACKETS: usize = 32;

/// Why there is no relay. The code is the one of the server, or 701 as in `RTCPeerConnectionIceErrorEvent`.
#[derive(Clone)]
pub struct Refusal {
    pub code: u16,
    pub text: String,
}

impl From<&str> for Refusal {
    fn from(text: &str) -> Refusal {
        Refusal { code: 701, text: text.into() }
    }
}

pub enum Change {
    Allocated(SocketAddr),
    /// The server refused, or it went away.
    Failed(Refusal),
}

pub struct Relay {
    server: SocketAddr,
    pub local: SocketAddr,
    /// The address that the other side sees.
    pub address: Option<SocketAddr>,
    client: Client,
    tls: Option<Box<rustls::ClientConnection>>,
    permitted: HashSet<IpAddr>,
    /// Packets for a peer whose permission is still on its way. A lost check would cost a quarter of a second.
    waiting: Vec<(SocketAddr, Vec<u8>)>,
    sent: HashMap<SocketAddr, u32>,
    /// The last error of the server. The client does not tell it.
    refusal: Option<Refusal>,
    challenges: u32,
    failed: bool,
}

impl Relay {
    pub fn new(server: &Server, address: SocketAddr, local: SocketAddr, tls: Option<Arc<rustls::ClientConfig>>) -> Result<Relay, String> {
        let config = TurnConfig::new(TurnCredentials::new(&server.username, &server.credential));
        let client: Client = match server.transport {
            Transport::Udp => TurnClientUdp::allocate(local, address, config).into(),
            Transport::Tcp | Transport::Tls => TurnClientTcp::allocate(local, address, config).into(),
        };
        let tls = match (server.transport, tls) {
            (Transport::Tls, Some(config)) => {
                let name = rustls::pki_types::ServerName::try_from(server.host.clone()).map_err(|error| error.to_string())?;
                Some(Box::new(rustls::ClientConnection::new(config, name).map_err(|error| error.to_string())?))
            }
            (Transport::Tls, None) => return Err("There are no certificates to check the server with".into()),
            _ => None,
        };
        Ok(Relay {
            server: address,
            local,
            address: None,
            client,
            tls,
            permitted: HashSet::new(),
            waiting: vec![],
            sent: HashMap::new(),
            refusal: None,
            challenges: 0,
            failed: false,
        })
    }

    /// Lets this address send to us. The server drops packets from any other.
    pub fn permit(&mut self, peer: IpAddr, now: Instant) {
        let Some(address) = self.address else { return };
        if peer.is_ipv4() == address.is_ipv4() && self.permitted.insert(peer) {
            let _ = self.client.create_permission(TransportType::Udp, peer, now);
        }
    }

    /// Does what is due, puts what goes to the server in `out` and says when to call again.
    pub fn poll(&mut self, now: Instant, out: &mut Vec<Vec<u8>>, changes: &mut Vec<Change>) -> Duration {
        let mut wait = Duration::from_secs(60);
        if self.failed {
            return wait;
        }
        if self.challenges > 1 {
            // The client would ask again and again.
            self.fail("The TURN server refused the user name or the credential", changes);
        }
        loop {
            match self.client.poll(now) {
                TurnPollRet::WaitUntil(at) => wait = wait.min(at - now),
                TurnPollRet::Closed => self.fail("The TURN server closed the allocation", changes),
                TurnPollRet::AllocateTcpSocket { .. } | TurnPollRet::TcpClose { .. } => {}
            }
            while let Some(event) = self.client.poll_event() {
                match event {
                    TurnEvent::AllocationCreated(_, address) => {
                        self.address = Some(address);
                        changes.push(Change::Allocated(address));
                    }
                    TurnEvent::AllocationCreateFailed(_) => self.fail("The TURN server refused the allocation", changes),
                    _ => {}
                }
            }
            let mut sent = false;
            while let Some(packet) = self.client.poll_transmit(now) {
                sent = true;
                self.write(&packet.data, out);
            }
            if !sent || self.failed {
                break;
            }
        }
        for (peer, data) in std::mem::take(&mut self.waiting) {
            self.send(peer, &data, now, out);
        }
        self.flush(out);
        wait
    }

    fn fail(&mut self, reason: &str, changes: &mut Vec<Change>) {
        if !self.failed {
            self.failed = true;
            changes.push(Change::Failed(self.refusal.clone().unwrap_or_else(|| reason.into())));
        }
    }

    /// Reads an error of the server before there is an allocation. The first 401 is how a login begins.
    fn look(&mut self, data: &[u8]) {
        if let Ok(message) = Message::from_bytes(data)
            && message.has_class(MessageClass::Error)
            && let Ok(error) = message.attribute::<ErrorCode>()
        {
            if error.code() == ErrorCode::UNAUTHORIZED {
                self.challenges += 1;
            }
            if self.challenges != 1 || error.code() != ErrorCode::UNAUTHORIZED {
                self.refusal = Some(Refusal { code: error.code(), text: error.reason().into() });
            }
        }
    }

    fn write(&mut self, plain: &[u8], out: &mut Vec<Vec<u8>>) {
        match &mut self.tls {
            // Before the handshake is over, rustls keeps the bytes.
            Some(tls) => {
                let _ = tls.writer().write_all(plain);
                self.flush(out);
            }
            None => out.push(plain.to_vec()),
        }
    }

    fn flush(&mut self, out: &mut Vec<Vec<u8>>) {
        if let Some(tls) = &mut self.tls {
            let mut bytes = vec![];
            while tls.wants_write() && tls.write_tls(&mut bytes).is_ok() {}
            if !bytes.is_empty() {
                out.push(bytes);
            }
        }
    }

    /// Bytes from the server. Gives the packets of the peers.
    pub fn receive(&mut self, mut data: &[u8], now: Instant, out: &mut Vec<Vec<u8>>) -> Result<Vec<(SocketAddr, Vec<u8>)>, String> {
        let mut plain = vec![];
        if let Some(tls) = &mut self.tls {
            while !data.is_empty() {
                // After its goodbye the server has nothing more to say, and rustls leaves the bytes where they are.
                if tls.read_tls(&mut data).map_err(|error| error.to_string())? == 0 {
                    return Err("The TURN server ended the connection".into());
                }
                let state = tls.process_new_packets().map_err(|error| error.to_string())?;
                let start = plain.len();
                plain.resize(start + state.plaintext_bytes_to_read(), 0);
                tls.reader().read_exact(&mut plain[start..]).map_err(|error| error.to_string())?;
            }
            self.flush(out);
        }
        let mut packets = vec![];
        let data = if self.tls.is_some() { &plain[..] } else { data };
        if !data.is_empty() {
            if self.address.is_none() {
                self.look(data);
            }
            let bytes = Transmit::new(data, self.client.transport(), self.server, self.local);
            if let TurnRecvRet::PeerData(packet) = self.client.recv(bytes, now) {
                packets.push((packet.peer, packet.data().to_vec()));
            }
            while let Some(packet) = self.client.poll_recv(now) {
                packets.push((packet.peer, packet.data().to_vec()));
            }
        }
        Ok(packets)
    }

    pub fn send(&mut self, peer: SocketAddr, data: &[u8], now: Instant, out: &mut Vec<Vec<u8>>) {
        if !self.client.have_permission(TransportType::Udp, peer.ip()) {
            if self.permitted.contains(&peer.ip()) && self.waiting.len() < WAITING_PACKETS {
                self.waiting.push((peer, data.to_vec()));
            }
            return;
        }
        let count = self.sent.entry(peer).or_default();
        *count += 1;
        if *count == PACKETS_BEFORE_CHANNEL {
            let _ = self.client.bind_channel(TransportType::Udp, peer, now);
        }
        let message: Result<Option<TransmitBuild<DelayedMessageOrChannelSend<&[u8]>>>, _> = self.client.send_to(TransportType::Udp, peer, data, now);
        if let Ok(Some(message)) = message {
            let bytes = message.build().data;
            self.write(&bytes, out);
        }
    }

    /// Gives the allocation back.
    pub fn close(&mut self, now: Instant, out: &mut Vec<Vec<u8>>) {
        if self.address.is_some() && !self.failed && self.client.delete(now).is_ok() {
            self.poll(now, out, &mut vec![]);
        }
        self.failed = true;
    }
}
