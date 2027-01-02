# @vue-godot/browser

Browser API polyfills for the standalone **Godot JavaScript Runtime**.

The runtime provides QuickJS-ng and engine bindings through the `godot` module,
not a browser or Node.js environment. Standard browser/DOM APIs like `fetch`,
`URL`, `Blob`, `File`, `FormData`, `atob`, `TextEncoder`, `history`, timers, and
`requestAnimationFrame` are not built in. This package implements them on top of
Godot's native classes so higher-level libraries can use the documented Web-like
surface.

See the repository [compatibility checklist](../../docs/compatibility.md) for support status, platform caveats, and skipped browser APIs. See [permissions and export setup](../../docs/permissions.md) for native capability requirements.

## Installation

```bash
npm install @vue-godot/browser
```

## Quick start

Call `installBrowserAPIs()` once at startup to patch `globalThis` with every polyfill:

```ts
import { installBrowserAPIs } from '@vue-godot/browser'

installBrowserAPIs()

// Now you can use fetch(), Request, URL, Blob, FormData, storage, timers, history, etc. globally
const res = await fetch('https://example.com/data.json')
const data = await res.json()
```

Or install only the APIs you need:

```ts
import { installPolyfill } from '@vue-godot/browser'

installPolyfill('fetch', 'URL', 'atob', 'btoa')
```

ES module imports run before the code of the file that imports them. When a
library reads a global such as `fetch` or `Headers` while it loads, import the
side-effect entry first:

```ts
import '@vue-godot/browser/register' // calls installBrowserAPIs()
import { ofetch } from 'ofetch'
```

You can also import individual implementations directly without patching globals:

```ts
import { fetch, GodotRequest, GodotURL, GodotHeaders } from '@vue-godot/browser'
```

## Global TypeScript Declarations

Projects that exclude DOM typings can opt into Godot-backed browser globals:

```ts
import '@vue-godot/browser/globals'
```

This declares globals such as `fetch`, `Blob`, `Request`, `Response`,
`navigator`, `Notification`, timers, `history`, and `location` using the
`@vue-godot/browser` implementations. The declarations are not loaded by the
default package entrypoint because they intentionally replace browser DOM
globals and can conflict with TypeScript's `lib.dom.d.ts`.

## Provided APIs

