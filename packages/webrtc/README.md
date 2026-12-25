# @vue-godot/webrtc

`RTCPeerConnection` for Vue Godot. A native Godot add-on does the network, the encryption and the descriptions; the rules of the
W3C recommendation are in JavaScript.

> **In progress.** Data channels and connections to browsers work on macOS. Tracks arrive and are counted, but there is no picture
> and no sound yet. [Limits](#limits) has the list.

## Installation

```bash
npm install @vue-godot/webrtc @vue-godot/browser
```

At run time an app also needs the native add-on `vuegodot_webrtc` in `addons/`. There is no release of it yet. To build it in this
repository:

```bash
npm run build:native --workspace=packages/webrtc
```

The build needs a Mac with the Xcode command line tools, Rust and Python 3. The result is in `packages/webrtc/addon`.

## Quick start

```ts
import '@vue-godot/browser/register'
import '@vue-godot/webrtc/register'
```

After that the code is that of a browser:

```ts
const pc = new RTCPeerConnection({
  iceServers: [{ urls: 'turns:turn.example.com', username, credential }],
})
const commands = pc.createDataChannel('commands')
commands.onmessage = ({ data }) => console.log(data)
pc.onicecandidate = ({ candidate }) => signaling.send({ candidate })
pc.onnegotiationneeded = async () => {
  await pc.setLocalDescription()
  signaling.send({ description: pc.localDescription })
}
signaling.onmessage = async ({ description, candidate }) => {
  if (candidate) return pc.addIceCandidate(candidate)
  await pc.setRemoteDescription(description)
  if (description.type === 'offer') {
    await pc.setLocalDescription()
    signaling.send({ description: pc.localDescription })
  }
}
```

Without the add-on, or on a platform that it does not support, `register` installs nothing. An app can ask with
`'RTCPeerConnection' in globalThis` or `isWebRTCSupported()`.

For the global types, add `import '@vue-godot/webrtc/globals'` next to the one of `@vue-godot/browser/globals`.

## Provided APIs

| Export | Global | Description |
|---|---|---|
| `GodotRTCPeerConnection` | `RTCPeerConnection` | Offers, answers, rollback, trickle ICE, ICE restart, `addTrack`, `addTransceiver`, `getStats` |
| `GodotRTCDataChannel` | `RTCDataChannel` | Text, `ArrayBuffer`, views and `Blob`; ordered or not, with a limit of time or of repeats, negotiated by the app or in band |
| `GodotRTCRtpTransceiver`, `GodotRTCRtpSender`, `GodotRTCRtpReceiver` | `RTCRtp…` | The media lines |
| `GodotRTCSessionDescription`, `GodotRTCIceCandidate` | `RTC…` | Values for `JSON.stringify()` |
| `GodotRTCTrackEvent`, `GodotRTCDataChannelEvent`, `GodotRTCPeerConnectionIceEvent`, `GodotRTCPeerConnectionIceErrorEvent` | `RTC…` | The events |
| `installWebRTC()` | | Puts the classes on `globalThis`, also `MediaStream` and its tracks. Returns whether the add-on is there. `@vue-godot/webrtc/register` calls it |
| `isWebRTCSupported()` | | Whether the add-on is in the project and works on this platform |

The connection works in a thread of its own. JavaScript gets its events once for each frame, so an answer takes at least a frame.
As in a browser, each event is a task of its own: code after an `await` runs before the next event, so a handler that it sets does
not miss the first message.

An app that takes no events, because it is in the background or busy, does not lose messages. When 8 MiB wait for it, the other
side has to wait too.

### ICE servers

`stun:`, `turn:` and `turns:` URLs, with `?transport=udp` or `tcp`. `iceTransportPolicy: 'relay'` uses only TURN servers, and the
other side never sees an address of the device. A TLS server needs a certificate that the system trusts, or one in the project
setting `network/tls/certificate_bundle_override`. A server that refuses or does not answer gives `icecandidateerror`.

The other side can send candidates with a host name. Only the names that browsers use to hide an address (`….local`) are looked
up, at most 16 for a connection, and none at all with `iceTransportPolicy: 'relay'`. A connection keeps the first 100 candidates of
the other side.

### Data channels

`send()` puts a message into a queue without a limit. To send a file, wait for `bufferedamountlow` when `bufferedAmount` gets large.
A message can have 256 KiB, or less if the other side says so in its first description: `send()` throws a `TypeError` for a larger
one. The label and the protocol of a channel can have 1,488 bytes together, less than the 65,535 for each in a browser:
`createDataChannel()` throws a `TypeError` for longer ones.

A negotiated channel can have an `id` from 0 to 64,511, where a browser takes numbers up to 65,534: the last ones are for the package
itself, and `createDataChannel()` throws a `TypeError` for them. Any other channel gets its `id` when it opens, and it takes none
that the app has given to a negotiated channel before the connection is there. In a connection, a new channel has its number at
once, as in a browser: `createDataChannel()` throws an `OperationError` for a negotiated channel with this number, although the
`id` of the first one is still `null`.

Messages that were on their way when the app calls `close()` still arrive, as in Chrome. The standard drops them.

### Statistics

`getStats()` has the entries `peer-connection`, `transport`, `candidate-pair`, `local-candidate`, `remote-candidate`, `inbound-rtp`,
`outbound-rtp` and `data-channel`, with the usual fields for the way, the round trip, bytes, packets and jitter. The numbers are at
most 250 ms old, and `timestamp` says when they were taken. A value that is not known is not there.

### `RtcConnection`

The Godot class of the add-on, a `RefCounted`. The package is its only caller.

| Method | Description |
|---|---|
| `command(json)` | One command. `native/core/src/protocol.rs` has the list. Returns false for one that it does not know |
| `send(key, binary, data)` | A message for a data channel |
| `take_events()` | What happened since the last call: a `String` with JSON, or for a message the key of a channel, whether it is binary, and a `String` or a `PackedByteArray`. A text with a NUL character, or with U+FEFF at its start, comes as bytes in UTF-8, because a `String` cannot have them |
| `close()` | Tells the other side and ends the thread. Freeing the object does the same |

## Limits

- Received video and sound are not decoded, and nothing is sent for a track. `addTrack()` with a video track throws a
  `NotSupportedError`: sending video is not planned for the first version.
- The descriptions have H.264 and Opus. There is no VP8, VP9 or AV1.
- A description can have 1,000 media lines. `setRemoteDescription()` refuses a longer one.
- `setLocalDescription()` takes only what `createOffer()` or `createAnswer()` returned, without changes.
- There are no provisional answers (`pranswer`), no DTMF, no `RTCDtlsTransport` and `RTCIceTransport` objects, and no ICE over TCP
  without a TURN server.
- TURN servers relay over IPv4.
- A user name for a TURN server can have 509 bytes, as in Chrome.
- An error inside the native part ends one connection, not the app: its `connectionState` becomes `failed`, its channels close, and
  its open requests fail with an `OperationError`.
- A look-up of a host name cannot be stopped. When the app ends during one, its thread can live a little longer than the add-on. On
  macOS the app ends normally. Android and Windows are not tested yet.
- A stopped transceiver keeps its media line, as `inactive`.
- When an answer refuses the line for data channels, all channels close, as in Chrome, but without its `error` event. Chrome then
  sends `negotiationneeded` after each answer, without an end when the other side always refuses. Here it comes only for a new
  channel.
- The app hears of a new connection with the next frame. A negotiated channel that it makes in between can have the number of an
  ordinary channel that waited for the connection. Such a channel closes, with a warning, where Chrome throws an `OperationError`.
- When `close()` comes right after the handshake, before the data channels are ready, the other side may not hear of it. It sees
  the end when its ICE gets no more answers.

## Tests

| Command | Description |
|---|---|
| `npm test` | The JavaScript part, with a stand-in for the native one |
| `npm run test:core` | The native core without Godot, in a simulated network with address translation, loss, damage, STUN and TURN, and with real sockets. `tests/hostile.rs` has what a wrong or hostile other side can send |
| `npm run smoke` | The add-on in Godot with Chrome: both directions, hidden addresses, packets that come in batches, TURN over UDP, TCP and TLS, new media, ICE restarts and offers of both sides at once. Needs `GODOT_BIN`, `CHROME_BIN` (a Chrome for tests) and the native build. It makes no sound and uses no camera or microphone |

## Third-party software

The add-on contains Rust crates, the Rust standard library and godot-cpp. Their licenses are in `THIRD_PARTY_NOTICES.md` and
`licenses/` of the add-on. After a change of `Cargo.lock` run `node scripts/notices.mjs`.

`str0m` 0.26.0 drops empty messages of data channels, so the build changes it with `native/patches/str0m-empty-messages.patch`. The
npm scripts take its archive from crates.io, check the SHA-256 and put the changed copy into `native/third_party`. Before you call
`cargo` by hand, run `node scripts/patched-crates.mjs`. The folder has a digest of the archive and the patch in its name. After a
change of one of them the script stops and prints the new line for `native/core/Cargo.toml`. The patch can go when a release of
`str0m` sends these messages.

## Requirements

- Node.js 20 or later
- Godot 4.8 or later, and the Godot JavaScript Runtime 0.4.0 or later. An older one runs promises once for each frame, so only one
  event for each frame would arrive
- `@vue-godot/browser`
- For the native build: Rust and the tools of godot-cpp

## License

MIT
