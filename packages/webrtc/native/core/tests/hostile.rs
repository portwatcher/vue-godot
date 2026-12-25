//! What the app or the other side can do wrong, or on purpose. Nothing of it may end the process or stop the connection
//! of somebody else.

mod world;

use serde_json::{Value, json};
use std::time::Duration;
use vuegodot_webrtc_core::Event;
use world::{STUN, World, channel};

/// The last number that the JavaScript part takes for a negotiated channel.
const LAST_STREAM: u16 = 64511;

fn negotiated(key: u32, stream: u16) -> Value {
    let mut init = channel(key, "known");
    init["negotiated"] = json!(stream);
    init
}

fn sdp_of(world: &mut World, side: usize) -> String {
    let offer = world.ask(side, json!({ "op": "createOffer", "media": [], "iceRestart": false })).unwrap();
    offer["sdp"].as_str().unwrap().into()
}

fn opened(world: &World, side: usize) -> Vec<Value> {
    world.sides[side].seen.iter().filter(|event| event["type"] == "channelOpen").map(|event| json!([event["key"], event["stream"]])).collect()
}

fn connected(world: &mut World) {
    world.tell(0, channel(0, "first"));
    world.negotiate(0, json!([]), false);
    world.connect().expect("a connection");
    world.run(1.0, |_| false);
}

fn closed(world: &World, side: usize) -> Vec<u64> {
    let mut keys: Vec<u64> = world.sides[side].seen.iter().filter(|event| event["type"] == "channelClosed").map(|event| event["key"].as_u64().unwrap()).collect();
    keys.sort();
    keys
}

/// On each side an ordinary channel and a negotiated one.
fn two_channels(world: &mut World) {
    for side in 0..2 {
        world.tell(side, channel(0, "chat"));
        world.tell(side, negotiated(2, 7));
    }
}

#[test]
fn two_channels_with_one_stream() {
    let mut world = World::new();
    world.tell(0, negotiated(0, 0));
    world.tell(0, negotiated(2, 0));
    world.tell(1, negotiated(0, 0));
    world.negotiate(0, json!([]), false);
    world.connect().expect("a connection");
    world.run(1.0, |_| false);
    assert_eq!(opened(&world, 0), [json!([0, 0])]);
    assert_eq!(world.take_type(0, "channelClosed"), [json!({ "type": "channelClosed", "key": 2 })]);
    world.sides[0].peer.send(0, false, "works".into());
    world.run(1.0, |_| false);
    assert_eq!(world.messages(1), [(0, false, b"works".to_vec())]);
}

#[test]
fn a_negotiated_channel_and_more_than_one_offer() {
    let mut world = World::new();
    for side in 0..2 {
        world.tell(side, negotiated(0, 0));
    }
    sdp_of(&mut world, 0);
    sdp_of(&mut world, 0);
    world.negotiate(0, json!([]), false);
    world.connect().expect("a connection");
    world.run(1.0, |_| false);
    assert_eq!((opened(&world, 0), opened(&world, 1)), (vec![json!([0, 0])], vec![json!([0, 0])]));
}

/// Perfect negotiation: both offer at once, and the polite side takes its offer back.
#[test]
fn offers_at_the_same_time_with_a_negotiated_channel() {
    let mut world = World::new();
    for side in 0..2 {
        world.tell(side, negotiated(0, 0));
        world.tell(side, channel(2, "in band"));
    }
    sdp_of(&mut world, 1);
    world.tell(1, json!({ "op": "rollback" }));
    world.negotiate(0, json!([]), false);
    world.connect().expect("a connection");
    world.run(1.0, |_| false);
    for side in 0..2 {
        assert!(opened(&world, side).contains(&json!([0, 0])), "{:?}", opened(&world, side));
        assert_eq!(opened(&world, side).len(), 2);
        assert_eq!(world.take_type(side, "channel").len(), 1);
    }
    world.sides[1].peer.send(0, false, "here".into());
    world.run(1.0, |_| false);
    assert_eq!(world.messages(0), [(0, false, b"here".to_vec())]);
}

/// The other side has thrown away the candidates of the offer that is taken back.
#[test]
fn candidates_after_a_rollback() {
    let mut world = World::new();
    for side in 0..2 {
        world.tell(side, channel(0, "x"));
    }
    sdp_of(&mut world, 1);
    world.tell(1, json!({ "op": "useOffer" }));
    world.tell(1, json!({ "op": "gather" }));
    world.run(1.0, |_| false);
    let before = world.take_type(1, "candidate");
    assert!(!before.is_empty());
    world.tell(1, json!({ "op": "rollback" }));
    let offer = sdp_of(&mut world, 0);
    world.ask(1, json!({ "op": "acceptOffer", "sdp": offer })).unwrap();
    world.tell(1, json!({ "op": "gather" }));
    world.run(1.0, |_| false);
    assert_eq!(world.take_type(1, "candidate"), before);
    assert_eq!(world.take_type(1, "gathering").last().unwrap()["state"], "complete");
}

#[test]
fn a_stream_that_the_other_side_took() {
    let mut world = World::new();
    connected(&mut world);
    let stream = world.take_type(1, "channel")[0]["stream"].as_u64().unwrap();
    world.tell(1, negotiated(0, stream as u16));
    world.run(1.0, |_| false);
    assert_eq!(world.take_type(1, "channelClosed"), [json!({ "type": "channelClosed", "key": 0 })]);
    world.sides[0].peer.send(0, false, "still there".into());
    world.run(1.0, |_| false);
    assert_eq!(world.messages(1).len(), 1);
}

