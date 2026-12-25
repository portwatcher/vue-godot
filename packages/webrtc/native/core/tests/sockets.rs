//! Two connections with real sockets and threads, on this computer.

use serde_json::{Value, json};
use std::time::{Duration, Instant};
use vuegodot_webrtc_core::{Event, Handle};

struct Side {
    handle: Handle,
    seen: Vec<Value>,
    messages: Vec<Vec<u8>>,
    next: u32,
}

impl Side {
    fn new() -> Side {
        Side { handle: Handle::new(std::sync::Arc::new(|_| None)).unwrap(), seen: vec![], messages: vec![], next: 1 }
    }

    fn tell(&self, command: Value) {
        self.handle.command(serde_json::from_value(command).unwrap());
    }

    fn look(&mut self) {
        while let Some(event) = self.handle.next() {
            match event {
                Event::Json(value) => self.seen.push(value),
                Event::Data { data, .. } => self.messages.push(data),
            }
        }
    }

    fn wait(&mut self, what: impl Fn(&Side) -> bool) {
        let end = Instant::now() + Duration::from_secs(20);
        loop {
            self.look();
            if what(self) {
                return;
            }
            assert!(Instant::now() < end, "too late: {:?}", self.seen);
            std::thread::sleep(Duration::from_millis(2));
        }
    }

    fn has(&self, kind: &str) -> bool {
        self.seen.iter().any(|event| event["type"] == kind)
    }

    fn ask(&mut self, mut command: Value) -> Value {
        let id = self.next;
        self.next += 1;
        command["id"] = json!(id);
        self.tell(command);
        let is_reply = move |event: &Value| event["type"] == "reply" && event["id"] == id;
        self.wait(|side| side.seen.iter().any(is_reply));
        let reply = self.seen.iter().find(|event| is_reply(event)).unwrap();
        assert!(reply.get("error").is_none(), "{reply}");
        reply["value"].clone()
    }
}

/// Connects two sides, with the channel 0 from the first one.
fn connect(a: &mut Side, b: &mut Side) {
    a.tell(json!({ "op": "openChannel", "key": 0, "label": "real", "protocol": "", "ordered": true }));
    let offer = a.ask(json!({ "op": "createOffer", "media": [], "iceRestart": false }));
    a.tell(json!({ "op": "useOffer" }));
    a.tell(json!({ "op": "gather" }));
    let answer = b.ask(json!({ "op": "acceptOffer", "sdp": offer["sdp"] }));
    b.tell(json!({ "op": "gather" }));
    a.ask(json!({ "op": "acceptAnswer", "sdp": answer["sdp"] }));
    b.wait(|side| side.seen.iter().any(|event| event["state"] == "complete"));
    let candidates: Vec<Value> = b.seen.iter().filter(|event| event["type"] == "candidate").cloned().collect();
    for event in candidates {
        a.ask(json!({ "op": "addCandidate", "candidate": event["candidate"] }));
    }
    a.wait(|side| side.has("channelOpen"));
    b.wait(|side| side.has("channel"));
}

#[test]
fn two_connections() {
    let (mut a, mut b) = (Side::new(), Side::new());
    // Nobody listens there. The connection does not need it.
    a.tell(json!({ "op": "configure", "relayOnly": false, "servers": [{ "urls": ["turn:127.0.0.1:9?transport=tcp", "stun:localhost:9"], "username": "u", "credential": "p" }] }));
    connect(&mut a, &mut b);
    a.wait(|side| side.has("candidateError"));
    a.handle.send(0, true, vec![5; 200_000]);
    b.wait(|side| !side.messages.is_empty());
    assert_eq!(b.messages, [vec![5; 200_000]]);
    // Dropping a connection says goodbye.
    drop(a.handle);
    b.wait(|side| side.has("closed") && side.has("channelClosed"));
}

/// An app in the background takes no events. The messages have to wait at the sender, or the memory fills up.
#[test]
fn an_app_that_takes_nothing() {
    const SIZE: usize = 200_000;
    const COUNT: usize = 200;
    let (mut a, mut b) = (Side::new(), Side::new());
    connect(&mut a, &mut b);
    for n in 0..COUNT {
        a.handle.send(0, true, vec![n as u8; SIZE]);
    }
    let left = |side: &Side| side.seen.iter().filter(|event| event["type"] == "channelSent").map(|event| event["bytes"].as_u64().unwrap()).sum::<u64>();
    let (mut before, mut quiet) = (0, 0);
    // Until nothing has moved for a second.
    while quiet < 20 {
        std::thread::sleep(Duration::from_millis(50));
        a.look();
        let now = left(&a);
        quiet = if now == before && now > 0 { quiet + 1 } else { 0 };
        before = now;
    }
    assert!((4_000_000..16_000_000).contains(&before), "{before} bytes have left");
    b.wait(|side| side.messages.len() == COUNT);
    assert!(b.messages.iter().enumerate().all(|(n, message)| *message == vec![n as u8; SIZE]));
    a.wait(|side| left(side) == (SIZE * COUNT) as u64);
}
