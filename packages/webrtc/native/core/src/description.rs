//! Session descriptions as text: what str0m does not check, and the names of the media lines.
//!
//! str0m finds some errors only after it has changed the connection, and one of them ends the process. So a description
//! is checked before str0m sees it.

use std::collections::{HashMap, HashSet};

/// A packet for ICE has the names of both sides, and str0m takes 128 bytes for them. Its own name has 16.
const MAX_ICE_NAME: usize = 111;
/// RFC 8839.
const MAX_ICE_PASSWORD: usize = 256;
/// The part of a name that str0m keeps.
const NAME_LENGTH: usize = 16;
const NAME_IN_PACKETS: &str = "urn:ietf:params:rtp-hdrext:sdes:mid";

/// Each line costs time in every search, and nobody needs so many.
const MAX_LINES: usize = 1000;

/// The session part, or an `m=` line with what follows it.
struct Part<'a>(Vec<&'a str>);

impl<'a> Part<'a> {
    fn values(&self, name: &str) -> impl Iterator<Item = &'a str> {
        self.0.iter().filter_map(move |line| line.strip_prefix("a=")?.strip_prefix(name)?.strip_prefix(':'))
    }

    fn value(&self, name: &str) -> Option<&'a str> {
        self.values(name).next().map(str::trim)
    }

    fn mid(&self) -> &'a str {
        self.value("mid").unwrap_or_default()
    }

    fn kind(&self) -> &'a str {
        self.0[0].split(' ').next().unwrap_or_default()
    }

    fn port(&self) -> &'a str {
        self.0[0].split(' ').nth(1).unwrap_or_default()
    }
}

/// The session part, and the parts of the `m=` lines.
fn split(sdp: &str) -> (Part<'_>, Vec<Part<'_>>) {
    let (mut session, mut media) = (Part(vec![]), vec![]);
    for line in sdp.lines() {
        if line.starts_with("m=") {
            media.push(Part(vec![line]));
        } else {
            media.last_mut().unwrap_or(&mut session).0.push(line);
        }
    }
    (session, media)
}

fn bundle<'a>(session: &Part<'a>) -> Option<Vec<&'a str>> {
    session.values("group").find_map(|group| group.strip_prefix("BUNDLE").map(|mids| mids.split_whitespace().collect()))
}

/// Port 0 says that nobody uses the line. With `a=bundle-only` it says that the line has no port of its own (RFC 9143).
/// As in Chrome, the group does not count. `sdp.ts` has the same rule.
fn is_used(part: &Part) -> bool {
    part.port() != "0" || part.0.iter().any(|line| line.trim_end() == "a=bundle-only")
}

/// Everything that has to be there before str0m may see the description.
pub fn check(sdp: &str) -> Result<(), String> {
    let (session, media) = split(sdp);
    if media.is_empty() {
        return Err("The description has no m= line".into());
    }
    if media.len() > MAX_LINES {
        return Err(format!("The description has more than {MAX_LINES} m= lines"));
    }
    let mut names = HashSet::new();
    for (at, part) in media.iter().enumerate() {
        if part.values("mid").count() != 1 {
            return Err(format!("The m= line {at} has not one a=mid"));
        }
        if !names.insert(part.mid()) {
            return Err(format!("Two m= lines have the name {}", part.mid()));
        }
    }
    let mids: Vec<&str> = media.iter().filter(|part| is_used(part)).map(Part::mid).collect();
    let unused: HashSet<&str> = media.iter().filter(|part| !is_used(part)).map(Part::mid).collect();
    let group = bundle(&session).map(|group| group.into_iter().filter(|mid| !unused.contains(mid)).collect::<Vec<_>>());
    if group.map_or(mids.len() > 1, |group| group != mids) {
        return Err("a=group:BUNDLE does not have all lines in their order".into());
    }
    // All lines take the way of the first one.
    let transport: Vec<&Part> = match mids.first() {
        Some(first) => media.iter().filter(|part| part.mid() == *first).collect(),
        None => media.iter().collect(),
    };
    let find = |name: &str| transport.iter().find_map(|part| part.value(name)).or(session.value(name));
    match (find("ice-ufrag"), find("ice-pwd")) {
        (Some(name), Some(password)) if name.len() <= MAX_ICE_NAME && password.len() <= MAX_ICE_PASSWORD => {}
        (Some(_), Some(_)) => return Err("a=ice-ufrag or a=ice-pwd is too long".into()),
        _ => return Err("The description has no a=ice-ufrag or no a=ice-pwd".into()),
    }
    find("fingerprint").map(|_| ()).ok_or("The description has no a=fingerprint".into())
}

/// Whether the answer has the lines of the offer.
pub fn check_answer(offer: &str, answer: &str) -> Result<(), String> {
    check(answer)?;
    let lines = |sdp| split(sdp).1.iter().map(|part| (part.kind().to_string(), part.mid().to_string())).collect::<Vec<_>>();
    if lines(offer) == lines(answer) { Ok(()) } else { Err("The answer has other lines than the offer".into()) }
}