/// The other side has opened its half and sends already.
#[test]
fn a_negotiated_channel_that_comes_late() {
    let mut world = World::new();
    connected(&mut world);
    world.tell(0, negotiated(2, 7));
    world.run(0.5, |_| false);
    world.sides[0].peer.send(2, false, "nobody yet".into());
    world.run(0.5, |_| false);
    world.tell(1, negotiated(2, 7));
    world.run(0.5, |_| false);
    assert!(opened(&world, 1).contains(&json!([2, 7])), "{:?}", opened(&world, 1));
    world.sides[0].peer.send(2, false, "now".into());
    world.sides[1].peer.send(2, false, "back".into());
    world.run(0.5, |_| false);
    assert_eq!(world.messages(1).last().unwrap().2, b"now");
    assert_eq!(world.messages(0), [(2, false, b"back".to_vec())]);
}

#[test]
fn a_stream_number_again() {
    let mut world = World::new();
    connected(&mut world);
    for key in [2, 4] {
        for side in 0..2 {
            world.tell(side, negotiated(key, 9));
        }
        world.run(1.0, |_| false);
        world.sides[0].peer.send(key, false, format!("for {key}").into());
        world.run(1.0, |_| false);
        assert_eq!(world.messages(1), [(key, false, format!("for {key}").into_bytes())]);
        for side in 0..2 {
            world.tell(side, json!({ "op": "closeChannel", "key": key }));
        }
        if key == 2 {
            world.run(1.0, |_| false);
            assert!(world.take_type(0, "channelClosed").iter().any(|event| event["key"] == key));
        }
    }
    // The channel before has not ended yet, so its number is still in use.
    world.tell(0, negotiated(6, 9));
    world.run(1.0, |_| false);
    let closed: Vec<Value> = world.take_type(0, "channelClosed").iter().map(|event| event["key"].clone()).collect();
    assert_eq!(closed, [6, 4]);
}

#[test]
fn long_names() {
    let mut world = World::new();
    connected(&mut world);
    // The library writes both names in one packet.
    for (key, label, protocol, works) in [(2, 1488, 0, true), (4, 1489, 0, false), (6, 700, 789, false), (8, 60000, 0, false), (10, 700, 788, true)] {
        let mut init = channel(key, &"x".repeat(label));
        init["protocol"] = json!("p".repeat(protocol));
        world.tell(0, init);
        world.run(1.0, |_| false);
        assert_eq!(opened(&world, 0).iter().any(|channel| channel[0] == key), works, "{label} {protocol}");
        assert_eq!(world.take_type(0, "channelClosed").len(), usize::from(!works));
    }
    // Before the first offer too.
    let mut world = World::new();
    world.tell(0, channel(0, &"x".repeat(2000)));
    world.tell(0, channel(2, "short"));
    world.negotiate(0, json!([]), false);
    world.connect().expect("a connection");
    world.run(1.0, |_| false);
    assert_eq!(opened(&world, 0).len(), 1);
}

#[test]
fn a_message_that_never_fits() {
    let mut world = World::new();
    connected(&mut world);
    world.tell(0, channel(2, "other"));
    world.run(1.0, |_| false);
    for (key, size) in [(0, 2 << 20), (0, 3), (2, 3)] {
        world.sides[0].peer.send(key, true, vec![1; size]);
    }
    world.run(2.0, |_| false);
    // The channel ends, instead of keeping everything after the message for ever.
    assert_eq!(world.take_type(0, "channelClosed"), [json!({ "type": "channelClosed", "key": 0 })]);
    assert_eq!(world.take_type(1, "channelClosed").len(), 1);
    assert_eq!(world.messages(1).iter().map(|message| message.2.len()).collect::<Vec<_>>(), [3]);
}

/// The size in the first description counts for the whole connection.
#[test]
fn a_message_larger_than_the_other_side_takes() {
    let mut world = World::new();
    world.tell(0, channel(0, "first"));
    let offer = sdp_of(&mut world, 0);
    world.tell(0, json!({ "op": "useOffer" }));
    let answer = world.ask(1, json!({ "op": "acceptOffer", "sdp": offer })).unwrap()["sdp"].as_str().unwrap().replace("max-message-size:262144", "max-message-size:1000");
    assert!(answer.contains(":1000\r\n"));
    world.ask(0, json!({ "op": "acceptAnswer", "sdp": answer })).unwrap();
    for side in 0..2 {
        world.tell(side, json!({ "op": "gather" }));
    }
    world.connect().expect("a connection");
    world.run(1.0, |_| false);
    world.sides[0].peer.send(0, true, vec![1; 1000]);
    world.sides[0].peer.send(0, true, vec![1; 1001]);
    world.run(2.0, |_| false);
    assert_eq!(world.messages(1).len(), 1);
    assert_eq!(world.take_type(0, "channelClosed").len(), 1);
}

/// Changes one thing in an offer at a time. An error is fine.
#[test]
fn broken_descriptions() {
    let mut world = World::new();
    world.tell(0, channel(0, "first"));
    let media = json!([{ "mid": null, "kind": "video", "direction": "recvonly" }, { "mid": null, "kind": "audio", "direction": "sendrecv", "stream": "s", "track": "t" }]);
    let offer = world.ask(0, json!({ "op": "createOffer", "media": media, "iceRestart": false })).unwrap()["sdp"].as_str().unwrap().to_string();
    let count = offer.lines().count();
    for op in ["checkOffer", "acceptOffer"] {
        for at in 0..count {
            for change in ["", "twice", "empty", "long"] {
                let line = offer.lines().nth(at).unwrap();
                let name = line.split_once(':').map_or(line, |(name, _)| name);
                let new = match change {
                    "twice" => format!("{line}\r\n{line}\r\n"),
                    "empty" => format!("{name}:\r\n"),
                    "long" => format!("{name}:{}\r\n", "9".repeat(3000)),
                    _ => String::new(),
                };
                let changed: String = offer.lines().enumerate().map(|(n, line)| if n == at { new.clone() } else { format!("{line}\r\n") }).collect();
                let mut other = World::new();
                other.tell(1, channel(0, "mine"));
                let _ = other.ask(1, json!({ "op": op, "sdp": changed }));
                other.tell(1, json!({ "op": "gather" }));
                let _ = other.ask(1, json!({ "op": "addCandidate", "candidate": "candidate:1 1 udp 2113937151 10.0.1.2 40000 typ host" }));
                other.run(2.0, |_| false);
            }
        }
    }
}

