//! Two peers in a network with its own clock.

mod world;

use serde_json::{Value, json};
use world::{STUN, World, channel};

/// Both sides connected, with one channel that side 0 opened.
fn connected(world: &mut World) -> f64 {
    world.tell(0, channel(0, "first"));
    world.negotiate(0, json!([]), false);
    let seconds = world.connect().expect("a connection");
    assert!(world.run(5.0, |world| !world.take_type(0, "channelOpen").is_empty()).is_some());
    seconds
}

fn turn(url: &str) -> Value {
    json!([{ "urls": [url], "username": "user", "credential": "pass" }])
}

fn configure(world: &mut World, servers: Value, relay_only: bool) {
    let certificates = world.certificates.clone();
    for at in 0..2 {
        world.tell(at, json!({ "op": "configure", "servers": servers, "relayOnly": relay_only, "certificates": certificates }));
    }
}

fn states(world: &mut World, at: usize) -> Vec<String> {
    world.take_type(at, "ice").iter().map(|event| event["state"].as_str().unwrap().into()).collect()
}

#[test]
fn messages_both_ways() {
    let mut world = World::new();
    let seconds = connected(&mut world);
    assert!(seconds < 1.0, "{seconds}");
    assert_eq!(states(&mut world, 0).last().unwrap(), "completed");
    assert!(world.run(5.0, |world| world.sides[1].seen.iter().any(|event| event["type"] == "channel")).is_some());
    let remote = world.take_type(1, "channel").remove(0);
    assert_eq!((&remote["label"], &remote["ordered"], &remote["maxRetransmits"]), (&json!("first"), &json!(true), &Value::Null));

    // The largest message that a browser takes, and more of them than fit in the buffer.
    let key = remote["key"].as_u64().unwrap() as u32;
    let big: Vec<u8> = (0..262144u32).map(|n| (n * 7) as u8).collect();
    for _ in 0..6 {
        world.sides[0].peer.send(0, true, big.clone());
    }
    world.sides[0].peer.send(0, false, "Grüße".into());
    world.sides[1].peer.send(key, true, vec![1, 2, 3]);
    let mut received = vec![];
    assert!(world.run(20.0, |world| {
        received.extend(world.messages(1));
        received.len() == 7
    }).is_some());
    assert!(received[..6].iter().all(|message| *message == (key, true, big.clone())));
    assert_eq!(received[6..], [(key, false, "Grüße".as_bytes().to_vec())]);
    world.run(1.0, |_| false);
    assert_eq!(world.messages(0), [(0, true, vec![1, 2, 3])]);
    let sent: u64 = world.take_type(0, "channelSent").iter().map(|event| event["bytes"].as_u64().unwrap()).sum();
    assert_eq!(sent, 6 * 262144 + 7);

    let stats = world.ask(0, json!({ "op": "stats" })).unwrap();
    assert_eq!((&stats["channels"][0]["messagesSent"], &stats["channels"][0]["bytesReceived"]), (&json!(7), &json!(3)));
    assert!(stats["bytesSent"].as_u64().unwrap() > 6 * 262144);
    let trip = stats["pair"]["roundTripTime"].as_f64().unwrap();
    assert!((0.03..0.06).contains(&trip), "{trip}");
    assert_eq!(stats["local"][0]["type"], "host");
}

#[test]
fn loss() {
    let mut world = World::new();
    world.loss = 10;
    connected(&mut world);
    for n in 0..300 {
        world.sides[0].peer.send(0, false, format!("{n} {}", "x".repeat(2000)).into());
    }
    let mut received = vec![];
    assert!(world.run(60.0, |world| {
        received.extend(world.messages(1));
        received.len() == 300
    }).is_some());
    for (n, (_, _, data)) in received.iter().enumerate() {
        assert!(data.starts_with(format!("{n} ").as_bytes()), "message {n}");
    }
}