| API                                                     | Implementation                                      | Notes                                                                                                                                                                                                                                                     |
| ------------------------------------------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fetch()`                                               | A thread of the runtime, or Godot `HTTPClient`      | Streams the response body, `Request` input, redirects (up to 20), TLS, `AbortSignal` in every phase, string/bytes/Blob/File/FormData/URLSearchParams/`ReadableStream` bodies, `blob:` and `data:` URLs; failures reject with `TypeError: Failed to fetch` |
| `Request`                                               | `GodotRequest`                                      | Fetch-compatible request; `.body`, `.text()`, `.json()`, `.arrayBuffer()`, `.bytes()`, `.blob()`, `.clone()`; a relative URL resolves against `location`                                                                                                  |
| `Headers`                                               | `GodotHeaders`                                      | Validated, sorted iteration, `getSetCookie()`; `toGodotArray()` / `fromGodotArray()` interop                                                                                                                                                              |
| `Response`                                              | `GodotResponse`                                     | `.body` as a `ReadableStream`, `.json()`, `.text()`, `.arrayBuffer()`, `.bytes()`, `.blob()`, `.clone()`; static `json()`, `redirect()`, `error()`                                                                                                        |
| `ReadableStream` / `WritableStream` / `TransformStream` | `web-streams-polyfill`                              | The maintained WHATWG reference implementation, with the queuing strategies                                                                                                                                                                               |
| `TextDecoderStream` / `TextEncoderStream`               | `GodotTextDecoderStream` / `GodotTextEncoderStream` | UTF-8 text streams for `pipeThrough()`                                                                                                                                                                                                                    |
| `structuredClone()`                                     | Pure JS                                             | Cycles, `Map`, `Set`, `Date`, `RegExp`, typed arrays, errors, `transfer` of `ArrayBuffer`                                                                                                                                                                 |
| `MessageChannel` / `MessagePort`                        | `GodotMessageChannel` / `GodotMessagePort`          | Structured clones, `transfer` of `ArrayBuffer`; inside the app only                                                                                                                                                                                       |
| `BroadcastChannel`                                      | `GodotBroadcastChannel`                             | Reaches the other channels of the same app that have the same name                                                                                                                                                                                        |
| `window` / `self`                                       | `globalThis`                                        | Aliases only; there is no `document` in this package                                                                                                                                                                                                      |
| `DOMException`                                          | `GodotDOMException`                                 | Used only when the host has no `DOMException`                                                                                                                                                                                                             |
| `fireEvent(target, event)`                              | Not in browsers                                     | For packages with event targets of their own: calls `on<type>` and then the listeners, and reports what they throw                                                                                                                                       |
| `Blob`                                                  | `GodotBlob`                                         | ArrayBuffer-backed; `.slice()`, `.text()`, `.arrayBuffer()`, `.bytes()`, `.stream()`, `.size`, `.type`                                                                                                                                                    |
| `File`                                                  | `GodotFile`                                         | Blob-backed file metadata; `.name`, `.lastModified`, `.webkitRelativePath`                                                                                                                                                                                |
| `FormData`                                              | `GodotFormData`                                     | Ordered duplicate keys, string/file values, `new FormData(form, submitter)`, multipart serialization for `fetch()` bodies                                                                                                                                 |
| `FileReader`                                            | `GodotFileReader`                                   | Async `readAsText()`, `readAsArrayBuffer()`, `readAsDataURL()`, `readAsBinaryString()` for Blob/File values                                                                                                                                               |
| `WebSocket`                                             | `GodotWebSocket`                                    | Browser WebSocket subset backed by `WebSocketPeer`; supports open/message/error/close, text/binary send, `binaryType`, protocols, and close codes; checked with `socket.io-client` 4 over TLS                                                             |
| `Storage`                                               | `GodotStorage`                                      | Web Storage API shape; `.length`, `.key()`, `.getItem()`, `.setItem()`, `.removeItem()`, `.clear()`                                                                                                                                                       |
| `localStorage`                                          | `GodotStorage`                                      | Persistent JSON-backed storage at `user://vue-godot-browser-local-storage.json`; keeps values in the current instance if file access fails                                                                                                                |
| `sessionStorage`                                        | `GodotStorage`                                      | Process-memory storage; cleared when the JavaScript runtime exits or reloads                                                                                                                                                                              |
| `navigator`                                             | `GodotNavigator`                                    | `onLine`, `language`, `languages`, `userAgent`, `platform`, `maxTouchPoints`, `permissions`, adapter-backed `geolocation` and `mediaDevices`, `clipboard`, and `vibrate()`; reachability changes dispatch events                                                                        |
| `navigator.permissions.query()`                         | `GodotPermissions`                                  | Query-only Permissions API subset that asks a registered `PermissionAdapter` first, then falls back to mapped Godot/Android permissions and local capabilities                                                                                            |
| `navigator.geolocation`                                 | `GodotGeolocation`                                  | Browser Geolocation API callback subset exposed only when a `@vue-godot/device` `GeolocationAdapter` is registered                                                                                                                                        |
| `navigator.mediaDevices.getUserMedia()`                 | `GodotMediaDevices`                                 | Browser media capture subset exposed only when a `@vue-godot/device` `MediaDevicesAdapter` is registered                                                                                                                                                  |
| `navigator.mediaDevices.enumerateDevices()`, `MediaDeviceInfo` | `GodotMediaDevices`, `GodotMediaDeviceInfo` | The microphones and cameras that the adapter knows. No question to the user and no open device; names and ids are empty until the user has allowed the device |
| `OverconstrainedError` | `GodotOverconstrainedError` | A `DOMException` with a `constraint`, from `getUserMedia()` with an exact `deviceId` that cannot be opened |
| `MediaStream` / `MediaStreamTrack` / `MediaStreamTrackEvent` | `GodotMediaStream`                                  | A set of tracks: `new MediaStream(tracks)`, `addTrack()`, `removeTrack()`, `getTracks()` and the lists by kind, `addtrack` / `removetrack` when the platform changes it. Tracks have `muted` with `mute` / `unmute`, `enabled`, `ended` and `stop()`      |
| `Notification`                                          | `GodotNotification`                                 | Native notification subset exposed by `installBrowserAPIs()` only when a `@vue-godot/device` `NotificationAdapter` is registered                                                                                                                          |
| `navigator.clipboard.readText()` / `writeText()`        | `GodotClipboard`                                    | Async text clipboard subset backed by `DisplayServer.clipboard_get()` / `clipboard_set()` when the display server supports clipboard access                                                                                                               |
| `isClipboardSupported()`                                | DisplayServer helper                                | Returns whether the current display server reports text clipboard support                                                                                                                                                                                 |
| `navigator.vibrate()`                                   | Godot handheld haptics                              | Browser Vibration API subset backed by `Input.vibrate_handheld()`                                                                                                                                                                                         |
| `isVibrationSupported()`                                | Input helper                                        | Returns whether Godot's handheld vibration method is exposed                                                                                                                                                                                              |
| `DeviceMotionEvent` / `DeviceOrientationEvent`          | Godot sensor events                                 | Event classes plus opt-in polling helpers backed by `Input` accelerometer, gyroscope, magnetometer, and gravity sensors                                                                                                                                   |
| `readDeviceMotion()` / `readDeviceOrientation()`        | Godot sensor reads                                  | Snapshot helpers for motion/orientation data without starting an event loop                                                                                                                                                                               |
| `checkNetworkReachability()`                            | Fetch probe                                         | Configurable HTTP probe using `fetch()` and `AbortController`                                                                                                                                                                                             |
| `URL`                                                   | `GodotURL`                                          | WHATWG parser and setters, relative references, `URL` objects as input, live `searchParams`, `canParse()`, `parse()`, `createObjectURL()`, `revokeObjectURL()`; invalid input throws `TypeError`                                                                                                    |
| `URLSearchParams`                                       | `GodotURLSearchParams`                              | Query string helper with duplicate-key support, iteration, `.append()`, `.set()`, `.getAll()`, `.sort()`                                                                                                                                                  |
| `atob` / `btoa`                                         | Pure JS                                             | RFC 4648 base64 encode/decode                                                                                                                                                                                                                             |
| `base64UrlEncode()` / `base64UrlDecode()`               | Pure JS                                             | RFC 4648 §5 URL-safe base64; no padding by default (`{ padding: true }` adds it); decode accepts optional padding                                                                                                                                         |
| `crypto.getRandomValues()` / `randomUUID()`             | Godot `Crypto`                                      | CSPRNG bytes from `Crypto.generate_random_bytes()` (mbedTLS CTR-DRBG); integer typed arrays up to 65536 bytes; version 4 UUIDs                                                                                                                            |
| `crypto.subtle.digest()`                                | Godot `HashingContext`                              | `SHA-1` and `SHA-256`; other algorithms reject with `NotSupportedError`                                                                                                                                                  |
| `TextEncoder`                                           | `GodotTextEncoder`                                  | UTF-8 `.encode()` and `.encodeInto()`                                                                                                                                                                                                                     |
| `TextDecoder`                                           | `GodotTextDecoder`                                  | UTF-8 `.decode()` with `stream`, `fatal`, and `ignoreBOM`; another encoding throws `RangeError`                                                                                                                                                           |
| `AbortController`                                       | `GodotAbortController`                              | Signal-based; `.abort()`, `.signal`                                                                                                                                                                                                                       |
| `AbortSignal`                                           | `GodotAbortSignal`                                  | `.aborted`, `.reason`, `.onabort`, `throwIfAborted()`; static `abort()`, `timeout()`, `any()`                                                                                                                                                             |
| `setTimeout` / `clearTimeout`                           | Godot timing                                        | All timers share one `SceneTree.create_timer()` where available; never fires early and keeps the order of the ends; falls back to host timers in tests                                                                                                                                                 |
| `setInterval` / `clearInterval`                         | Godot timing                                        | Repeating timer built on the same scheduler as `setTimeout`                                                                                                                                                                                               |
| `queueMicrotask`                                        | Promise microtask                                   | Schedules callbacks through the JS microtask queue                                                                                                                                                                                                        |
| `requestAnimationFrame` / `cancelAnimationFrame`        | Godot frame timing                                  | All callbacks of a frame share one connection to `SceneTree.process_frame` where available; falls back to a 16 ms timer before the scene tree exists                                                                                                                                                  |
| `performance`                                           | `GodotPerformance`                                  | `Time.get_ticks_usec()`-backed `.now()` plus basic marks, measures, and entry lookup                                                                                                                                                                      |
| `history`                                               | `GodotHistory`                                      | In-memory session history; `pushState()`, `replaceState()`, `go()`, `back()`, `forward()`, `.state`                                                                                                                                                       |
| `location`                                              | `GodotLocation`                                     | Reflects the current URL; `.href`, `.pathname`, `.search`, `.hash`, `assign()`, `replace()`                                                                                                                                                               |
| `PopStateEvent`                                         | `PopStateEvent`                                     | Fired on traversal (`go` / `back` / `forward`); carries `.state`                                                                                                                                                                                          |
| `addEventListener` (global)                             | `GodotEventTarget`                                  | Enables `addEventListener('popstate', …)` on `globalThis`                                                                                                                                                                                                 |
| `EventTarget` / `Event`                                 | `GodotEventTarget`                                  | Standalone or subclassable; function and `handleEvent` listeners, `once` and `signal` options                                                                                                                                                             |