/// str0m ends the process when the names of both sides, together, are longer than it can write.
#[test]
fn a_long_ice_name() {
    for length in [111, 112, 1300] {
        let mut world = World::new();
        world.tell(0, channel(0, "first"));
        let offer = sdp_of(&mut world, 0);
        let own = offer.split("a=ice-ufrag:").nth(1).unwrap().split("\r\n").next().unwrap().to_string();
        let result = world.ask(1, json!({ "op": "acceptOffer", "sdp": offer.replace(&format!("ufrag:{own}"), &format!("ufrag:{}", "u".repeat(length))) }));
        assert_eq!(result.is_ok(), length <= 111, "{length}");
        world.tell(1, json!({ "op": "gather" }));
        world.ask(1, json!({ "op": "addCandidate", "candidate": "candidate:1 1 udp 2113937151 10.0.1.2 40000 typ host" })).unwrap();
        world.run(2.0, |_| false);
    }
}

/// An offer without a fingerprint would end the connection inside the library.
#[test]
fn a_wrong_offer_changes_nothing() {
    let mut world = World::new();
    connected(&mut world);
    let offer = sdp_of(&mut world, 0);
    let without: String = offer.lines().filter(|line| !line.starts_with("a=fingerprint")).map(|line| format!("{line}\r\n")).collect();
    assert_eq!(world.ask(1, json!({ "op": "checkOffer", "sdp": without })), Err("InvalidAccessError".into()));
    assert_eq!(world.ask(1, json!({ "op": "acceptOffer", "sdp": without })), Err("InvalidAccessError".into()));
    world.sides[0].peer.send(0, false, "still there".into());
    world.run(1.0, |_| false);
    assert_eq!(world.messages(1).len(), 1);
}

#[test]
fn a_long_name_for_the_turn_server() {
    let mut world = World::new();
    world.add_turn("203.0.113.9:3478", "udp");
    world.tell(0, json!({ "op": "configure", "relayOnly": true, "servers": [{ "urls": ["turn:203.0.113.9:3478"], "username": "u".repeat(514), "credential": "c" }] }));
    world.tell(0, channel(0, "first"));
    sdp_of(&mut world, 0);
    world.tell(0, json!({ "op": "gather" }));
    world.run(2.0, |_| false);
    let errors = world.take_type(0, "candidateError");
    assert_eq!((errors.len(), &errors[0]["code"]), (1, &json!(701)), "{errors:?}");
}

/// The server says goodbye and then sends more.
#[test]
fn bytes_after_the_end_of_tls() {
    let mut world = World::new();
    world.add_turn("203.0.113.9:5349", "tls");
    world.names.insert("turn.test", "203.0.113.9:0".parse().unwrap());
    let certificates = world.certificates.clone();
    world.tell(0, json!({ "op": "configure", "relayOnly": true, "certificates": certificates, "servers": [{ "urls": ["turns:turn.test"], "username": "user", "credential": "pass" }] }));
    world.tell(0, channel(0, "first"));
    sdp_of(&mut world, 0);
    world.tell(0, json!({ "op": "gather" }));
    assert!(world.run(5.0, |world| !world.take_type(0, "candidate").is_empty()).is_some());
    world.end_tls(b"more");
    // Without the fix this never comes back.
    world.run(1.0, |_| false);
    assert_eq!(world.take_type(0, "candidateError").len(), 1);
}

#[test]
fn names_of_the_other_side() {
    let mut world = World::new();
    connected(&mut world);
    let candidate = |n: usize, name: &str| json!({ "op": "addCandidate", "candidate": format!("candidate:{n} 1 udp 2113937151 {name} {} typ host", 5000 + n) });
    // Only the names that browsers make themselves. Anything else would tell the name service what the other side wants.
    for (n, name) in ["tracker.example.com", "localhost", "a.local.example.com", "10.1"].into_iter().enumerate() {
        world.ask(1, candidate(n, name)).unwrap();
    }
    world.run(0.1, |_| false);
    assert_eq!(world.lookups, Vec::<String>::new());
    for n in 0..200 {
        world.ask(1, candidate(n, &format!("name-{n}.local"))).unwrap();
    }
    let waiting = world.sides[1].peer.actions.len();
    assert!((1..=16).contains(&waiting), "{waiting}");
    world.run(0.1, |_| false);
    // The ones that are done make room.
    world.ask(1, candidate(1, "later.LOCAL")).unwrap();
    world.run(0.1, |_| false);
    assert!(world.lookups.contains(&"later.LOCAL".into()));
}

/// With `relay` the name service would tell the other side about this device.
#[test]
fn no_names_with_relay() {
    let mut world = World::new();
    world.tell(0, json!({ "op": "configure", "relayOnly": true, "servers": [] }));
    world.tell(1, channel(0, "first"));
    let offer = sdp_of(&mut world, 1);
    world.ask(0, json!({ "op": "acceptOffer", "sdp": offer })).unwrap();
    world.ask(0, json!({ "op": "addCandidate", "candidate": "candidate:1 1 udp 2113937151 5b0b1f5e-6f8e-4a42-9d6d-0d4b0c1d2e3f.local 5000 typ host" })).unwrap();
    world.run(1.0, |_| false);
    assert_eq!(world.lookups, Vec::<String>::new());
}