#[test]
fn channel_options_and_closing() {
    let mut world = World::new();
    connected(&mut world);
    world.run(1.0, |_| false);
    world.take_type(1, "channel");
    // Needs no new offer.
    let mut fast = channel(2, "fast");
    fast["ordered"] = json!(false);
    fast["maxRetransmits"] = json!(0);
    fast["protocol"] = json!("input");
    world.tell(0, fast);
    // Both sides know this one, so nobody announces it.
    for at in 0..2 {
        let mut known = channel(4, "known");
        known["negotiated"] = json!(100);
        world.tell(at, known);
    }
    world.run(1.0, |_| false);
    let remote = world.take_type(1, "channel");
    assert_eq!(remote.len(), 1);
    assert_eq!((&remote[0]["label"], &remote[0]["protocol"], &remote[0]["ordered"], &remote[0]["maxRetransmits"]), (&json!("fast"), &json!("input"), &json!(false), &json!(0)));
    assert!(world.take_type(1, "channelOpen").iter().any(|event| event["key"] == 4 && event["stream"] == 100));
    world.sides[1].peer.send(4, false, "here".into());
    world.run(1.0, |_| false);
    assert_eq!(world.messages(0), [(4, false, b"here".to_vec())]);

    // What was sent before `close()` still arrives.
    world.sides[0].peer.send(2, false, "last".into());
    world.tell(0, json!({ "op": "closeChannel", "key": 2 }));
    world.run(2.0, |_| false);
    assert_eq!(world.messages(1).last().unwrap().2, b"last");
    assert_eq!(world.take_type(1, "channelClosed"), [json!({ "type": "channelClosed", "key": remote[0]["key"] })]);
    assert_eq!(world.take_type(0, "channelClosed"), [json!({ "type": "channelClosed", "key": 2 })]);

    // The end of the connection closes the rest.
    let now = world.now;
    world.sides[0].peer.close(now);
    world.run(2.0, |_| false);
    assert_eq!(world.take_type(1, "channelClosed").len(), 2);
    assert_eq!(world.take_type(1, "closed").len(), 1);
    assert_eq!(states(&mut world, 1).last().unwrap(), "disconnected");
}

#[test]
fn public_addresses() {
    let mut world = World::new();
    world.direct = false;
    configure(&mut world, json!([{ "urls": [format!("stun:{STUN}")] }]), false);
    let seconds = connected(&mut world);
    assert!(seconds < 2.0, "{seconds}");
    assert_eq!(world.candidate_types(0), ["host", "srflx"]);
    assert!(world.run(1.0, |world| !world.take(0, |event| event["state"] == "complete").is_empty()).is_some());
    let public = world.sides[0].seen.iter().find(|event| event["url"] == format!("stun:{STUN}")).unwrap();
    assert!(public["candidate"].as_str().unwrap().contains(" 198.51.100.1 "), "{public}");
}

#[test]
fn relays() {
    for (transport, url) in [
        ("udp", "turn:turn.test:3479"),
        ("tcp", "turn:turn.test:3479?transport=tcp"),
        ("tls", "turns:turn.test:3479"),
    ] {
        let mut world = World::new();
        world.direct = false;
        world.names.insert("turn.test", "203.0.113.9:0".parse().unwrap());
        world.add_turn("203.0.113.9:3479", transport);
        configure(&mut world, turn(url), true);
        let seconds = connected(&mut world);
            assert!(seconds < 2.0, "{transport} {seconds}");
        // No address of the computer may get out.
        assert_eq!(world.candidate_types(0), ["relay"], "{transport}");
        let candidate = world.sides[0].seen.iter().find(|event| event["type"] == "candidate").unwrap().clone();
        assert_eq!((&candidate["relayProtocol"], &candidate["url"]), (&json!(transport), &json!(url)));
        assert!(!candidate.to_string().contains("10.0.1.2") && !candidate.to_string().contains("198.51.100"), "{candidate}");

        for n in 0..200 {
            world.sides[0].peer.send(0, false, format!("{n} {}", "x".repeat(3000)).into());
        }
        let mut count = 0;
        assert!(world.run(30.0, |world| {
            count += world.messages(1).len();
            count == 200
        }).is_some(), "{transport} {count}");
        assert!(world.relayed > 400, "{}", world.relayed);

        // Longer than an allocation and its permissions live without a refresh.
        world.run(1500.0, |_| false);
        world.sides[0].peer.send(0, false, "late".into());
        assert!(world.run(2.0, |world| !world.messages(1).is_empty()).is_some(), "{transport}");
        assert!(world.take_type(0, "candidateError").is_empty());
    }
}