/// The answer with port 0 for each line that the offer does not use, and without these lines in the group (RFC 3264, RFC
/// 9143). str0m does not look at the port of the line for data channels.
pub fn refuse_unused(offer: &str, answer: &str) -> String {
    let unused: Vec<&str> = split(offer).1.iter().filter(|part| !is_used(part)).map(Part::mid).collect();
    if unused.is_empty() {
        return answer.into();
    }
    let (session, media) = split(answer);
    let mut lines: Vec<String> = vec![];
    for line in session.0 {
        lines.push(match line.strip_prefix("a=group:BUNDLE") {
            Some(mids) => mids.split_whitespace().filter(|mid| !unused.contains(mid)).fold("a=group:BUNDLE".into(), |line, mid| line + " " + mid),
            None => line.into(),
        });
    }
    for part in media {
        let mut words: Vec<&str> = part.0[0].split(' ').collect();
        if unused.contains(&part.mid()) && words.len() > 1 {
            words[1] = "0";
        }
        lines.push(words.join(" "));
        lines.extend(part.0[1..].iter().map(|line| line.to_string()));
    }
    lines.join("\r\n") + "\r\n"
}

/// The name of the ICE credentials.
pub fn ice_name(sdp: &str) -> Option<String> {
    let (session, media) = split(sdp);
    media.iter().find_map(|part| part.value("ice-ufrag")).or(session.value("ice-ufrag")).map(String::from)
}

/// What str0m makes of a name that a packet has.
fn as_read(name: &str) -> String {
    name.chars().map(|letter| if letter.is_ascii_alphanumeric() { letter } else { '_' }).take(NAME_LENGTH).collect()
}

/// Whether the description has a line for data channels that is in use.
pub fn has_channels(sdp: &str) -> bool {
    split(sdp).1.iter().any(|part| part.kind() == "m=application" && is_used(part))
}

/// Whether the description has a line for data channels, in use or not.
pub fn has_line(sdp: &str) -> bool {
    sdp.lines().any(|line| line.starts_with("m=application "))
}

/// The names of the lines, outside and inside of str0m. str0m keeps 16 letters and digits of a name, and it takes no name
/// for a line of its own. Only names that differ are here.
#[derive(Default)]
pub struct Names {
    to_inside: HashMap<String, String>,
    to_outside: HashMap<String, String>,
}

impl Names {
    pub fn inside(&self, name: &str) -> String {
        self.to_inside.get(name).map_or(name, String::as_str).into()
    }

    pub fn outside(&self, name: &str) -> String {
        self.to_outside.get(name).map_or(name, String::as_str).into()
    }

    fn insert(&mut self, outside: &str, inside: &str) {
        self.to_inside.insert(outside.into(), inside.into());
        self.to_outside.insert(inside.into(), outside.into());
    }

    /// The lines of `inside` get the names that the same lines have in `outside`.
    pub fn pair(&mut self, outside: &str, inside: &str) {
        for (outside, inside) in split(outside).1.iter().zip(split(inside).1) {
            let (outside, inside) = (outside.mid(), inside.mid());
            if let Some(before) = self.to_inside.remove(outside) {
                self.to_outside.remove(&before);
            }
            if outside != inside {
                self.insert(outside, inside);
            }
        }
    }

    /// A description of the other side, as str0m takes it.
    pub fn import(&mut self, sdp: &str) -> String {
        let (_, media) = split(sdp);
        let names: HashSet<&str> = media.iter().map(Part::mid).collect();
        // One count for all lines: nothing looks at a name that is taken again.
        let mut more = (0..).map(|n| format!("line{n}"));
        for part in &media {
            let name = part.mid();
            let read = as_read(name);
            let fits = !name.is_empty() && read == name;
            if self.to_inside.contains_key(name) || fits && !self.to_outside.contains_key(name) {
                continue;
            }
            // Two long names can be the same for str0m.
            let free = std::iter::once(read).chain(&mut more).find(|inside| !inside.is_empty() && !names.contains(inside.as_str()) && !self.to_outside.contains_key(inside));
            self.insert(name, &free.unwrap_or_default());
        }
        self.rename(sdp, |name| self.inside(name), true)
    }

    /// A description of str0m, as the other side gets it.
    pub fn export(&self, sdp: &str) -> String {
        self.rename(sdp, |name| self.outside(name), false)
    }

    fn rename(&self, sdp: &str, name: impl Fn(&str) -> String, import: bool) -> String {
        let (session, media) = split(sdp);
        let mut lines: Vec<String> = vec![];
        for part in std::iter::once(&session).chain(&media) {
            let mid = part.mid();
            // Packets have the name of their line too, and there str0m writes and reads its own one. The other side would
            // drop them, so such lines are told apart by their sources. The name can stay in packets that only come in,
            // when str0m reads it the same way.
            let (new, comes) = (name(mid), if import { "a=sendonly" } else { "a=recvonly" });
            let (outside, inside) = if import { (mid, new.as_str()) } else { (new.as_str(), mid) };
            let hide = outside != inside && !(as_read(outside) == inside && part.0.contains(&comes));
            for line in &part.0 {
                if let Some(mid) = line.strip_prefix("a=mid:") {
                    lines.push(format!("a=mid:{}", name(mid.trim())));
                } else if let Some(mids) = line.strip_prefix("a=group:BUNDLE") {
                    lines.push(mids.split_whitespace().fold("a=group:BUNDLE".into(), |line, mid| line + " " + &name(mid)));
                } else if !(hide && line.starts_with("a=extmap:") && line.contains(NAME_IN_PACKETS)) {
                    lines.push(line.to_string());
                }
            }
        }
        lines.join("\r\n") + "\r\n"
    }
}