/// The first offer is on its way, and the app asks for another one.
#[test]
fn another_offer_before_the_answer() {
    let line = |kind: &str, mid: Value| json!({ "mid": mid, "kind": kind, "direction": "recvonly" });
    for (media, more) in [
        (json!([]), json!([])),
        (json!([]), json!([line("video", Value::Null)])),
        (json!([line("audio", Value::Null)]), json!([line("audio", Value::Null), line("video", Value::Null)])),
    ] {
        let mut world = World::new();
        world.tell(0, channel(0, "first"));
        let offer = world.ask(0, json!({ "op": "createOffer", "media": media, "iceRestart": false })).unwrap();
        world.tell(0, json!({ "op": "useOffer" }));
        world.tell(0, json!({ "op": "gather" }));
        world.ask(0, json!({ "op": "createOffer", "media": more, "iceRestart": false })).unwrap();
        let answer = world.ask(1, json!({ "op": "acceptOffer", "sdp": offer["sdp"] })).unwrap();
        world.tell(1, json!({ "op": "gather" }));
        world.ask(0, json!({ "op": "acceptAnswer", "sdp": answer["sdp"] })).unwrap();
        world.connect().expect("a connection");
        world.run(1.0, |_| false);
        assert_eq!(opened(&world, 0).len(), 1);
        // The next round knows the lines by the names that the other side has.
        let mids = offer["mids"].as_array().unwrap();
        let mut next: Vec<Value> = mids.iter().map(|mid| line("audio", mid.clone())).collect();
        next.push(line("video", Value::Null));
        let result = world.negotiate(0, json!(next), true);
        assert_eq!(result["mids"].as_array().unwrap()[..mids.len()], mids[..]);
        world.run(3.0, |_| false);
        world.sides[0].peer.send(0, false, "after".into());
        world.run(1.0, |_| false);
        assert_eq!(world.messages(1).len(), 1);
    }
}

/// The credentials of the first offer are new already, but an app can ask for others.
#[test]
fn a_restart_before_the_first_answer() {
    let mut world = World::new();
    world.tell(0, channel(0, "first"));
    for restart in [false, true, true] {
        world.ask(0, json!({ "op": "createOffer", "media": [], "iceRestart": restart })).unwrap();
        world.tell(0, json!({ "op": "useOffer" }));
    }
    world.negotiate(0, json!([]), true);
    world.connect().expect("a connection");
}

/// An answer that does not fit is an error, and the right one still counts.
#[test]
fn a_wrong_answer_first() {
    let mut world = World::new();
    world.tell(0, channel(0, "first"));
    let offer = sdp_of(&mut world, 0);
    world.tell(0, json!({ "op": "useOffer" }));
    world.tell(0, json!({ "op": "gather" }));
    let mut stranger = World::new();
    stranger.tell(0, channel(0, "x"));
    let other = sdp_of(&mut stranger, 0);
    let wrong = stranger.ask(1, json!({ "op": "acceptOffer", "sdp": other })).unwrap();
    assert_eq!(world.ask(0, json!({ "op": "acceptAnswer", "sdp": wrong["sdp"] })), Err("InvalidAccessError".into()));
    let answer = world.ask(1, json!({ "op": "acceptOffer", "sdp": offer })).unwrap();
    world.tell(1, json!({ "op": "gather" }));
    world.ask(0, json!({ "op": "acceptAnswer", "sdp": answer["sdp"] })).unwrap();
    world.connect().expect("a connection");
}

/// Names that are not only letters and digits, or longer than the 16 of the library.
#[test]
fn names_of_the_lines() {
    let mut world = World::new();
    world.tell(0, channel(0, "first"));
    let media = json!([{ "mid": null, "kind": "audio", "direction": "sendrecv", "stream": "s", "track": "t" }, { "mid": null, "kind": "video", "direction": "sendrecv", "stream": "s", "track": "v" }]);
    let offer = world.ask(0, json!({ "op": "createOffer", "media": media, "iceRestart": false })).unwrap();
    let mut sdp = offer["sdp"].as_str().unwrap().to_string();
    let mids: Vec<String> = sdp.lines().filter_map(|line| line.strip_prefix("a=mid:")).map(String::from).collect();
    let names = ["audio-0", "a-name-that-is-longer-than-16-1", "a-name-that-is-longer-than-16-2"];
    for (mid, name) in mids.iter().zip(names) {
        sdp = sdp.replace(&format!("a=mid:{mid}\r\n"), &format!("a=mid:{name}\r\n"));
    }
    sdp = sdp.replace(&mids.join(" "), &names.join(" "));
    world.ask(1, json!({ "op": "checkOffer", "sdp": sdp })).unwrap();
    let answer = world.ask(1, json!({ "op": "acceptOffer", "sdp": sdp })).unwrap()["sdp"].as_str().unwrap().to_string();
    let given: Vec<&str> = answer.lines().filter_map(|line| line.strip_prefix("a=mid:")).collect();
    assert_eq!(given, names);
    assert!(answer.contains(&format!("a=group:BUNDLE {}\r\n", names.join(" "))));
    // A packet would carry the other name. So the lines are told apart by their sources.
    assert!(!answer.contains("sdes:mid"), "{answer}");
    // The next offer of this side has the same names.
    let more: Vec<Value> = names[..2].iter().zip(["audio", "video"]).map(|(name, kind)| json!({ "mid": name, "kind": kind, "direction": "recvonly" })).collect();
    let next = world.ask(1, json!({ "op": "createOffer", "media": more, "iceRestart": false })).unwrap();
    let next = next["sdp"].as_str().unwrap();
    assert_eq!(next.lines().filter_map(|line| line.strip_prefix("a=mid:")).collect::<Vec<_>>(), names);
}