#[test]
fn servers_that_do_not_work() {
    let mut world = World::new();
    world.names.insert("turn.test", "203.0.113.9:0".parse().unwrap());
    world.names.insert("silent.test", "203.0.113.77:0".parse().unwrap());
    world.add_turn("203.0.113.9:3479", "tls");
    // Certificates of somebody else.
    let mut other = World::new();
    other.add_turn("203.0.113.9:3479", "tls");
    world.certificates = other.certificates;
    let servers = json!([
        { "urls": ["turns:turn.test:3479", "turn:silent.test", "turn:unknown.test"], "username": "user", "credential": "pass" },
        { "urls": ["stun:silent.test"] },
    ]);
    configure(&mut world, servers, false);
    // The connection does not wait for them.
    assert!(connected(&mut world) < 1.0);
    let complete = world.run(60.0, |world| !world.take(0, |event| event["state"] == "complete").is_empty());
    assert!(complete.is_some_and(|seconds| seconds < 16.0), "{complete:?}");
    let mut failed: Vec<String> = world.take_type(0, "candidateError").iter().map(|event| event["url"].as_str().unwrap().into()).collect();
    failed.sort();
    failed.dedup();
    assert_eq!(failed, ["stun:silent.test", "turn:silent.test", "turn:unknown.test", "turns:turn.test:3479"]);
    let failure = world.sides[0].seen.iter().find(|event| event["url"] == "turns:turn.test:3479").unwrap();
    assert!(failure["text"].as_str().unwrap().contains("certificate"), "{failure}");
}

#[test]
fn wrong_password() {
    let mut world = World::new();
    world.add_turn("203.0.113.9:3479", "udp");
    configure(&mut world, json!([{ "urls": ["turn:203.0.113.9:3479"], "username": "user", "credential": "wrong" }]), true);
    world.tell(0, channel(0, "first"));
    world.negotiate(0, json!([]), false);
    let seconds = world.run(30.0, |world| !world.take(0, |event| event["state"] == "complete").is_empty());
    assert!(seconds.is_some_and(|seconds| seconds < 1.0), "{seconds:?}");
    let errors = world.take_type(0, "candidateError");
    assert_eq!((errors.len(), &errors[0]["code"]), (1, &json!(401)));
}

#[test]
fn hidden_names() {
    let mut world = World::new();
    world.tell(0, channel(0, "first"));
    world.negotiate(0, json!([]), false);
    world.run(1.0, |_| false);
    world.names.insert("0a1b.local", "10.0.1.2:0".parse().unwrap());
    let candidate = world.take_type(0, "candidate").remove(0)["candidate"].as_str().unwrap().replace("10.0.1.2", "0a1b.local");
    world.ask(1, json!({ "op": "addCandidate", "candidate": candidate })).unwrap();
    world.ask(1, json!({ "op": "addCandidate", "candidate": candidate.replace("0a1b", "unknown") })).unwrap();
    // Side 0 learns the address of side 1 from its packets.
    assert!(world.run(5.0, |world| !world.take_type(0, "secure").is_empty()).is_some());

    let tcp = "candidate:1 1 tcp 1518280447 10.0.1.2 9 typ host tcptype active";
    assert_eq!(world.ask(1, json!({ "op": "addCandidate", "candidate": tcp })), Ok(Value::Null));
    assert_eq!(world.ask(1, json!({ "op": "addCandidate", "candidate": "candidate:nonsense" })), Err("OperationError".into()));
}

