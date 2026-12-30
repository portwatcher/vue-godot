//! `iceServers`: the addresses of STUN and TURN servers (RFC 7064 and 7065).

use serde::Deserialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Transport {
    Udp,
    Tcp,
    Tls,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Server {
    pub url: String,
    /// A TURN server relays, a STUN server only tells the public address.
    pub relays: bool,
    pub host: String,
    pub port: u16,
    pub transport: Transport,
    pub username: String,
    pub credential: String,
}

/// One entry of `iceServers`.
#[derive(Clone, Debug, Deserialize)]
pub struct Entry {
    pub urls: Vec<String>,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub credential: String,
}

/// `stun:host`, `turn:host:port?transport=tcp`, `turns:[::1]:443`. None for what cannot be used.
fn parse(url: &str, entry: &Entry) -> Option<Server> {
    let (scheme, rest) = url.split_once(':')?;
    let (address, query) = rest.split_once('?').unwrap_or((rest, ""));
    let (host, port) = match address.strip_prefix('[') {
        Some(rest) => {
            let (host, after) = rest.split_once(']')?;
            (host, after.strip_prefix(':'))
        }
        None => address.split_once(':').map_or((address, None), |(host, port)| (host, Some(port))),
    };
    let asked = query.split('&').find_map(|pair| pair.strip_prefix("transport="));
    let (relays, secure) = match scheme.to_ascii_lowercase().as_str() {
        "stun" => (false, false),
        "turn" => (true, false),
        "turns" => (true, true),
        _ => return None,
    };
    let transport = match (secure, asked) {
        (true, None | Some("tcp")) => Transport::Tls,
        (false, None | Some("udp")) => Transport::Udp,
        (false, Some("tcp")) if relays => Transport::Tcp,
        _ => return None,
    };
    let port = match port {
        Some(port) => port.parse().ok()?,
        None if secure => 5349,
        None => 3478,
    };
    (!host.is_empty()).then(|| Server {
        url: url.into(),
        relays,
        host: host.into(),
        port,
        transport,
        username: entry.username.clone(),
        credential: entry.credential.clone(),
    })
}

/// Every server that can be used. The JavaScript part has already refused what a browser refuses.
pub fn parse_all(entries: &[Entry]) -> Vec<Server> {
    entries.iter().flat_map(|entry| entry.urls.iter().filter_map(|url| parse(url, entry))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn one(url: &str) -> Option<(bool, String, u16, Transport)> {
        let entry = Entry { urls: vec![url.into()], username: "u".into(), credential: "p".into() };
        parse_all(&[entry]).pop().map(|s| (s.relays, s.host, s.port, s.transport))
    }

    #[test]
    fn urls() {
        assert_eq!(one("stun:a.test"), Some((false, "a.test".into(), 3478, Transport::Udp)));
        assert_eq!(one("turn:a.test:80?transport=tcp"), Some((true, "a.test".into(), 80, Transport::Tcp)));
        assert_eq!(one("turn:a.test?transport=udp"), Some((true, "a.test".into(), 3478, Transport::Udp)));
        assert_eq!(one("turns:a.test?transport=tcp"), Some((true, "a.test".into(), 5349, Transport::Tls)));
        assert_eq!(one("TURNS:[2001:db8::1]:443"), Some((true, "2001:db8::1".into(), 443, Transport::Tls)));
        // TURN over DTLS, STUN over TCP and other schemes.
        for url in ["turns:a.test?transport=udp", "stun:a.test?transport=tcp", "http://a.test", "turn:", "turn:a.test:x"] {
            assert_eq!(one(url), None, "{url}");
        }
    }
}
