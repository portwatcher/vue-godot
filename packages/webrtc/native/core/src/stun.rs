//! Asks a STUN server for the public address of a socket (RFC 8489, binding request).

use crate::LinkId;
use std::net::SocketAddr;
use std::time::{Duration, Instant};
use stun_proto::types::attribute::XorMappedAddress;
use stun_proto::types::message::{BINDING, Message, MessageClass, MessageWriteVec, TransactionId};
use stun_proto::types::prelude::*;

const FIRST_WAIT: Duration = Duration::from_millis(500);
const TRIES: u32 = 5;

pub struct Query {
    pub url: String,
    pub link: LinkId,
    pub server: SocketAddr,
    id: TransactionId,
    request: Vec<u8>,
    tries: u32,
    pub next: Instant,
}

impl Query {
    pub fn new(url: String, link: LinkId, server: SocketAddr, now: Instant) -> Query {
        let message = Message::builder_request(BINDING, MessageWriteVec::new());
        let id = message.transaction_id();
        Query { url, link, server, id, request: message.finish(), tries: 0, next: now }
    }

    /// The packet to send now. None after the last try.
    pub fn send(&mut self, now: Instant) -> Option<Vec<u8>> {
        if self.tries == TRIES {
            return None;
        }
        self.next = now + FIRST_WAIT * 2u32.pow(self.tries);
        self.tries += 1;
        Some(self.request.clone())
    }

    /// The public address, when this packet is the answer.
    pub fn read(&self, data: &[u8]) -> Option<SocketAddr> {
        let message = Message::from_bytes(data).ok()?;
        if message.transaction_id() != self.id || !message.has_class(MessageClass::Success) {
            return None;
        }
        Some(message.attribute::<XorMappedAddress>().ok()?.addr(self.id))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answer_and_retries() {
        let now = Instant::now();
        let mut query = Query::new("stun:a.test".into(), 1, "192.0.2.1:3478".parse().unwrap(), now);
        let request = query.send(now).unwrap();
        let public: SocketAddr = "198.51.100.7:4242".parse().unwrap();
        let answer = |request: &[u8]| {
            let request = Message::from_bytes(request).unwrap();
            let mut answer = Message::builder_success(&request, MessageWriteVec::new());
            answer.add_attribute(&XorMappedAddress::new(public, request.transaction_id())).unwrap();
            answer.finish()
        };
        assert_eq!(query.read(&answer(&request)), Some(public));
        assert_eq!(query.read(&request), None);
        let other = Query::new(String::new(), 1, query.server, now).send(now).unwrap();
        assert_eq!(query.read(&answer(&other)), None, "the answer to another request");

        assert_eq!(query.next, now + Duration::from_millis(500));
        assert_eq!((1..).take_while(|_| query.send(now).is_some()).count(), 4);
        assert_eq!(query.next, now + Duration::from_secs(8));
    }
}