#[test]
fn candidates_inside_the_description() {
    let mut world = World::new();
    world.tell(0, channel(0, "first"));
    let offer = world.ask(0, json!({ "op": "createOffer", "media": [], "iceRestart": false })).unwrap();
    world.tell(0, json!({ "op": "useOffer" }));
    world.tell(0, json!({ "op": "gather" }));
    world.run(1.0, |_| false);
    let candidate = world.take_type(0, "candidate").remove(0)["candidate"].as_str().unwrap().to_owned();
    let sdp = format!("{}a={candidate}\r\n", offer["sdp"].as_str().unwrap());
    let answer = world.ask(1, json!({ "op": "acceptOffer", "sdp": sdp })).unwrap();
    world.tell(1, json!({ "op": "gather" }));
    world.ask(0, json!({ "op": "acceptAnswer", "sdp": answer["sdp"] })).unwrap();
    assert!(world.run(5.0, |world| !world.take_type(1, "secure").is_empty()).is_some());
}

#[test]
fn media_and_new_offers() {
    let mut world = World::new();
    let video = |mid: Value, direction: &str| json!({ "mid": mid, "kind": "video", "direction": direction, "stream": "s", "track": "t" });
    let round = world.negotiate(0, json!([video(Value::Null, "recvonly")]), false);
    assert!(world.connect().is_some());
    let (offer, answer) = (round["offer"].as_str().unwrap(), round["answer"].as_str().unwrap());
    let mid = round["mids"][0].clone();
    assert!(offer.contains("H264") && offer.contains("a=recvonly") && !offer.contains("VP8"), "{offer}");
    assert!(offer.contains(&format!("a=mid:{}", mid.as_str().unwrap())) && offer.contains("a=ice-options:trickle"));
    assert!(answer.contains("a=sendonly"), "{answer}");

    // An offer that is taken back leaves no trace, and the other side can offer now.
    let changed = world.ask(0, json!({ "op": "createOffer", "media": [video(mid.clone(), "inactive")], "iceRestart": false })).unwrap();
    assert!(changed["sdp"].as_str().unwrap().contains("a=inactive"));
    world.tell(0, json!({ "op": "rollback" }));
    assert_eq!(world.ask(0, json!({ "op": "acceptAnswer", "sdp": answer })), Err("InvalidStateError".into()));
    let audio = json!({ "mid": null, "kind": "audio", "direction": "sendrecv", "stream": "s", "track": "a" });
    world.tell(1, channel(0, "later"));
    let round = world.negotiate(1, json!([video(mid.clone(), "sendonly"), audio]), false);
    let (offer, answer) = (round["offer"].as_str().unwrap(), round["answer"].as_str().unwrap());
    assert!(offer.contains("m=audio") && offer.contains("m=application") && offer.contains("a=msid:s a"), "{offer}");
    assert!(answer.contains("a=recvonly") && answer.contains("a=sendrecv"), "{answer}");
    assert!(world.run(3.0, |world| !world.take_type(0, "channel").is_empty()).is_some());

    // Nothing changed: an offer is still possible.
    assert!(world.negotiate(0, json!([video(mid, "recvonly")]), false)["offer"].as_str().unwrap().contains("m=video"));
    assert!(world.run(3.0, |world| states(world, 0).last().is_some_and(|state| state == "completed" || state == "connected")).is_some());

    assert_eq!(World::new().ask(0, json!({ "op": "createOffer", "media": [], "iceRestart": false })), Err("OperationError".into()));
    assert_eq!(World::new().ask(0, json!({ "op": "checkOffer", "sdp": "v=0" })), Err("InvalidAccessError".into()));
}