/// Nobody takes the events, as in an app in the background, and the other side sends and sends.
#[test]
fn an_app_that_does_not_look() {
    let mut world = World::new();
    connected(&mut world);
    world.take_type(1, "channel");
    world.sides[1].peer.hold(true, world.now);
    let piece = vec![3; 200_000];
    for _ in 0..100 {
        world.sides[0].peer.send(0, true, piece.clone());
    }
    world.run(40.0, |_| false);
    let held = world.messages(1).len();
    assert!(held < 5, "{held} messages");
    assert_ne!(world.sides[1].seen.iter().rfind(|event| event["type"] == "ice").unwrap()["state"], "failed");
    // It goes on soon, although the other side waits longer after each packet that is lost.
    world.sides[1].peer.hold(false, world.now);
    let mut received = held;
    let seconds = world.run(60.0, |world| {
        received += world.messages(1).len();
        received > held + 10
    });
    assert!(seconds.is_some_and(|seconds| seconds < 5.0), "{seconds:?}");
    assert!(world.run(60.0, |world| {
        received += world.messages(1).len();
        received == 100
    }).is_some(), "{received}");
}

/// A way to the TURN server that takes nothing: new packets are lost, like anywhere else on a full line.
#[test]
fn a_relay_that_is_stuck() {
    let mut world = World::new();
    world.direct = false;
    world.add_turn("203.0.113.9:3478", "tcp");
    let servers = json!([{ "urls": ["turn:203.0.113.9:3478?transport=tcp"], "username": "user", "credential": "pass" }]);
    for side in 0..2 {
        world.tell(side, json!({ "op": "configure", "relayOnly": true, "servers": servers }));
    }
    connected(&mut world);
    let link = world.server_link(0);
    world.sides[0].peer.crowded(link, true);
    let before = world.sent;
    for _ in 0..20 {
        world.sides[0].peer.send(0, true, vec![1; 50_000]);
    }
    world.run(3.0, |_| false);
    assert!(world.sent - before < 10_000, "{} bytes", world.sent - before);
    world.sides[0].peer.crowded(link, false);
    let mut received = 0;
    assert!(world.run(30.0, |world| {
        received += world.messages(1).len();
        received == 20
    }).is_some());
}

#[test]
fn many_candidates() {
    let mut world = World::new();
    connected(&mut world);
    let before = world.ask(1, json!({ "op": "stats" })).unwrap()["remote"].as_array().unwrap().len();
    let add = |world: &mut World, n: usize| world.ask(1, json!({ "op": "addCandidate", "candidate": format!("candidate:{n} 1 udp 2113937151 10.9.{}.{} 5000 typ host", n / 250, n % 250 + 1) })).unwrap();
    for _ in 0..5 {
        add(&mut world, 1);
    }
    assert_eq!(world.ask(1, json!({ "op": "stats" })).unwrap()["remote"].as_array().unwrap().len(), before + 1);
    for n in 0..1000 {
        add(&mut world, n);
    }
    assert_eq!(world.ask(1, json!({ "op": "stats" })).unwrap()["remote"].as_array().unwrap().len(), 100);
    world.sides[0].peer.send(0, false, "still there".into());
    world.run(1.0, |_| false);
    assert_eq!(world.messages(1).len(), 1);
}

/// Packets with changed bytes, from the first check on. The connection may be slow, but it stays.
#[test]
fn damaged_packets() {
    for seed in 0..40 {
        let mut world = World::new();
        world.direct = seed % 2 == 0;
        world.seed(seed + 1);
        world.add_turn("203.0.113.9:3478", if seed % 4 == 1 { "tcp" } else { "udp" });
        world.damage = 20;
        let url = format!("turn:203.0.113.9:3478?transport={}", if seed % 4 == 1 { "tcp" } else { "udp" });
        for side in 0..2 {
            world.tell(side, json!({ "op": "configure", "relayOnly": false, "servers": [{ "urls": [url, format!("stun:{STUN}")], "username": "user", "credential": "pass" }] }));
        }
        world.tell(0, channel(0, "first"));
        world.negotiate(0, json!([]), false);
        world.connect();
        world.sides[0].peer.send(0, true, vec![1; 100_000]);
        world.run(5.0, |_| false);
    }
}

/// The policy `max-bundle` of a browser: only the first line has a port.
#[test]
fn lines_without_a_port() {
    let mut world = World::new();
    world.tell(0, channel(0, "first"));
    world.tell(1, channel(0, "second"));
    let media = json!([{ "mid": null, "kind": "audio", "direction": "recvonly" }]);
    let offer = world.ask(0, json!({ "op": "createOffer", "media": media, "iceRestart": false })).unwrap()["sdp"].as_str().unwrap().replace("m=application 9 ", "m=application 0 ");
    assert!(offer.contains("m=application 0 "));
    world.tell(0, json!({ "op": "useOffer" }));
    let answer = world.ask(1, json!({ "op": "acceptOffer", "sdp": offer.replace("a=sctp-port", "a=bundle-only\r\na=sctp-port") })).unwrap();
    world.ask(0, json!({ "op": "acceptAnswer", "sdp": answer["sdp"] })).unwrap();
    for side in 0..2 {
        world.tell(side, json!({ "op": "gather" }));
    }
    world.connect().expect("a connection");
    world.run(1.0, |_| false);
    assert_eq!((opened(&world, 0).len(), opened(&world, 1).len()), (1, 1));
}

/// What came in, in its order: channels that opened, and messages.
fn story(world: &World, side: usize) -> Vec<String> {
    let tell = |event: &Event| match event {
        Event::Json(value) if value["type"] == "channelOpen" => Some(format!("{} opens", value["key"])),
        Event::Data { key, data, .. } => Some(format!("{key} gets {}", String::from_utf8_lossy(data))),
        _ => None,
    };
    world.sides[side].events.iter().filter_map(tell).collect()
}

/// The network of a test, once with each packet alone and with packets that come together.
fn networks() -> impl Iterator<Item = World> {
    [0, 5, 20].into_iter().map(|milliseconds| {
        let mut world = World::new();
        world.batch = Duration::from_millis(milliseconds);
        world
    })
}