## Crypto

`installBrowserAPIs()` installs a Web Crypto subset as `crypto`, `Crypto` and
`SubtleCrypto` when the runtime has none. The functions are also exported for
direct use:

```ts
import { base64UrlEncode, crypto } from '@vue-godot/browser'

// PKCE S256 (RFC 7636): verifier = 32 random bytes, challenge = SHA-256.
const verifier = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)))
const challenge = base64UrlEncode(
  await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
)
const id = crypto.randomUUID()
```

| Call                             | Behaviour                                                                                                                                                                                                              |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getRandomValues(view)`          | Integer typed arrays only (`TypeMismatchError` otherwise); more than 65536 bytes throws `QuotaExceededError`. Bytes come from Godot `Crypto.generate_random_bytes()`.                                                  |
| `randomUUID()`                   | RFC 9562 version 4, lower case.                                                                                                                                                                                        |
| `subtle.digest(algorithm, data)` | `SHA-1` and `SHA-256` (name case-insensitive, string or `{ name }`), `ArrayBuffer` or any `ArrayBufferView`. Inputs are hashed in 1 MiB chunks. `SHA-384`/`SHA-512` reject with `NotSupportedError`. |
| `subtle.importKey()`, `subtle.verify()` | Public keys of ECDSA with P-256, as `jwk` or `raw`, and signatures with SHA-256: the `ES256` of JSON Web Tokens, so that `jose` can check an ID token. Other keys and other methods reject with `NotSupportedError`. |

Errors are `GodotCryptoError` instances whose `name` is the DOMException name
(`NotSupportedError`, `QuotaExceededError`, `TypeMismatchError`,
`OperationError`). Tests cover the NIST SHA-256 vectors, RFC 4648 §10 and the
RFC 7636 appendix B PKCE vector.

## History API

The History API polyfill implements the [WHATWG History spec](https://html.spec.whatwg.org/multipage/nav-history-apis.html#the-history-interface) as an in-memory entry stack. This enables SPA routers like **Vue Router** to work with `createWebHistory()` — no custom router wrapper needed.

### How it works

`installBrowserAPIs()` patches `globalThis` with:

- `history` — a `GodotHistory` instance (push/replace/go/back/forward + state)
- `location` — a `GodotLocation` instance (always reflects the current URL)
- `addEventListener` / `removeEventListener` / `dispatchEvent` — delegated to a shared `GodotEventTarget` singleton

These are the same globals that `createWebHistory()` from Vue Router (and similar libraries) use internally.

### Usage with Vue Router

For route architecture, stacks, deep links, back handling, persistence, and
error handling patterns, see the repository
[routing and navigation guide](../../docs/routing.md).

```ts
import { installBrowserAPIs } from '@vue-godot/browser'
installBrowserAPIs()

import { createApp } from '@vue-godot/runtime-tscn'
import { createRouter, createWebHistory } from 'vue-router'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', component: Home },
    { path: '/about', component: About },
  ],
})

const app = createApp(Root)
app.use(router)
// Without a `document` the router does not open the first page by itself.
void router.push(router.options.history.location)
```

### Spec compliance

- `pushState()` / `replaceState()` do **not** fire `popstate` (per spec)
- `go()` / `back()` / `forward()` fire `popstate` **asynchronously** via a microtask
- Relative URLs are resolved against the current entry
- Forward entries are truncated on `pushState()` (per spec)
- Out-of-range `go(delta)` calls are silently ignored (per spec)

### Standalone usage

You can also create a linked History + Location pair without installing globals:

```ts
import { createHistoryAndLocation } from '@vue-godot/browser'

const { history, location } = createHistoryAndLocation('http://localhost/app')

history.pushState({ page: 1 }, '', '/app/page1')
console.log(location.pathname) // "/app/page1"