#[test]
fn lost_network_and_restart() {
    let mut world = World::new();
    connected(&mut world);
    states(&mut world, 0);
    world.cut = true;
    let mut seen: Vec<(String, u64)> = vec![];
    let begun = world.now;
    world.run(90.0, |world| {
        let now = (world.now - begun).as_secs();
        seen.extend(states(world, 0).into_iter().map(|state| (state, now)));
        false
    });
    assert_eq!(seen.iter().map(|(state, _)| state.as_str()).collect::<Vec<_>>(), ["disconnected", "failed"]);
    assert!(seen[0].1 <= 30 && seen[1].1 <= 50, "{seen:?}");

    world.cut = false;
    let old = world.sides[0].seen.iter().rfind(|event| event["type"] == "candidate").unwrap()["ufrag"].clone();
    world.take_type(0, "candidate");
    world.negotiate(0, json!([]), true);
    let fresh = world.sides[0].seen.iter().rfind(|event| event["type"] == "candidate").unwrap()["ufrag"] != old;
    assert!(fresh, "the candidates come again with the new credentials");
    let mut back = false;
    assert!(world.run(30.0, |world| {
        for at in 0..2 {
            for event in world.take_type(at, "candidate") {
                world.ask(1 - at, json!({ "op": "addCandidate", "candidate": event["candidate"] })).unwrap();
            }
        }
        back |= states(world, 0).iter().any(|state| state == "connected" || state == "completed");
        back
    }).is_some());
    // The old channel goes on.
    world.sides[0].peer.send(0, false, "still here".into());
    assert!(world.run(20.0, |world| !world.messages(1).is_empty()).is_some());
}

/// Android stops the threads of an app that is in the background for a while.
#[test]
fn the_system_stops_one_side() {
    for seconds in [3.0, 10.0, 25.0, 45.0, 120.0] {
        let mut world = World::new();
        connected(&mut world);
        states(&mut world, 1);
        world.stopped = Some(1);
        for _ in 0..200 {
            world.sides[0].peer.send(0, true, vec![1; 60_000]);
        }
        world.run(seconds, |_| false);
        world.stopped = None;
        let mut messages = 0;
        let back = world.run(20.0, |world| {
            messages += world.messages(1).len();
            messages == 200
        });
        assert!(back.is_some(), "{messages} of 200 messages after {seconds} s");
        world.run(1.0, |_| false);
        for side in 0..2 {
            let last = states(&mut world, side).pop();
            assert!(last.as_deref().is_none_or(|last| ["connected", "completed"].contains(&last)), "{last:?} after {seconds} s");
        }
    }
}

/// The app hears of it when the other side has left meanwhile, also with old packets of it in the socket.
#[test]
fn the_other_side_is_gone_after_a_stop() {
    let mut world = World::new();
    connected(&mut world);
    states(&mut world, 1);
    world.stopped = Some(1);
    world.run(45.0, |_| false);
    world.stopped = None;
    world.cut = true;
    let mut seen = vec![];
    world.run(60.0, |world| {
        seen.extend(states(world, 1));
        seen.last().is_some_and(|last| last == "failed")
    });
    assert_eq!(seen, ["disconnected", "failed"]);
}

#[test]
fn data_on_the_old_way_after_a_restart() {
    let mut world = World::new();
    connected(&mut world);
    world.sides[0].moved = Some(50000);
    let offer = world.ask(0, json!({ "op": "createOffer", "media": [], "iceRestart": true })).unwrap();
    world.tell(0, json!({ "op": "useOffer" }));
    // The new address is a surprise for the other side.
    let offer: String = offer["sdp"].as_str().unwrap().split_inclusive('\n').filter(|line| !line.starts_with("a=candidate")).collect();
    let answer = world.ask(1, json!({ "op": "acceptOffer", "sdp": offer })).unwrap();
    world.ask(0, json!({ "op": "acceptAnswer", "sdp": answer["sdp"] })).unwrap();
    for text in ["one", "two", "three"] {
        world.sides[0].peer.send(0, false, text.into());
        let seconds = world.run(5.0, |world| !world.messages(1).is_empty());
        assert!(seconds.is_some_and(|seconds| seconds < 0.1), "{text}: {seconds:?}");
        world.run(0.5, |_| false);
    }
}

#[test]
fn nobody_answers() {
    let mut world = World::new();
    world.cut = true;
    world.tell(0, channel(0, "first"));
    world.negotiate(0, json!([]), false);
    let mut seen = vec![];
    world.run(100.0, |world| {
        for event in world.take_type(1, "candidate") {
            world.ask(0, json!({ "op": "addCandidate", "candidate": event["candidate"] })).unwrap();
        }
        seen.extend(states(world, 0));
        false
    });
    assert_eq!(seen, ["checking", "failed"]);
}
