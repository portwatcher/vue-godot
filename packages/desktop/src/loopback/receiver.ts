// Loopback redirect receiver for browser sign-in (RFC 8252 §7.3): listen on
// 127.0.0.1 at a port the system chooses, wait for one GET on a fixed path,
// hand its query to the app, answer with a small page, stop listening.
import { StreamPeerTCP, TCPServer } from 'godot'
import { GodotTextEncoder, GodotURLSearchParams } from '@vue-godot/browser'
import { toList } from '../utils/collections.js'
import { scheduler } from '../utils/scheduler.js'
import {
  MAX_REQUEST_HEAD_BYTES,
  findHeadEnd,
  formatResponse,
  isAllowedHost,
  parseRequestHead,
  renderPage,
} from './http.js'

export type LoopbackRedirectErrorCode = 'timeout' | 'aborted' | 'closed' | 'listen-failed'

export class LoopbackRedirectError extends Error {
  readonly code: LoopbackRedirectErrorCode

  constructor(code: LoopbackRedirectErrorCode, message: string) {
    super(message)
    this.name = 'LoopbackRedirectError'
    this.code = code
    Object.setPrototypeOf(this, LoopbackRedirectError.prototype)
  }
}

export interface LoopbackRedirectResult {
  /** The full redirect URL as the browser requested it. */
  url: string
  /** Query parameters; the first value of a repeated name wins. */
  params: Record<string, string>
  query: GodotURLSearchParams
}

export type LoopbackResponse = { status?: number; title: string; message: string } | { redirect: string }

export interface LoopbackRedirectOptions {
  /** Literal loopback address. Default 127.0.0.1 (never "localhost", RFC 8252 §8.3). */
  host?: '127.0.0.1' | '::1'
  /** 0 (default) lets the system choose a free port. */
  port?: number
  /** Exact path of the redirect. Default "/callback". */
  path?: string
  /** Default 300000 (5 minutes). */
  timeoutMs?: number
  signal?: { readonly aborted: boolean; addEventListener(type: 'abort', listener: () => void): void }
  /** Page or redirect sent to the browser for the accepted request. */
  response?: (result: LoopbackRedirectResult) => LoopbackResponse
}

export interface LoopbackRedirectReceiver {
  readonly host: string
  readonly port: number
  readonly path: string
  /** e.g. http://127.0.0.1:53123/callback */
  readonly redirectUri: string
  /** Resolves with the first accepted request; rejects on timeout, abort or close. */
  wait(): Promise<LoopbackRedirectResult>
  close(): void
}

const POLL_MS = 50
const CONNECTION_TIMEOUT_MS = 5000
const MAX_CONNECTIONS = 8

interface PendingConnection {
  peer: StreamPeerTCP
  buffer: string
  openedAt: number
}

const encoder = new GodotTextEncoder()

// StreamPeerTCP.Status.STATUS_CONNECTED. Godot 4.5 moved the enum to the new
// base class StreamPeerSocket (same values), so the class member that the
// pinned 4.4.1 typings name is not there on every engine; the value is.
const PEER_STATUS_CONNECTED = 2

function readAvailable(peer: StreamPeerTCP): string {
  const available = Number(peer.get_available_bytes())
  if (available <= 0) return ''
  const result = toList(peer.get_data(Math.min(available, MAX_REQUEST_HEAD_BYTES + 1)))
  const bytes = new Uint8Array(
    typeof (result[1] as { to_array_buffer?: () => ArrayBuffer })?.to_array_buffer === 'function'
      ? (result[1] as { to_array_buffer(): ArrayBuffer }).to_array_buffer()
      : new ArrayBuffer(0),
  )
  let text = ''
  for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i])
  return text
}

function send(peer: StreamPeerTCP, status: number, headers: ReadonlyArray<readonly [string, string]>, body: string): void {
  const bodyBytes = encoder.encode(body)
  const head = encoder.encode(formatResponse(status, headers, '', bodyBytes.byteLength))
  const payload = new Uint8Array(head.byteLength + bodyBytes.byteLength)
  payload.set(head, 0)
  payload.set(bodyBytes, head.byteLength)
  peer.put_data(payload)
  peer.disconnect_from_host()
}

function defaultResponse(): LoopbackResponse {
  return { title: 'Signed in', message: 'You can close this browser tab and return to the app.' }
}