history.back() // fires popstate asynchronously
```

## Timing And Performance

`installBrowserAPIs()` installs browser-compatible timers only when the target runtime does not already provide them. In Godot, all timers wait in one queue in the order of their ends, and a single `SceneTree.create_timer()` rings for the first of them, so a timer does not cost an object of Godot. `requestAnimationFrame()` passes a `performance.now()` timestamp to the callback; all callbacks of a frame share one connection to `SceneTree.process_frame` and get the same timestamp. Without a waiting callback nothing runs in each frame.

- Timers also run while the tree is paused, and `Engine.time_scale` does not change them.
- A timer never fires before its time, also after a slow frame. Timers that are due in the same frame run in the order of their ends, and the promises of one run before the next one.
- A timer or a frame callback that is started in a callback runs in the next frame at the earliest, so `setTimeout(callback, 0)` in a loop runs once in each frame.
- An error in a callback is reported as an unhandled rejection. The other callbacks and the next round of an interval still run.

```ts
setTimeout(() => {
  console.log('later')
}, 250)

const frame = requestAnimationFrame((time) => {
  performance.mark('frame')
  console.log(time)
})
cancelAnimationFrame(frame)
```

The `performance` polyfill supports `now()`, `mark()`, `measure()`, `getEntries()`, `getEntriesByName()`, `getEntriesByType()`, `clearMarks()`, and `clearMeasures()`. It is intentionally limited to local process timing; navigation/resource timing entries are not synthesized.

## URLSearchParams

`GodotURL` exposes a live `.searchParams` object. Mutating it updates `.search` and `.href` immediately.
A loop over the parameters sees what it deletes and appends itself, as in browsers.

```ts
const url = new URL('https://example.com/items?page=1')
url.searchParams.set('page', '2')
url.searchParams.append('tag', 'godot')

console.log(url.href) // "https://example.com/items?page=2&tag=godot"
```

## How `fetch()` works

A thread of godot-js-runtime does the work
([`GodotJavaScriptHttp`](../godot-js-runtime/README.md#http-on-a-thread)): it
looks up the name, connects, encrypts, and unpacks the body. The script only
gets the results, one answer after the other, for at most 5 ms in a frame. So
many requests at the same time do not stop a movement on the screen.

An app that asks its server for data at the start can list that server in the
project setting `godot_js_runtime/network/preconnect`, for example
`PackedStringArray("https://api.example.com")`. The connection then opens while
the app still loads.

The returned promise resolves when the response headers arrive. `response.body`
then gives the bytes as they come, and the thread reads on only while somebody
takes them from the stream:

```ts
const response = await fetch('https://example.com/events')
for await (const text of response.body!.pipeThrough(new TextDecoderStream())) {
  console.log(text)
}
```

- **Errors.** A network failure rejects with `TypeError: Failed to fetch`, like
  Chrome, because retry logic in web libraries matches that text. The specific
  reason (DNS, refused connection, TLS, truncated body) is in `error.cause`.
- **Connections** stay open for 30 seconds, and the next request to the same
  origin uses them again. At most 6 are open to an origin; more requests wait,
  as in browsers with HTTP/1.1.
- **Compression.** The client asks for gzip and unpacks it, but not for a request
  with a `Range` or an `Accept-Encoding` header of its own. As in browsers,
  `Content-Encoding` and `Content-Length` still describe the packed body.
- **Abort.** An `AbortSignal` rejects the promise at once and closes the
  connection while it connects, sends, waits, or reads the body.
- **Uploads.** A `ReadableStream` body uses chunked transfer encoding. An early
  answer, such as 413, stops the upload.
- **Unread bodies.** A response with a body above 1 MB keeps its connection until
  the body is read, or until the garbage collector finds that nobody can. Call
  `response.body?.cancel()` when you do not need the body.
- **Redirects.** A redirect to another origin drops `Authorization` and
  `Cookie`. A `ReadableStream` body cannot follow a 307 or 308 redirect. A
  redirect to a `data:` or `blob:` URL is an error.
- **`keepalive`** is accepted and has no extra effect: a request here does not
  depend on a page.

Three kinds of requests use Godot's `HTTPClient` on the main thread instead: those
with a `ReadableStream` body, all of them on the Web, and all of them with a
runtime that does not have the class yet. `fetch()` works the same, but each request opens
a connection of its own, nothing is packed, and the work takes time of the
frames.

Not provided: cookies, HTTP cache, CORS, `Response.formData()`, and HTTP/2.

## URL

`GodotURL` implements the [WHATWG URL Standard](https://url.spec.whatwg.org/).
The tests run the web-platform-tests data for parsing, setters, and domain
names in Node and in the Godot runtime.

International domain names use the engine's Unicode normalization and a small
set of rules instead of the full UTS #46 mapping table, which would add more
than 100 KB. The test data passes; some unassigned or rare characters that the
table rejects can be accepted.

## Language

`navigator.languages` starts with the system language from `OS.get_locale()` as
a BCP 47 tag (`zh_CN_#Hans` becomes `zh-Hans-CN`). An app with its own language
setting can override it; this dispatches `languagechange`:

```ts
import { setNavigatorLanguages } from '@vue-godot/browser'

setNavigatorLanguages(['ko-KR', 'en'])
setNavigatorLanguages(null) // back to the system language
```

## WebSocket

`WebSocket` wraps Godot's `WebSocketPeer` and polls it with the same timer scheduler used by the rest of the browser package. It supports the common client API surface: `readyState`, `protocol`, `bufferedAmount`, `binaryType`, `send()`, `close()`, and `open` / `message` / `error` / `close` events.

```ts
const socket = new WebSocket('wss://example.com/realtime', ['chat'])

socket.onopen = () => {
  socket.send('hello')
}

socket.onmessage = (event) => {
  console.log(event.data)
}

socket.onclose = (event) => {
  console.log(event.code, event.reason)
}
```