/// The answer to a new channel and the first messages can come together.
#[test]
fn messages_right_after_a_channel_opens() {
    for mut world in networks() {
        connected(&mut world);
        world.take(0, |_| true);
        world.tell(0, channel(2, "later"));
        let mut key = None;
        world.run(1.0, |world| {
            key = world.take(1, |event| event["type"] == "channel" && event["label"] == "later").pop();
            key.is_some()
        });
        let key = key.unwrap()["key"].as_u64().unwrap() as u32;
        for text in ["one", "two"] {
            world.sides[1].peer.send(key, false, text.into());
        }
        world.run(1.0, |_| false);
        assert_eq!(story(&world, 0), ["2 opens", "2 gets one", "2 gets two"], "batches of {:?}", world.batch);
    }
}

/// One side of such a channel is always ready before the other.
#[test]
fn messages_before_a_negotiated_channel_opens() {
    for first in 0..2 {
        for mut world in networks() {
            for side in 0..2 {
                world.tell(side, negotiated(0, 3));
            }
            world.negotiate(0, json!([]), false);
            let mut sent = false;
            for _ in 0..200 {
                for side in 0..2 {
                    for event in world.take_type(side, "candidate") {
                        let _ = world.ask(1 - side, json!({ "op": "addCandidate", "candidate": event["candidate"] }));
                    }
                }
                world.run(0.01, |_| false);
                if !sent && !opened(&world, first).is_empty() {
                    sent = true;
                    world.sides[first].peer.send(0, false, "early".into());
                }
            }
            assert_eq!(story(&world, 1 - first), ["0 opens", "0 gets early"], "side {first} sends, batches of {:?}", world.batch);
        }
    }
}

/// SCTP has no empty messages. One zero byte goes in place of them, with a type that says so.
#[test]
fn empty_messages() {
    let mut world = World::new();
    connected(&mut world);
    let key = world.take_type(1, "channel")[0]["key"].as_u64().unwrap() as u32;
    let messages = [(false, ""), (true, ""), (false, "text"), (true, ""), (false, "")];
    for (from, to) in [(0, 1), (1, 0)] {
        let keys = [0, key];
        for (binary, data) in messages {
            world.sides[from].peer.send(keys[from], binary, data.into());
        }
        world.run(1.0, |_| false);
        assert_eq!(world.messages(to), messages.map(|(binary, data)| (keys[to], binary, data.as_bytes().to_vec())));
        // The zero byte is not one of the app.
        let sent: u64 = world.take_type(from, "channelSent").iter().map(|event| event["bytes"].as_u64().unwrap()).sum();
        assert_eq!(sent, 4);
    }
    world.sides[0].peer.send(0, false, vec![]);
    world.tell(0, json!({ "op": "closeChannel", "key": 0 }));
    world.run(1.0, |_| false);
    assert_eq!(world.messages(1), [(key, false, vec![])]);
    assert_eq!((world.take_type(0, "channelClosed").len(), world.take_type(1, "channelClosed").len()), (1, 1));
}

/// The numbers that the app names itself before the connection are not for the other channels, whatever the order. The
/// thread works after each command.
#[test]
fn a_negotiated_channel_after_others() {
    for side in 0..2 {
        let mut world = World::new();
        for at in 0..2 {
            let ordinary = [channel(10, "chat"), channel(12, "more")].into_iter().filter(|_| at == side);
            for init in ordinary.chain([negotiated(20, 0), negotiated(22, 1)]) {
                world.tell(at, init);
                world.run(0.0, |_| false);
            }
        }
        world.negotiate(0, json!([]), false);
        world.connect().expect("a connection");
        world.run(1.0, |_| false);
        assert_eq!(closed(&world, side), [] as [u64; 0], "side {side}");
        let mut keys: Vec<u64> = opened(&world, side).iter().map(|one| one[0].as_u64().unwrap()).collect();
        keys.sort();
        assert_eq!(keys, [10, 12, 20, 22], "side {side}");
    }
}

/// In a connection, an ordinary channel has its number at once. The JavaScript part refuses it for the next channel.
#[test]
fn a_number_that_a_channel_has_already() {
    for (side, number) in [(0, 2), (1, 1)] {
        let mut world = World::new();
        connected(&mut world);
        for init in [channel(10, "chat"), negotiated(12, number), negotiated(14, number + 2), channel(16, "more")] {
            world.tell(side, init);
            world.run(0.0, |_| false);
        }
        world.tell(1 - side, negotiated(14, number + 2));
        world.run(1.0, |_| false);
        assert_eq!(closed(&world, side), [12], "side {side}");
        let mut ours: Vec<Value> = opened(&world, side).into_iter().filter(|one| one[0].as_u64().unwrap() >= 10).collect();
        ours.sort_by_key(|one| one[0].as_u64());
        assert_eq!(ours, [json!([10, number]), json!([14, number + 2]), json!([16, number + 4])], "side {side}");
    }
}

/// The answering side has the connection first. When it closes at once, its goodbye comes with the end of the handshake,
/// and the channels of the other side still wait then.
#[test]
fn the_other_side_ends_at_once() {
    for mut world in networks() {
        two_channels(&mut world);
        world.negotiate(0, json!([]), false);
        let secure = world.run(5.0, |world| {
            for at in 0..2 {
                for event in world.take_type(at, "candidate") {
                    let _ = world.ask(1 - at, json!({ "op": "addCandidate", "candidate": event["candidate"] }));
                }
            }
            !world.take_type(1, "secure").is_empty()
        });
        assert!(secure.is_some());
        let now = world.now;
        world.sides[1].peer.close(now);
        world.run(1.0, |_| false);
        assert_eq!(closed(&world, 0), [0, 2], "batches of {:?}", world.batch);
    }
}

