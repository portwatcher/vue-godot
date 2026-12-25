import assert from 'node:assert/strict'
import test from 'node:test'
import { checkTypes } from './check-types.mjs'

test('browser globals type entrypoint supports non-DOM Godot projects', () => {
  const errors = checkTypes(
    'browser-globals-types',
    `import '@vue-godot/browser/globals'

const blob: Blob = new Blob(['ok'], { type: 'text/plain' })
const file: File = new File([blob], 'ok.txt')
const request: Request = new Request('https://example.com', {
  method: 'POST',
  body: blob,
})
const responsePromise: Promise<Response> = fetch(request)
const encoded: string = btoa('ok')
const decoded: string = atob(encoded)
const uuid: string = crypto.randomUUID()
const randomBytes: Uint8Array = crypto.getRandomValues(new Uint8Array(16))
const digest: Promise<ArrayBuffer> = crypto.subtle.digest('SHA-256', randomBytes)
const subtle: SubtleCrypto = crypto.subtle
void uuid
void digest
void subtle
const timeoutId: number = setTimeout(() => undefined, 1)
clearTimeout(timeoutId)
const intervalId: number = setInterval(() => undefined, 1)
clearInterval(intervalId)
queueMicrotask(() => undefined)
const frameId: number = requestAnimationFrame((timestamp) => {
  const value: number = timestamp
  void value
})
cancelAnimationFrame(frameId)

const permission: PermissionStatus = await navigator.permissions.query({
  name: 'camera',
})
const online: boolean = navigator.onLine
const geolocation = navigator.geolocation
const mediaDevices = navigator.mediaDevices
const devices: MediaDeviceInfo[] = (await mediaDevices?.enumerateDevices()) ?? []
const kind: MediaDeviceKind | undefined = devices[0]?.kind
void kind
const missing: OverconstrainedError = new OverconstrainedError('deviceId')
const constraint: string = missing.constraint
void constraint
const stream = await mediaDevices?.getUserMedia({ video: true })
const tracks: MediaStreamTrack[] = stream?.getVideoTracks() ?? []
const together: MediaStream = new MediaStream(tracks)
together.onremovetrack = (event: MediaStreamTrackEvent) => event.track.stop()
const notificationPermission: NotificationPermission =
  await Notification.requestPermission()
const notification: Notification = await Notification.show('Hello', {
  body: notificationPermission,
})

addEventListener('online', (event) => {
  event.preventDefault()
})
dispatchEvent(new PopStateEvent('popstate', { state: { ok: true } }))
const url: URL = new URL('/a', 'https://example.com')
const params: URLSearchParams = new URLSearchParams(url.search)
localStorage.setItem('k', 'v')
sessionStorage.clear()
const socket: WebSocket = new WebSocket('wss://example.com')
const bytes: Uint8Array = new TextEncoder().encode('ok')
const text: string = new TextDecoder().decode(bytes)
const form = new FormData()
const ports: MessageChannel = new MessageChannel()
ports.port1.onmessage = (event) => {
  const data: unknown = event.data
  void data
}
ports.port2.postMessage({ ok: true })
const channel: BroadcastChannel = new BroadcastChannel('name')
channel.close()
const reader = new FileReader()
const controller = new AbortController()
const historyState: unknown = history.state
const href: string = location.href
const now: number = performance.now()

void file
void responsePromise
void encoded
void decoded
void permission
void online
void geolocation
void tracks
void notification
void params
void socket
void text
void form
void reader
void controller
void historyState
void href
void now
`,
  )
  assert.equal(errors, '')
})
