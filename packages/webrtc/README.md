# @vue-godot/webrtc

`RTCPeerConnection` for Vue Godot. A native Godot add-on does the network, the encryption and the descriptions; the rules of the
W3C recommendation are in JavaScript.

> **First version, for macOS, Windows, Linux, Android, iOS and the web.** Data channels, received H.264 video and Opus sound, and a microphone
> that is sent. **Android was checked on an emulator and on one phone so far**, and iOS only in part: see [Android](#android) and
> [iOS](#ios).
> [Limits](#limits) has the list.

## Installation

In a project of `vue-godot integrate`:

1. Add the packages, and make the classes global as in the [quick start](#quick-start). For a new project
   `vue-godot integrate --webrtc` does both.

   ```bash
   npm install @vue-godot/webrtc @vue-godot/browser
   ```

2. Add the native add-on `vuegodot_webrtc`: unpack `vuegodot-webrtc-v0.0.1.zip` of the GitHub release
   [`vuegodot_webrtc-v0.0.1`](https://github.com/portwatcher/vue-godot/releases/tag/vuegodot_webrtc-v0.0.1) into `addons/`, and
   check it against `SHA256SUMS`, or [build it](#building-the-add-on). It has libraries for macOS (universal) and Android (arm64
   and x86_64). The ones for Windows, Linux, iOS and the web are newer: until the next release, build them.
3. Open the project once in the editor of Godot, or run `godot --headless --path . --import`. Godot then knows the add-on.
4. For Android, turn on `permissions/internet` in the export preset.
5. Run `npx vue-godot doctor`. It says when the add-on or one of its libraries is missing, and names export presets for platforms
   where it has none.

On another platform, and without the add-on, there is no `RTCPeerConnection`, and the rest of the app works. Godot prints there that
it found no library.

### Building the add-on

```bash
npm install
npm run build:native --workspace=packages/webrtc -- --target all
```

This needs a Mac with the Xcode command line tools, Rust and Python 3, or Windows x64 with Visual Studio 2022 (the x64 C++ tools and the Windows SDK), or Linux
x86_64 with GCC: it builds for the computer that it runs on. The result is in `packages/webrtc/addon`: the debug library is for the
editor and apps that you export in debug mode, and the release library for the others. On a Mac, `--arch universal` builds for both
kinds of Macs and needs the Rust targets `aarch64-apple-darwin` and `x86_64-apple-darwin`. For Android, on a Mac or on Linux:

```bash
rustup target add --toolchain 1.94.0 aarch64-linux-android x86_64-linux-android
npm run build:native --workspace=packages/webrtc -- --platform android --arch arm64 --target all
npm run build:native --workspace=packages/webrtc -- --platform android --arch x86_64 --target all
```

For iOS, on a Mac with Xcode:

```bash
rustup target add --toolchain 1.94.0 aarch64-apple-ios aarch64-apple-ios-sim
npm run build:native --workspace=packages/webrtc -- --platform ios --target all
```

For the web, on Linux x86_64 with Docker, which has the Emscripten that fits Godot:

```bash
node scripts/with-emscripten.mjs npm run build:native --workspace=packages/webrtc -- --platform web --target all
```

The result for iOS is an XCFramework for the device and the simulator of this Mac. `--simulator arm64,x86_64` has both simulators, and needs
the target `x86_64-apple-ios` too.

A Linux library needs at least the glibc of the computer that built it. The releases are built on Ubuntu 22.04.

The Android build takes the NDK of `packages/godot-js-runtime/native/deps.lock.json` from the Android SDK, or the one in `ANDROID_NDK_ROOT`.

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

### Picture and sound

`GodotMediaStreamPlayer` of `@vue-godot/browser` shows a stream as a texture and plays its sound:

```ts
import { GodotMediaStreamPlayer } from '@vue-godot/browser/media-player'

pc.ontrack = ({ streams: [stream] }) => {
  const player = new GodotMediaStreamPlayer(stream, {
    onFrame: () => (textureRect.texture = player.texture),
  })
  // At the end, or the decoder goes on:
  onCallEnd(() => player.close())
}
```

In a page of `@vue-godot/dom`, `<video :srcObject="stream">` does all of this: see
[its README](../dom/README.md#video-of-a-call).

A track does nothing until something plays it, so a stream that nobody looks at costs no decoder. Picture and sound are together:
the picture waits for the sound. `receiver.jitterBufferTarget` holds both longer, which helps on a bad network. The longer one of
the two receivers counts, and of a target only the first 2,000 ms.

`track.stop()` of a received track ends its decoder or its sound, and its picture goes away. `transceiver.stop()` also turns the
microphone of the line off, at once and not when the other side has answered. After `pc.close()` the last picture stays, as in a
browser.

While nobody takes the sound, for example because the scene tree is paused, nothing piles up: after 200 ms the old sound is
dropped, and later it goes on with the newest.

When the frames of Godot stop for more than a second, as in an app that hangs, nothing decodes the video, and the sound goes on. The
next frame asks the sender for a key frame. In the tests on a Mac a picture was there after 50 to 90 ms, and over a network it takes
a round trip longer. What is not on the screen does not stop the frames, and its picture is there at once when it comes back:

- A `<video>` that is hidden goes on decoding. To stop that, take its stream away, or close the `GodotMediaStreamPlayer`.
- A `<video>` that is out of view, as in a list that was scrolled, goes on too.
- A window that is minimised goes on too: on a Mac Godot still ran 60 frames a second.

The sender changes the size of the pictures with the bandwidth. The texture stays the same object, and `player.width` and
`player.height` are new in the `onFrame` of the first picture with another size. With `application/run/low_processor_mode` Godot
draws a frame for each new picture, and none without one.

To send a microphone, use a track that has `connectAudio()`, for example the one of `getUserMedia({ audio: true })` with
`@vue-godot/android` or `@vue-godot/desktop`: `pc.addTrack(track, stream)`. The encoder gets the sound only while the other side
wants it, on Android without JavaScript. `track.enabled = false` sends silence, `sender.replaceTrack()` needs no new offer, and
`track.stop()` gives the microphone back.

### Android

- Checked on an emulator with Android 16 and on one phone with Android 11 and 90 Hz, both arm64. The library for x86_64 is only built.
- On the phone, in two calls with Chrome through TURN over TCP, with OpenGL, 1280 x 720 and 30 pictures a second: Godot drew 89 frames
  a second and dropped none of 724 pictures. The picture that the add-on chose was 3 and 5 ms before Godot's sound (medians), and
  90 % were within 16 ms. Of the sound of its own loudspeaker the phone sent -26 dB without echo cancellation, and -85 dB with it.
- In a third call on the same phone, with echo cancellation, a user read ten numbers aloud. Chrome heard all ten, with -16 to -27 dB,
  and the quiet moments had -85 dB. The phone itself spoke during the last five, and the voice of the user still came through.
- What is not known yet: how warm a phone gets, and how long its loudspeaker or headphones need, because this phone does not tell.
- MediaCodec decodes, with hardware if there is some. A thread of the add-on makes RGBA of each picture, and Godot copies it to the
  graphics processor, with OpenGL and with Vulkan. For 1280 x 720 up to 10 pictures of 3.7 MB each wait for their sound.
- A decoder can open and then give no picture. When one has ended like that twice, the next one gets its turn: first the same
  without low latency, then the one of Android, which needs no hardware. When a later one gives a picture, the app skips the ones
  before it until it ends. A sender that sends damaged pictures twice and then good ones can cause that too. The pictures still
  come then, but they need more of the processor.
- Godot 4.8 does not say how long its sound needs on Android. The picture waits 46 ms for the two buffers of Godot. What the system
  needs after them is not in that, and `receiver.jitterBufferTarget` does not change that. On the emulator, while the computer had
  little else to do, the system needed 175 to 180 ms more for the sound. So the picture was on the screen before its sound:

  | Renderer | Frames of Godot a second | Runs | Picture before the sound (median of each run) |
  | --- | --- | --- | --- |
  | OpenGL | 42 to 45 | 3 | 101 to 105 ms |
  | Vulkan | 30 to 34 | 4 | 65 to 93 ms |
  | Vulkan, busy computer | 10 to 22 | 10 | from 70 ms before to 27 ms after it |

  These are the times that Android gives, not a recording. A phone has other numbers, and Bluetooth needs more time for the sound.
- Measured on the emulator, 1280 x 720 and 30 pictures a second, between Godot's sound and the picture that the add-on chose for it:
  medians of -8 to 1 ms in five runs with OpenGL, and of -4 to 12 ms in five runs with Vulkan. In each run 90 % of the pictures were
  within 22 ms. After five seconds without a viewer a picture is there after 120 to 270 ms. The emulator draws without a graphics
  processor.
- The app needs `permissions/internet` in the export settings of Godot, and for `getUserMedia()` the add-on of `@vue-godot/android`
  with its service `microphone`.
- **A call stops in the background.** Godot stops, and JavaScript with it: nothing plays the sound, nothing decodes after a second,
  and the microphone ends, so the other side hears silence. Picture and sound come again by themselves after the return. The
  track of the microphone has `ended` then. Call `getUserMedia()` again when the app is back, and give the new track to
  `sender.replaceTrack()`: this needs no new offer.
- **When the user takes a phone call** in a notification, the app stays in front, so picture and sound go on. Android gives the
  microphone to the phone: its track gets `ended` within a second. The app hears of the call while it rings, when it holds
  `requestAudioFocus({ usage: 'voice-chat' })` of `@vue-godot/device/audio-session`: the state becomes `paused`, and `gained` after
  the call. Take a new microphone then. A phone that covers the app puts it in the background, as above: this is not tested.
- The connection itself goes on in the background in its own thread. When 8 MiB wait for the app, the
  other side has to wait too: while Chrome sent 105 MB, the memory of the app grew by 7 MB. All messages come after the return.
- After some time Android also stops the threads of the app. The connection can outlive that: after 45 seconds the one with Chrome
  went on, and all messages came, the last ones half a minute after the return.
- When the other side or the network is gone meanwhile, the app hears it only after the return: `connectionState` becomes
  `disconnected` after about 20 seconds, and `failed` after 20 more. Until then it is `connected`. An app that cannot wait
  asks the other side for an answer over a channel when it comes back.

### Windows and Linux

- Windows decodes with the H.264 decoder of Media Foundation, which every Windows has but the editions "N" without their Media
  Feature Pack.
- Linux has no decoder of its own, so the add-on opens the one of FFmpeg (`libavcodec`, from FFmpeg 4 to 8) when it is installed.
  Most desktops have it. The tests ran with FFmpeg 6. Some distributions leave H.264 out of it: on Fedora it comes with `libavcodec-freeworld` of RPM Fusion.
  A Flatpak needs it in its runtime.
- Without a decoder everything else works: data channels, sound and the microphone. A received video then has no picture.
- Both decode with the processor, and Godot gets a copy of each picture as on Android. Measured on Linux with 1280 x 720 and 30
  pictures a second, drawn without a graphics processor: 28 to 30 pictures a second, and medians of 2 to 10 ms before the sound.

### iOS

- The decoder is the one of macOS. CI runs its tests in the simulator and builds the library, but **no app with it ran on an iPhone
  yet**.
- The rules for the background are the ones of the system: without a background mode iOS stops the app, and its connections with it.
- An app that connects to a device in the same network needs `NSLocalNetworkUsageDescription` in its export settings, and iOS asks the
  user.

### Web

A page has no sockets, so the browser has the connections, the encryption and the decoders. The add-on, with about 240 KB and without
the Rust core, gives its pictures and its sound to Godot. The app is the same as elsewhere, and `RTCPeerConnection` too. It needs the
export template with threads, as the runtime does. Checked in headless Chrome on Linux; Firefox and Safari are not tested.

- **Sound begins after the first touch or key**, because browsers want that. It goes through the buses of Godot.
- The picture was 20 ms before to 20 ms after its sound (medians of eight runs), and about 23 to 27 of 30 pictures a second were shown,
  with two browsers on one computer without a graphics processor. `getStats()` tells the numbers of the browser.
- The browser decides what differs from here: the codecs (VP8, VP9 and AV1 too), the certificates that a TLS server needs, how long the
  search for candidates takes, and how many characters the name of a media line can have. It decodes a video that is connected to a
  screen also while nobody takes its pictures.
- There is no `getUserMedia()` of a package for the web yet. A track of your own with `connectAudio()` works.
- Chrome 159 cannot start the data channels when it takes back an offer with video and a channel for one with only a channel. This
  happens in a plain page too. Let one side make the first offer.
- The first message of a data channel waits for one frame: Chrome 158 loses now and then what a page sends as soon as it has a channel.
- Chrome 159 now and then takes an open data channel for one that still connects, and no longer sends on it: 4 of about 16000 channels
  between two plain connections in one page, on a busy computer. The console has a warning then, and `bufferedAmount` keeps what waits. Open another channel.

## Provided APIs

| Export | Global | Description |
|---|---|---|
| `GodotRTCPeerConnection` | `RTCPeerConnection` | Offers, answers, rollback, trickle ICE, ICE restart, `addTrack`, `addTransceiver`, `getStats` |
| `GodotRTCDataChannel` | `RTCDataChannel` | Text, `ArrayBuffer`, views and `Blob`; ordered or not, with a limit of time or of repeats, negotiated by the app or in band |
| `GodotRTCRtpTransceiver`, `GodotRTCRtpSender`, `GodotRTCRtpReceiver` | `RTCRtp…` | The media lines; `replaceTrack`, `jitterBufferTarget` |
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
`outbound-rtp` and `data-channel`, with the usual fields for the way, the round trip, bytes, packets and jitter. While a track is
played, its `inbound-rtp` also has `framesDecoded`, `keyFramesDecoded`, `framesDropped`, `frameWidth` and `frameHeight`, or
`totalSamplesReceived`, `concealedSamples`, `concealmentEvents`, `jitterBufferDelay`, `jitterBufferEmittedCount` and `audioLevel`.
The numbers are at most 250 ms old, and `timestamp` says when they were taken. A value that is not known is not there.

### The classes of the add-on

The package is their only caller. `RtcConnection`, a `RefCounted`:

| Method | Description |
|---|---|
| `command(json)` | One command. `native/core/src/protocol.rs` has the list. Returns false for one that it does not know |
| `send(key, binary, data)` | A message for a data channel |
| `take_events()` | What happened since the last call: a `String` with JSON, or for a message the key of a channel, whether it is binary, and a `String` or a `PackedByteArray`. A text with a NUL character, or with U+FEFF at its start, comes as bytes in UTF-8, because a `String` cannot have them |
| `show(mid, screen)`, `play(mid, speaker)` | Gives the received media of a line to an `RtcScreen` or an `RtcSpeaker` |
| `get_microphone(mid)` | A `Callable` that takes the sound to send: `(pcm16, sample_rate)`, one channel. Any thread may call it at any time. After the end of the connection it does nothing, and `is_valid()` is false |
| `close()` | Tells the other side and ends the thread. Freeing the object does the same |

`RtcScreen`, a `RefCounted` with a texture. The system decodes the video (VideoToolbox, MediaCodec, Media Foundation or FFmpeg), each screen in a thread of its
own. With Metal the texture is the picture of the decoder; else Godot gets a copy.

| Method | Description |
|---|---|
| `get_texture()`, `get_size()` | Always the same `Texture2D`, and the size of its picture |
| `update(show)` | Once for each frame: takes the picture whose time has come. True for a new one. With `show = false` it is dropped |
| `follow(speaker)` | The picture waits for this sound, and once a second `update()` looks how long Godot needs from there to the ear. `null` shows it as it comes |
| `set_delay(milliseconds)` | The shortest wait for late packets |
| `close()` | Ends the decoder and its thread and frees the pictures |
| `count_pictures()` | Static, for tests: the decoded pictures that are still in memory |

`RtcSpeaker` is an `AudioStream` with `set_delay()` and `close()`. It fills lost packets, and plays a little faster or slower to keep
the wait short.

## Limits

- `addTrack()` with a video track throws a `NotSupportedError`: this version does not send video.
- The descriptions have H.264 and Opus. There is no VP8, VP9 or AV1.
- A description can have 1,000 media lines. `setRemoteDescription()` refuses a longer one.
- There is no echo cancellation in the package. A microphone next to a loudspeaker needs a source that has it. The one of
  `@vue-godot/desktop` has none, so use headphones there.
- `<Video>` of `@vue-godot/html` does not take a `MediaStream` yet. Use `GodotMediaStreamPlayer`, or `<video>` of `@vue-godot/dom`.
- A picture can have as many pixels as 4096 x 2304. A larger one is not decoded.
- `setLocalDescription()` takes only what `createOffer()` or `createAnswer()` returned, without changes.
- There are no provisional answers (`pranswer`), no DTMF, no `RTCDtlsTransport` and `RTCIceTransport` objects, and no ICE over TCP
  without a TURN server.
- TURN servers relay over IPv4. The tests use one on the same computer, from the crate `turn-server-proto`.
- Not tested yet: the real microphone of a Mac, the Android library for x86_64, and a TURN server on the internet.
- A user name for a TURN server can have 509 bytes, as in Chrome.
- An error inside the native part ends one connection, not the app: its `connectionState` becomes `failed`, its channels close, and
  its open requests fail with an `OperationError`.
- A look-up of a host name cannot be stopped. When the app ends during one, its thread can live a little longer than the add-on. On
  macOS the app ends normally. This is not tested on Android.
- A stopped transceiver keeps its media line, as `inactive`. The received track of `transceiver.stop()` gets no `ended` event, as
  after its own `stop()`. Chrome sends one.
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
| `npm run test:decoder` | The decoder of macOS without Godot, with streams of the encoder of macOS: several parameter sets, other sizes, damaged units. Then the one of Android with a stand-in for the system, for what an emulator never does: it has no decoder, refuses one, or has one that gives no picture, also for two streams at the same time. On Linux only the second one runs. With `-- --ios` the first one runs in the simulator of iOS. With `-- --android` the same for the decoder of Android on the device of `ANDROID_SERIAL`, from Android 14 on arm64 also with the checks of HWASan |
| `node scripts/phone.mjs` | For a person with an Android phone at a cable, in about three minutes: a flash with each beep, to see whether they come together; how much of the other side comes back through the microphone, without and with echo cancellation; and what the other side heard. `build <folder>` makes the app, `run <folder> --serial <serial>` installs it, is the other side, writes `result.txt`, and removes the app, also after Ctrl+C. With `--ask` the person allows the microphone in the window of Android. It changes nothing on a phone that has the app already. `npm run smoke` runs the same app with a microphone made of numbers. It ran three times on a phone with Android 11, the last time only the call: see [Android](#android) |
| `npm run smoke -- --android` | The suites for connections, data channels, picture and sound as an app on an emulator, with Chrome and the TURN server on the computer, and what happens while the app is not on the screen or the user takes a phone call. Without the case where Chrome hides its addresses, as nobody can reach an app in an emulator first. Needs also `ANDROID_SERIAL`, the export templates of Godot, and `build:native -- --platform android` with the release library. The suite `call` needs the add-on of `@vue-godot/android`, or another one in `VUEGODOT_ANDROID_ADDON`, and an emulator with `-grpc 8554`, which hears a tone in place of a microphone. At times that microphone gives only silence for the rest of a recording, and the case fails: run it again. When other programs keep the computer busy, Godot draws only 8 to 28 frames a second there, and then a case that counts pictures can fail. Godot stops the adb server of the computer after each export for Android, so use another one with `ANDROID_ADB_SERVER_PORT` while other programs export |
| `npm run smoke -- --web` | The suites for connections, data channels, picture and sound, and `<video>` in a page, as web exports in another headless Chrome. Without the cases that a browser decides itself or that count pictures. Needs the export templates of Godot and `build:native -- --platform web` |
| `npm run smoke` | The add-on in Godot with Chrome: both directions, hidden addresses, packets that come in batches, TURN over UDP, TCP and TLS, new media, ICE restarts and offers of both sides at once; 720p video with sound, also with 5 % loss, how far they are apart, the first picture, other sizes in the middle, a microphone, that Godot draws only for a new picture with `low_processor_mode`, that nothing decodes while nobody takes the pictures, and that no picture and no thread is left. With the native build of `@vue-godot/css`, or another one in `VUEGODOT_CSS_ADDON`, also `<video>` in a page, with other sizes, in two windows, and hidden or out of view for a time. With the one of `@vue-godot/desktop`, or another one in `VUEGODOT_DESKTOP_ADDON`, also its `getUserMedia()`, with a tone in place of the microphone. `SUITES` and `CASES` choose some of it. Needs `GODOT_BIN`, `CHROME_BIN` (a Chrome for tests) and the native build, or the unpacked add-on of a release in `VUEGODOT_WEBRTC_ADDON`. It makes no sound and uses no camera or microphone |
| `node scripts/phone.mjs run <folder> --wait --ask --only echo` | Only the call, in about one and a half minutes. `--wait` in place of `--serial` waits until somebody connects a phone and unlocks it. After a countdown, large numbers from 1 to 10 come one after the other, and the user reads them aloud: the phone is quiet during the first five, and speaks during the others. Then it plays what Chrome has heard. The result begins with `voice` or `no voice`, and `no voice` is a failure: `test/smoke/voice.mjs` has the limit, and where it comes from |

## Third-party software

The release archive comes from `.github/workflows/webrtc-native-release.yml`, which also connects it with Chrome on both kinds of Macs.
`.github/workflows/webrtc-native.yml` does that on Windows, on Linux and in a web export for each change.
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