export async function startLoopbackRedirectReceiver(options: LoopbackRedirectOptions = {}): Promise<LoopbackRedirectReceiver> {
  const host = options.host ?? '127.0.0.1'
  const path = options.path ?? '/callback'
  if (!path.startsWith('/')) throw new TypeError(`Loopback path must start with "/": ${path}`)
  const server = new TCPServer()
  const listenError = Number(server.listen(options.port ?? 0, host))
  if (listenError !== 0) {
    throw new LoopbackRedirectError('listen-failed', `Cannot listen on ${host}:${options.port ?? 0} (Godot error ${listenError}).`)
  }
  const port = Number(server.get_local_port())
  const urlHost = host.includes(':') ? `[${host}]` : host
  const redirectUri = `http://${urlHost}:${port}${path}`
  const pending: PendingConnection[] = []
  let settled = false
  let resolveWait!: (result: LoopbackRedirectResult) => void
  let rejectWait!: (error: LoopbackRedirectError) => void
  const waiting = new Promise<LoopbackRedirectResult>((resolve, reject) => {
    resolveWait = resolve
    rejectWait = reject
  })
  // Nobody may be waiting yet; avoid an unhandled rejection.
  waiting.catch(() => undefined)
  const startedAt = Date.now()

  const shutdown = () => {
    stopPolling()
    for (const connection of pending.splice(0)) connection.peer.disconnect_from_host()
    server.stop()
  }

  const fail = (code: LoopbackRedirectErrorCode, message: string) => {
    if (settled) return
    settled = true
    shutdown()
    rejectWait(new LoopbackRedirectError(code, message))
  }

  const handle = (connection: PendingConnection): boolean => {
    const end = findHeadEnd(connection.buffer)
    if (end === -1) {
      if (connection.buffer.length > MAX_REQUEST_HEAD_BYTES) {
        send(connection.peer, 431, [['Content-Type', 'text/plain; charset=utf-8']], 'Request header too large')
        return true
      }
      if (Date.now() - connection.openedAt > CONNECTION_TIMEOUT_MS) {
        send(connection.peer, 408, [['Content-Type', 'text/plain; charset=utf-8']], 'Request timeout')
        return true
      }
      return false
    }
    const head = parseRequestHead(connection.buffer.slice(0, end))
    if (!head || !isAllowedHost(head.headers['host'], host, port)) {
      send(connection.peer, 400, [['Content-Type', 'text/plain; charset=utf-8']], 'Bad request')
      return true
    }
    if (head.path !== path) {
      send(connection.peer, 404, [['Content-Type', 'text/plain; charset=utf-8']], 'Not found')
      return true
    }
    if (head.method !== 'GET') {
      send(connection.peer, 405, [['Allow', 'GET'], ['Content-Type', 'text/plain; charset=utf-8']], 'Method not allowed')
      return true
    }
    const query = new GodotURLSearchParams(head.query)
    const params: Record<string, string> = {}
    for (const [name, value] of query) if (!(name in params)) params[name] = value
    const result: LoopbackRedirectResult = { url: `http://${urlHost}:${port}${head.target}`, params, query }
    const response = options.response?.(result) ?? defaultResponse()
    if ('redirect' in response) {
      if (!/^https?:\/\//i.test(response.redirect)) throw new TypeError('Loopback redirect must be an http(s) URL')
      send(connection.peer, 302, [['Location', response.redirect], ['Content-Type', 'text/plain; charset=utf-8']], '')
    } else {
      send(connection.peer, response.status ?? 200, [['Content-Type', 'text/html; charset=utf-8']], renderPage(response.title, response.message))
    }
    if (!settled) {
      settled = true
      shutdown()
      resolveWait(result)
    }
    return true
  }

  const poll = () => {
    if (settled) return
    const timeoutMs = options.timeoutMs ?? 300_000
    if (Date.now() - startedAt > timeoutMs) {
      fail('timeout', `No redirect to ${redirectUri} within ${timeoutMs} ms.`)
      return
    }
    while (server.is_connection_available() && pending.length < MAX_CONNECTIONS) {
      const peer = server.take_connection()
      if (peer) pending.push({ peer, buffer: '', openedAt: Date.now() })
    }
    // Arrival order: an early request is answered before a later one settles the receiver.
    for (const connection of [...pending]) {
      connection.peer.poll()
      const status = Number(connection.peer.get_status())
      let done = status !== PEER_STATUS_CONNECTED
      if (!done) {
        connection.buffer += readAvailable(connection.peer)
        try {
          done = handle(connection)
        } catch (error) {
          connection.peer.disconnect_from_host()
          done = true
          console.error('[vue-godot/desktop] loopback receiver:', error)
        }
      }
      const position = pending.indexOf(connection)
      if (done && position >= 0) pending.splice(position, 1)
      if (settled) return
    }
  }

  const stopPolling = scheduler().every(POLL_MS, poll)

  if (options.signal) {
    if (options.signal.aborted) fail('aborted', 'The sign-in was cancelled.')
    else options.signal.addEventListener('abort', () => fail('aborted', 'The sign-in was cancelled.'))
  }

  return {
    host,
    port,
    path,
    redirectUri,
    wait: () => waiting,
    close: () => fail('closed', 'The loopback receiver was closed.'),
  }
}