/// The certificate is not the one of the description, so the handshake fails.
#[test]
fn a_wrong_fingerprint() {
    for side in 0..2 {
        let mut world = World::new();
        two_channels(&mut world);
        let wrong = |sdp: &Value, is_wrong: bool| {
            let sdp = sdp.as_str().unwrap();
            let at = sdp.find("a=fingerprint:sha-256 ").unwrap() + 22;
            let other = if &sdp[at..at + 2] == "00" { "11" } else { "00" };
            if is_wrong { format!("{}{other}{}", &sdp[..at], &sdp[at + 2..]) } else { sdp.into() }
        };
        let offer = world.ask(0, json!({ "op": "createOffer", "media": [], "iceRestart": false })).unwrap();
        world.tell(0, json!({ "op": "useOffer" }));
        let answer = world.ask(1, json!({ "op": "acceptOffer", "sdp": wrong(&offer["sdp"], side == 1) })).unwrap();
        world.ask(0, json!({ "op": "acceptAnswer", "sdp": wrong(&answer["sdp"], side == 0) })).unwrap();
        for at in 0..2 {
            world.tell(at, json!({ "op": "gather" }));
        }
        world.run(5.0, |world| {
            for at in 0..2 {
                for event in world.take_type(at, "candidate") {
                    let _ = world.ask(1 - at, json!({ "op": "addCandidate", "candidate": event["candidate"] }));
                }
            }
            false
        });
        assert!(world.sides[side].seen.iter().any(|event| event["state"] == "failed"), "side {side}");
        assert_eq!(closed(&world, side), [0, 2], "side {side}");
    }
}

/// A channel is in the statistics from the start, as in a browser.
#[test]
fn channels_in_the_statistics() {
    fn labels(world: &mut World) -> Vec<String> {
        let stats = world.ask(0, json!({ "op": "stats" })).unwrap();
        let mut labels: Vec<String> = stats["channels"].as_array().unwrap().iter().map(|one| one["label"].as_str().unwrap().into()).collect();
        labels.sort();
        labels
    }
    let mut world = World::new();
    two_channels(&mut world);
    world.tell(0, channel(4, "more"));
    assert_eq!(labels(&mut world), ["chat", "known", "more"]);
    world.negotiate(0, json!([]), false);
    assert_eq!(labels(&mut world), ["chat", "known", "more"], "during the handshake");
    world.tell(0, json!({ "op": "closeChannel", "key": 4 }));
    assert_eq!(labels(&mut world), ["chat", "known"]);
    world.connect().expect("a connection");
    world.run(1.0, |_| false);
    // The numbers come with the next work of the connection.
    world.tell(0, json!({ "op": "stats", "id": 1000 }));
    world.run(1.0, |_| false);
    let reply = world.take(0, |event| event["id"] == 1000).pop().unwrap();
    let mut keys: Vec<u64> = reply["value"]["channels"].as_array().unwrap().iter().map(|one| one["key"].as_u64().unwrap()).collect();
    keys.sort();
    assert_eq!(keys, [0, 1, 2], "with the one of the other side, and each once");
}

/// One round in which the answer is changed.
fn exchange(world: &mut World, from: usize, media: Value, answer_as: impl Fn(&str) -> String) -> Value {
    let offer = world.ask(from, json!({ "op": "createOffer", "media": media, "iceRestart": false })).unwrap();
    world.tell(from, json!({ "op": "useOffer" }));
    world.tell(from, json!({ "op": "gather" }));
    let answer = world.ask(1 - from, json!({ "op": "acceptOffer", "sdp": offer["sdp"] })).unwrap();
    world.tell(1 - from, json!({ "op": "gather" }));
    world.ask(from, json!({ "op": "acceptAnswer", "sdp": answer_as(answer["sdp"].as_str().unwrap()) })).unwrap();
    offer
}

/// The other side takes no data channels at first. That closes all channels, as in Chrome, also one that came after the
/// offer. A new channel asks again.
#[test]
fn a_refused_line_for_channels() {
    let in_the_group = |sdp: &str| sdp.replace("m=application 9 ", "m=application 0 ");
    let ways: [&dyn Fn(&str) -> String; 2] = [&refuse_channels, &in_the_group];
    for media in [json!([]), json!([{ "mid": null, "kind": "audio", "direction": "recvonly" }])] {
        for refuse in ways {
            let mut world = World::new();
            two_channels(&mut world);
            let offer = exchange(&mut world, 0, media.clone(), refuse);
            assert_eq!(closed(&world, 0), [0, 2], "{media}");
            let mids = offer["mids"].as_array().unwrap();
            let known = match media.as_array().unwrap().first() {
                Some(line) => json!([{ "kind": line["kind"], "direction": line["direction"], "mid": mids[0] }]),
                None => json!([]),
            };
            exchange(&mut world, 0, known.clone(), refuse);
            world.tell(0, channel(4, "again"));
            world.tell(0, negotiated(6, 7));
            world.negotiate(0, known, false);
            world.connect().expect("a connection");
            world.run(1.0, |_| false);
            let mut keys: Vec<u64> = opened(&world, 0).iter().map(|one| one[0].as_u64().unwrap()).collect();
            keys.sort();
            assert_eq!((keys, closed(&world, 0)), (vec![4, 6], vec![0, 2]), "{media}");
        }
    }
}

/// The line was in use, and one of the next descriptions refuses it.
#[test]
fn a_line_for_channels_that_ends() {
    for is_answer in [true, false] {
        let mut world = World::new();
        two_channels(&mut world);
        world.negotiate(0, json!([]), false);
        world.connect().expect("a connection");
        world.run(1.0, |_| false);
        assert_eq!(opened(&world, 0).len(), 2);
        world.tell(0, channel(4, "third"));
        if is_answer {
            exchange(&mut world, 0, json!([]), refuse_channels);
        } else {
            let offer = sdp_of(&mut world, 1);
            let answer = world.ask(0, json!({ "op": "acceptOffer", "sdp": refuse_channels(&offer) })).unwrap();
            assert_eq!(line_for_channels(&answer["sdp"]), ("0", false));
        }
        // 1 is the ordinary channel of the other side.
        assert_eq!(closed(&world, 0), [0, 1, 2, 4], "in an answer: {is_answer}");
        world.run(1.0, |_| false);
        assert_eq!(closed(&world, 0), [0, 1, 2, 4], "each one once");
        // It can come back.
        world.tell(0, channel(6, "again"));
        world.negotiate(0, json!([]), false);
        world.run(1.0, |_| false);
        assert!(opened(&world, 0).iter().any(|one| one[0] == 6), "in an answer: {is_answer}");
    }
}

