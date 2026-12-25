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

### ICE servers

`stun:`, `turn:` and `turns:` URLs, with `?transport=udp` or `tcp`. `iceTransportPolicy: 'relay'` uses only TURN servers, and the
other side never sees an address of the device. A TLS server needs a certificate that the system trusts, or one in the project
setting `network/tls/certificate_bundle_override`. A server that refuses or does not answer gives `icecandidateerror`.

### Data channels

`send()` puts a message into a queue without a limit. To send a file, wait for `bufferedamountlow` when `bufferedAmount` gets large.
A message can have 256 KiB, or less if the other side says so: `send()` throws a `TypeError` for a larger one.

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
| `take_events()` | What happened since the last call: a `String` with JSON, or the key of a channel followed by a `String` or a `PackedByteArray` |
| `close()` | Tells the other side and ends the thread. Freeing the object does the same |

## Limits

- Received video and sound are not decoded, and nothing is sent for a track. `addTrack()` with a video track throws a
  `NotSupportedError`: sending video is not planned for the first version.
- The descriptions have H.264 and Opus. There is no VP8, VP9 or AV1.
- A data channel cannot send an empty message: the library below drops it. The connection writes a warning.
- `setLocalDescription()` takes only what `createOffer()` or `createAnswer()` returned, without changes.
- There are no provisional answers (`pranswer`), no DTMF, no `RTCDtlsTransport` and `RTCIceTransport` objects, and no ICE over TCP
  without a TURN server.
- TURN servers relay over IPv4.
- A stopped transceiver keeps its media line, as `inactive`.

## Tests

| Command | Description |
|---|---|
| `npm test` | The JavaScript part, with a stand-in for the native one |
| `npm run test:core` | The native core without Godot, in a simulated network with address translation, loss, STUN and TURN, and with real sockets |
| `npm run smoke` | The add-on in Godot with Chrome: both directions, hidden addresses, TURN over UDP, TCP and TLS, new media and ICE restarts. Needs `GODOT_BIN`, `CHROME_BIN` (a Chrome for tests) and the native build. It makes no sound and uses no camera or microphone |

## Third-party software

The add-on contains Rust crates, the Rust standard library and godot-cpp. Their licenses are in `THIRD_PARTY_NOTICES.md` and
`licenses/` of the add-on. After a change of `Cargo.lock` run `node scripts/notices.mjs`.

## Requirements

- Node.js 20 or later
- Godot 4.8 or later, and the Godot JavaScript Runtime
- `@vue-godot/browser`
- For the native build: Rust and the tools of godot-cpp

## License

MIT