Text messages are delivered as strings. Binary messages are delivered as `Blob` by default or `ArrayBuffer` when `socket.binaryType = 'arraybuffer'`. The app must keep its main loop running; the wrapper polls once per frame or so.

- Wrong arguments throw the same `DOMException` names as a browser. A connection that fails gives `error` and then `close` with code 1006.
- An exception in a handler goes to `console.error` and does not close the socket.
- A message to the server can have up to 16 MiB, a message from the server up to one byte less. A larger one ends the connection.
- An open socket holds about 32 MB for its receive buffers. They are free as soon as it closes, also when the app keeps the socket. See [Memory of a connection](#memory-of-a-connection).
- In each frame a socket reads everything that has arrived, and gives it to your handlers for up to 4 ms, but at least one message. The rest of the events come in the next frames, in order, so slow handlers do not add up in one frame. The reading itself has no time limit, because Godot can drop messages that wait in the connection when it breaks. When about 16 MiB wait for your handlers, the socket reads nothing more until there is room.
- `close()` first sends the messages that are still in the queue, and gives up when nothing moves for 30 seconds. Messages that wait for your handlers still give their events first, for up to 30 seconds. Then it waits up to 3 seconds for the server. If the server does not answer, or still sends messages at that moment, the event has code 1006.
- As in a browser, a link that dies without a TCP close gives no event. Use a heartbeat, as `socket.io` does. After the device slept, `socket.io-client` finds the missed ping and connects again.
- `wss:` trusts the certificates that Godot trusts. For a private certificate authority, set the project setting `network/tls/certificate_bundle_override`.

### socket.io

`socket.io-client` reads the globals when it loads, so import the polyfills first:

```ts
import '@vue-godot/browser/register'
import { io } from 'socket.io-client'

const socket = io('https://example.com', { transports: ['websocket'] })
```

There is no `XMLHttpRequest`. To start with HTTP polling, pass the `Fetch` transport of `engine.io-client`: `transports: [Fetch, WebSocket]`.

### Memory of a connection

`WebSocket` takes a third argument that browsers do not have. `maxPayload` is the largest message to receive, in bytes: a whole number from 125 to 16777215 (16 MiB less one byte), which is the default. Another value throws a `RangeError`. A larger message ends the connection with code 1009.

| `maxPayload`          | Memory of an open socket |
| --------------------- | -----------------------: |
| not set               |                    32 MB |
| `4 * 1024 * 1024 - 1` |                     8 MB |
| `1024 * 1024 - 1`     |                     2 MB |

Use a power of two less one byte: an exact power of two takes three times its size, not twice. It has no effect on what the app can send.

```ts
import { GodotWebSocket } from '@vue-godot/browser'

const socket = new GodotWebSocket('wss://example.com/realtime', [], {
  maxPayload: 1024 * 1024 - 1,
})
```

`socket.io-client` creates its sockets itself. Give it a transport that passes the option:

```ts
import { GodotWebSocket } from '@vue-godot/browser'
import { WebSocket as WebSocketTransport } from 'engine.io-client'

class SmallWebSocket extends WebSocketTransport {
  createSocket(uri: string, protocols?: string | string[]) {
    return new GodotWebSocket(uri, protocols, { maxPayload: 1024 * 1024 - 1 })
  }
}

const socket = io('https://example.com', { transports: [SmallWebSocket] })
```

## Request API

`GodotRequest` mirrors the fetch `Request` shape used by common libraries: it stores `url`, `method` (the common names in upper case, `patch` as written), `headers`, `signal` (always there), `redirect`, `bodyUsed`, and exposes `.text()`, `.json()`, `.arrayBuffer()`, `.blob()`, and `.clone()`.

```ts
import { GodotRequest, fetch } from '@vue-godot/browser'

const req = new GodotRequest('https://example.com/api', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ ok: true }),
})

const res = await fetch(req)
```

As in browsers, `GET` and `HEAD` requests cannot have bodies, and body helper methods can only consume a request once. `new Request(request)` takes over a stream body, so the first request is then used; `clone()` keeps both usable.

## File, FormData, And FileReader

`File` extends the Blob implementation with `name`, `lastModified`, and `webkitRelativePath`. `FormData` stores duplicate keys in insertion order and accepts string, `Blob`, or `File` values. When a `FormData` instance is used as a `Request`/`fetch()` body, `@vue-godot/browser` serializes it as `multipart/form-data` and adds the boundary-bearing `Content-Type` header when the caller has not already set one.

```ts
const form = new FormData()
form.append('title', 'Screenshot')
form.append('image', new File([bytes], 'screen.png', { type: 'image/png' }))

await fetch('https://example.com/upload', {
  method: 'POST',
  body: form,
})
```

`new FormData(form, submitter)` reads a form of `@vue-godot/dom` as a browser does: controls with a name, in the order of the document, without disabled ones; checkboxes and radio buttons only when they are checked, and of the buttons only the `submitter`. There is no `formdata` event.

```vue
<form @submit.prevent="save">…</form>
```

```ts
function save(event: SubmitEvent) {
  const data = new FormData(event.target, event.submitter)
}
```

`FileReader` provides event-compatible async reads for Blob/File values:

```ts
const reader = new FileReader()
reader.onload = () => {
  console.log(reader.result)
}
reader.readAsText(new Blob(['hello']))
```

`readAsText()` always reads UTF-8 and ignores its encoding argument. A `Blob` type with characters outside printable ASCII becomes an empty string.

## MessageChannel And BroadcastChannel

Both send structured clones, and a message arrives in a later task: with the next frame of Godot. A value that cannot be cloned throws a `DataCloneError` in `postMessage()`.

```ts
const { port1, port2 } = new MessageChannel()
port1.onmessage = (event) => console.log(event.data)
port2.postMessage({ hello: 'world' })
```

- A port with only `addEventListener('message', …)` needs `start()`; `onmessage` starts it.
- `postMessage(value, [buffer])` moves an `ArrayBuffer`. A port cannot be transferred, because there are no workers to send it to.
- An app has one JavaScript context. `BroadcastChannel` reaches the other channels with the same name in this app, and no other process.

## Web Storage

`localStorage` persists string key/value pairs to `user://vue-godot-browser-local-storage.json` using Godot `FileAccess`. If the file cannot be read or written, the current storage instance keeps its values in memory during early startup or restricted exports. A new instance loads only values that reached the file.

```ts
localStorage.setItem('auth-token', token)
const token = localStorage.getItem('auth-token')
localStorage.removeItem('auth-token')
```

`sessionStorage` uses process memory only. It survives within the active
JavaScript runtime but is cleared when the runtime exits, the app restarts, or
the script context is reloaded.

## Network Reachability

`navigator.onLine` starts as `true`, matching browser behavior. When a platform package registers a `NetworkAdapter` (`@vue-godot/ios`, and `@vue-godot/android` with its network service on), it follows the system and dispatches `online` and `offline` on the shared global event target. `installBrowserAPIs()` turns this on; without it call `followNetwork()`.

Elsewhere, call `checkNetworkReachability()` to run a configurable HTTP probe; when the result changes, the shared global event target dispatches `online` or `offline`.

```ts
import {
  checkNetworkReachability,
  configureNetworkReachability,
} from '@vue-godot/browser'

configureNetworkReachability({
  url: 'https://example.com/health',
  method: 'GET',
  timeoutMs: 2000,
  expectedStatus: [200, 204],
})

addEventListener('offline', () => {
  console.log('network unavailable')
})

const online = await checkNetworkReachability()
console.log(navigator.onLine, online)
```

The default probe is a `HEAD` request to `https://example.com/` with a five-second timeout. Internet reachability is always best-effort; captive portals, firewall rules, and platform network policies can all affect the result.

## Permissions

`navigator.permissions.query()` implements a query-only subset. It first asks a
registered `@vue-godot/device` `PermissionAdapter`. If no adapter is registered,
the adapter reports `unknown`, or the adapter cannot answer, it falls back to
the built-in Godot/Android mapping. It never calls `OS.request_permission()` and
never opens a native permission prompt. The fallback reports `granted` when
Godot already exposes the backing capability or `OS.get_granted_permissions()`
includes a mapped Android permission, `prompt` when a mapped runtime permission
is not currently granted, and `denied` when a local capability is unavailable.

```ts
const camera = await navigator.permissions.query({ name: 'camera' })
const clipboard = await navigator.permissions.query({ name: 'clipboard-read' })

console.log(camera.state, clipboard.state)
```

Supported names are `camera`, `microphone`, `geolocation`, `notifications`, `persistent-storage`, `clipboard-read`, `clipboard-write`, `accelerometer`, `gyroscope`, and `magnetometer`. Unknown names reject with `TypeError`. Android mappings use `CAMERA`, `RECORD_AUDIO`, `ACCESS_FINE_LOCATION` / `ACCESS_COARSE_LOCATION`, and `POST_NOTIFICATIONS`; plugin-backed APIs still need their own adapter and permission flow.

## Geolocation

`navigator.geolocation` is intentionally exposed only after a
`@vue-godot/device` `GeolocationAdapter` is registered. This avoids presenting a
browser API when the app has no native location backend.

```ts
import { installBrowserAPIs } from '@vue-godot/browser'
import { registerDeviceCapability } from '@vue-godot/device'

registerDeviceCapability({
  capability: 'geolocation',
  pluginName: 'my-location-plugin',
  async getCurrentPosition(options) {
    return myLocationPlugin.getCurrentPosition(options)
  },
  watchPosition(onPosition, onError, options) {
    return myLocationPlugin.watchPosition(onPosition, onError, options)
  },
  clearWatch(watchId) {
    myLocationPlugin.clearWatch(watchId)
  },
})

installBrowserAPIs()

navigator.geolocation?.getCurrentPosition(
  (position) => {
    console.log(position.coords.latitude, position.coords.longitude)
  },
  (error) => {
    console.log(error.code, error.message)
  },
)
```

The browser wrapper supports `getCurrentPosition()`, `watchPosition()`, and
`clearWatch()`. Adapter permission failures map to browser-style geolocation
error code `1` (`PERMISSION_DENIED`); missing plugins, unsupported platforms,
and export misconfiguration map to code `2` (`POSITION_UNAVAILABLE`); timeout
errors map to code `3` (`TIMEOUT`). Android and iOS exports still need the
platform permissions and plist keys required by the native location plugin.

## Media Devices

`navigator.mediaDevices` is exposed only after a `@vue-godot/device`
`MediaDevicesAdapter` is registered. The browser wrapper supports
`getUserMedia()` and returns a small `MediaStream` subset over adapter-provided
tracks.

```ts
import { installBrowserAPIs } from '@vue-godot/browser'
import { registerDeviceCapability } from '@vue-godot/device'
import { createMediaDevicesAdapter } from '@vue-godot/device/media-devices'

registerDeviceCapability(
  createMediaDevicesAdapter({
    pluginName: 'my-camera-plugin',
    async getUserMedia(constraints) {
      return myCameraPlugin.getUserMedia(constraints)
    },
  }),
)

installBrowserAPIs()

const stream = await navigator.mediaDevices?.getUserMedia({
  video: true,
  audio: true,
})

for (const track of stream?.getTracks() ?? []) {
  console.log(track.kind, track.label)
}
```

The returned stream supports `id`, `active`, `getTracks()`,
`getAudioTracks()`, `getVideoTracks()`, and `getTrackById()`. Tracks support
`id`, `kind`, `label`, `enabled`, `muted`, `readyState`, `getSettings()`, `stop()`, and
the `ended` event. `connectAudio({ target, onBlock, onLevel })` is not in browsers: it
hands the sound of an audio track to a Godot object, to JavaScript in blocks, or only its
level. `openVideo()` and `openAudio()` are not in browsers either: they give a texture and an
AudioStream of Godot, or `null` when the source has none or the track has ended. `@vue-godot/android`, `@vue-godot/ios` and `@vue-godot/desktop` provide `getUserMedia({ audio })`; the README
of the first shows the ways to use the sound.
Permission failures reject with `NotAllowedError`; missing adapters or
unsupported platforms reject with `NotFoundError`; export misconfiguration
and a microphone that is in use reject with `NotReadableError`; an exact `deviceId` that cannot be
opened rejects with `OverconstrainedError`. Use
`@vue-godot/device/media-devices` to bridge native camera/microphone plugins;
plugins still own the list of their devices, permission prompts, platform entitlements,
and capture implementation.

### Listing the devices

```ts
const devices = await navigator.mediaDevices?.enumerateDevices()
const names = devices?.filter(({ kind }) => kind === 'audioinput').map(({ label }) => label)
```

The list never asks the user and never opens a device. As in a browser, there is at most one entry
of a kind with an empty `label` and `deviceId` before the user has allowed this kind of device, and
all devices with both after that. Without a device the list is empty. The first entry of a kind is
the standard one of the system. The adapter for the permissions (`@vue-godot/android`,
`@vue-godot/ios`, `@vue-godot/desktop` or your own) says what the user has allowed.

Limits:

- There is no `devicechange` event, and `navigator.mediaDevices` is no `EventTarget`: the add-ons do
  not tell of a device that comes or goes. Call `enumerateDevices()` again when you show the list.
- `@vue-godot/android`, `@vue-godot/ios` and `@vue-godot/desktop` list only `audioinput`: no cameras and no `audiooutput`.
- They open only the standard microphone. `getUserMedia()` with `deviceId: { exact }` of another one, or
  with a list that lacks the standard one, rejects with an `OverconstrainedError` whose `constraint` is
  `deviceId`, before any question to the user. A browser does that only for a microphone that is not
  there. Other forms of `deviceId` are only a wish.
- `getSettings().deviceId` of a track is the first microphone of the list at that moment. An add-on that
  cannot list has no `deviceId` there, and opens the standard microphone for each `exact`.
- `groupId` is always empty.
- An adapter that cannot list, such as an add-on from before this method, rejects with `NotSupportedError`.

### Playing a MediaStream

```ts
import { GodotMediaStreamPlayer } from '@vue-godot/browser/media-player'

const player = new GodotMediaStreamPlayer(stream, {
  bus: 'Calls',
  onFrame: () => (textureRect.texture = player.texture),
  onEnded: () => player.close(),
})
```

It shows the first video track and plays all audio tracks, for streams such as the ones of
[`@vue-godot/webrtc`](../webrtc/README.md), and follows the stream when its tracks change.

| Member | Description |
|---|---|
| `new GodotMediaStreamPlayer(stream, { parent, bus, video, onFrame, onEnded })` | `parent` is the node for the audio players, by default the root of the scene tree. `video: false` plays only the sound. `onFrame` runs after each new picture, and when `texture` comes or goes |
| `texture`, `width`, `height` | The `Texture2D`, or `null` while there is no picture. It stays the same when the picture changes |
| `frames` | How many pictures there were |
| `ready` | A promise: there is a picture, or sound for a stream without one |
| `volume`, `muted`, `paused` | A paused player keeps its picture and is silent. The stream goes on meanwhile |
| `close()` | Frees the decoder, the texture and the audio players. The tracks stay as they are |

It has a path of its own, because its types need those of Godot.

## Screens In The 3D World

Not in browsers: a user interface on a mesh, which the mouse, touches and keys work on.
[The guide](../../docs/screen-3d.md) has the rules. `<Screen3D>` of [`@vue-godot/html`](../html/README.md)
is this for Vue components.

```ts
import { Screen3D } from '@vue-godot/browser/screen-3d'

const screen = new Screen3D({ resolution: [1280, 720], width: 1.6 })
screen.viewport.add_child(myInterface)
room.add_child(screen.node)
```

| Option | Default | Description |
|---|---|---|
| `resolution` | `[1280, 720]` | The size of the content in pixels of the interface |
| `width` | `1.6` | The width of the flat screen in meters. The height follows from `resolution` |
| `pixelRatio` | `1` | Pixels of the picture for one pixel of the interface |
| `mesh` | flat | Your own mesh. Its UV says where the picture is |
| `target`, `surface` | new node, `0` | A `MeshInstance3D` that is there already, and which of its surfaces shows the picture. `dispose()` gives it back its mesh and its material |
| `viewport` | new | A `SubViewport` of your own |
| `transparent` | `false` | Shows the room through the empty places. A press there is not for the screen |
| `lit` | `false` | Lights and shadows of the room change the picture |
| `doubleSided` | `false` | Shows and takes the pointer from behind too |
| `update` | `'auto'` | `'always'` draws in each frame, for changes that Godot does not tell |
| `keyboard` | `'text'` | When the screen gets the keys: `'text'` while the user types or a list is open, `'focus'` also while a button has the focus |
| `interactive` | `true` | `false`: the pointer goes through it |
| `occlusionMask`, `occlusionMargin`, `occlusionIgnore` | all, `0.05`, none | Which bodies keep the pointer away: their layers, how close to the screen they do not count, and which never do |
| `maxDistance` | no limit | How far away a pointer can use it, in meters |
| `onKeyboard(active)`, `onPointerEnter()`, `onPointerLeave()` | | The keys and the pointer come and go |

| Member | Description |
|---|---|
| `node`, `viewport`, `texture` | The mesh for the scene, the parent for the content, and the picture |
| `configure(options)` | Changes the settings, except `target`, `surface` and `viewport` |
| `hasKeyboard`, `isHovered`, `drawCount` | Whether it has the keys, whether a pointer is on it, and how often it was drawn |
| `releaseKeyboard()` | The keys go back to the game, and open lists close |
| `redraw()` | After a change that [Godot does not tell](../../docs/screen-3d.md#when-it-is-drawn) |
| `toWorld(x, y)` | The place in the world of a point of the content |
| `dispose()` | Frees what it made. A screen that is freed with its scene does it by itself |

`new ScreenPointer3D(viewport?)` is a pointer that is not the mouse: `aim(origin, direction)`, `press()`,
`release()`, `wheel(deltaY, deltaX)`, `leave()`, `hit` (`screen`, `position`, `distance`) and `dispose()`.

It has a path of its own, because its types need those of Godot. It needs GDScript, which all official
export templates of Godot have. A build with `module_gdscript_enabled=no` throws an error that says so.

## Notifications

`Notification` is installed by `installBrowserAPIs()` only when a
`@vue-godot/device` `NotificationAdapter` is already registered. This package
does not synthesize fake notifications when there is no native delivery path.

```ts
import { GodotNotification, installBrowserAPIs } from '@vue-godot/browser'
import { registerDeviceCapability } from '@vue-godot/device'

registerDeviceCapability({
  capability: 'notifications',
  pluginName: 'my-notification-plugin',
  async notify(title, options) {
    await myNotificationPlugin.notify(title, options)
  },
})

installBrowserAPIs()

const permission = await Notification.requestPermission()
if (permission === 'granted') {
  new Notification('Download complete', {
    body: 'The export is ready.',
    data: { screen: 'downloads' },
  })
}

await GodotNotification.show('Build finished', {
  body: 'All checks passed.',
})
```

`Notification.requestPermission()` asks the user through a registered
`PermissionAdapter` with `requestPermission()`; without one it reports the status of the
notification adapter. A `tag` replaces the older notification with the same tag, and
`close()` removes it where the adapter can. Delivery failures map
to browser-style error names: `NotAllowedError` for denied permission,
`NotFoundError` for missing or unsupported adapters, and `NotReadableError` for
export or platform configuration problems.

## Clipboard

`navigator.clipboard` implements the async text clipboard subset using Godot's `DisplayServer` clipboard methods. It is available when the current display server reports clipboard support; otherwise `readText()` and `writeText()` reject with `NotSupportedError`.

```ts
await navigator.clipboard.writeText('Copied from Vue Godot')
const text = await navigator.clipboard.readText()
console.log(text)
```

`navigator.clipboard` is text-only. Direct Godot image clipboard reads are available from `@vue-godot/device/clipboard` where `DisplayServer` exposes them, but browser `ClipboardItem` APIs and permission prompts are not synthesized.

For direct imports, use `clipboard` or `isClipboardSupported()`:

```ts
import { clipboard, isClipboardSupported } from '@vue-godot/browser'

if (isClipboardSupported()) {
  await clipboard.writeText('Copied')
}
```

## Vibration

`navigator.vibrate()` implements the browser Vibration API shape on top of `Input.vibrate_handheld()`. A number vibrates immediately; arrays alternate vibration and pause durations. Calling `navigator.vibrate(0)` cancels pending vibration patterns.

```ts
navigator.vibrate(50)
navigator.vibrate([40, 30, 40])
navigator.vibrate(0)
```

The return value reports whether the pattern was accepted by the polyfill, not whether the device physically vibrated. On Android, the app export must enable the `VIBRATE` permission for Godot's handheld vibration to have an effect.

## Device Motion And Orientation

Device sensor helpers read Godot's accelerometer, gravity, magnetometer, and gyroscope values through `Input`. Use snapshot reads when you need current values, or opt in to browser-style global events.

```ts
import {
  readDeviceMotion,
  readDeviceOrientation,
  startDeviceSensorEvents,
  stopDeviceSensorEvents,
} from '@vue-godot/browser'

const motion = readDeviceMotion()
const orientation = readDeviceOrientation()

addEventListener('devicemotion', (event) => {
  console.log(event.acceleration, event.rotationRate)
})

startDeviceSensorEvents({ intervalMs: 100 })
stopDeviceSensorEvents()
```

Godot returns zero vectors for unsupported platforms or missing sensors. The orientation values are best-effort: `alpha` comes from magnetometer heading when available, and `beta` / `gamma` are derived from gravity tilt. Gyroscope rotation rates are converted from radians per second to degrees per second for browser compatibility.

## Tests

```bash
npm test -w @vue-godot/browser   # Node, with a mocked engine
GODOT_BIN=/path/to/Godot npm run smoke:browser-runtime
```

`npm run smoke:screen-3d-picture` draws a 3D screen with the three renderers of Godot and looks at
the pixels, and at when it is drawn. On a Mac it opens no window.

Both run in a release app too: with `ANDROID_SERIAL=<device>` on Android, and the runtime suites with
`EXPORTED=1` on a Mac. They need the export templates of Godot.

The second command runs `test/runtime/*.suite.ts` of all packages, or only the
suites that it gets as arguments, in a headless stock Godot with the real
JavaScript runtime and local servers. It uses the runtime add-on built in this
repository, or the directory in `GODOT_JS_RUNTIME_ADDON`.

## Requirements

- godot-js-runtime with QuickJS-ng and access to the `godot` module
- `@vue-godot/device` for plugin-backed capability adapters such as geolocation
- Godot engine classes: `HTTPClient`, `Crypto`, `HashingContext`, `DisplayServer`, `Engine`, `FileAccess`, `Input`, `OS`, `SceneTree`, `Time`, `TLSOptions`, `WebSocketPeer`, `PackedByteArray`, `PackedStringArray`

## License

MIT