/// The line of the other side has nothing in it from the start. A channel of this side still waits then, as in Chrome.
#[test]
fn an_offer_with_an_empty_line_for_channels() {
    let mut world = World::new();
    world.tell(1, channel(0, "theirs"));
    world.tell(0, channel(2, "ours"));
    let media = json!([{ "mid": null, "kind": "audio", "direction": "sendonly", "stream": "s", "track": "t" }]);
    let offer = world.ask(1, json!({ "op": "createOffer", "media": media, "iceRestart": false })).unwrap();
    world.tell(1, json!({ "op": "useOffer" }));
    world.tell(1, json!({ "op": "gather" }));
    let answer = world.ask(0, json!({ "op": "acceptOffer", "sdp": refuse_channels(offer["sdp"].as_str().unwrap()) })).unwrap();
    assert_eq!(line_for_channels(&answer["sdp"]), ("0", false), "a line without a port gets none (RFC 3264)");
    world.tell(0, json!({ "op": "gather" }));
    world.ask(1, json!({ "op": "acceptAnswer", "sdp": answer["sdp"] })).unwrap();
    assert_eq!((closed(&world, 0), closed(&world, 1)), (vec![], vec![0]));
    let known = json!([{ "kind": "audio", "direction": "recvonly", "mid": offer["mids"][0] }]);
    let next = world.negotiate(0, known, false);
    assert_eq!([&next["offer"], &next["answer"]].map(line_for_channels), [("9", true); 2]);
    world.connect().expect("a connection");
    world.run(1.0, |_| false);
    assert_eq!(opened(&world, 0).len(), 1);
}

/// The port of the line for channels, and whether the group has it.
fn line_for_channels(sdp: &Value) -> (&str, bool) {
    let sdp = sdp.as_str().unwrap();
    let line = sdp.split("m=application ").nth(1).unwrap();
    let mid = line.split("a=mid:").nth(1).unwrap().lines().next().unwrap();
    let group = sdp.lines().find_map(|line| line.strip_prefix("a=group:BUNDLE")).unwrap_or_default();
    (line.split(' ').next().unwrap(), group.split_whitespace().any(|one| one == mid))
}

/// Port 0, and not in the group.
fn refuse_channels(sdp: &str) -> String {
    let mid = sdp.split("m=application").nth(1).unwrap().split("a=mid:").nth(1).unwrap().lines().next().unwrap();
    let lines = sdp.lines().map(|line| match line.strip_prefix("a=group:BUNDLE") {
        Some(mids) => mids.split_whitespace().filter(|one| *one != mid).fold("a=group:BUNDLE".into(), |line, mid| line + " " + mid),
        None => line.replace("m=application 9 ", "m=application 0 "),
    });
    lines.collect::<Vec<_>>().join("\r\n") + "\r\n"
}

#[test]
fn many_offers_that_nobody_answers() {
    let mut world = World::new();
    for side in 0..2 {
        world.tell(side, channel(0, "first"));
    }
    for _ in 0..1000 {
        sdp_of(&mut world, 0);
        world.tell(0, json!({ "op": "useOffer" }));
        world.tell(0, json!({ "op": "rollback" }));
    }
    for side in 0..2 {
        world.tell(side, negotiated(2, LAST_STREAM));
    }
    world.negotiate(0, json!([]), false);
    world.connect().expect("a connection");
    world.run(1.0, |_| false);
    for side in 0..2 {
        assert!(opened(&world, side).contains(&json!([2, LAST_STREAM])), "side {side}");
    }
}

/// All of them are the same name for str0m, and each one needs a name of its own.
#[test]
fn very_many_lines_with_similar_names() {
    let mut world = World::new();
    let media = json!([{ "mid": null, "kind": "audio", "direction": "sendonly", "stream": "s", "track": "t" }]);
    let offer = world.ask(1, json!({ "op": "createOffer", "media": media, "iceRestart": false })).unwrap();
    let (sdp, mid) = (offer["sdp"].as_str().unwrap(), offer["mids"][0].as_str().unwrap());
    let (session, line) = sdp.split_at(sdp.find("m=").unwrap());
    let mut ask = |count: usize| {
        let names: Vec<String> = (0..count).map(|at| format!("the-same-16-letters-{at}")).collect();
        let lines: String = names.iter().map(|name| line.replace(&format!("a=mid:{mid}"), &format!("a=mid:{name}"))).collect();
        let session = session.replace(&format!("BUNDLE {mid}"), &format!("BUNDLE {}", names.join(" ")));
        let answer = world.ask(0, json!({ "op": "checkOffer", "sdp": format!("{session}{lines}") }));
        if answer.is_ok() {
            let answer = world.ask(0, json!({ "op": "acceptOffer", "sdp": format!("{session}{lines}") })).unwrap();
            assert_eq!(answer["sdp"].as_str().unwrap().split("a=mid:").skip(1).map(|part| part.lines().next().unwrap()).collect::<Vec<_>>(), names);
        }
        answer.map(|_| ())
    };
    assert_eq!(ask(1001), Err("InvalidAccessError".into()));
    assert_eq!(ask(100_000), Err("InvalidAccessError".into()));
    assert_eq!(ask(1000), Ok(()));
}
