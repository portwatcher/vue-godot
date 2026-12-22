// ---------------------------------------------------------------------------
// fetch() polyfill for the Godot JavaScript Runtime
// ---------------------------------------------------------------------------
// Built on Godot's HTTPClient (RefCounted — no scene-tree required).
//
// The HTTPClient needs manual polling via poll(). The loops below yield to the
// engine between polls, so network I/O never blocks a frame for long. The
// response resolves when its headers arrive; its body is a stream that reads
// from the connection only when somebody reads from the stream.
// ---------------------------------------------------------------------------

import { HTTPClient, TLSOptions } from 'godot'
import { packedStringArrayToStrings } from '@vue-godot/device'
import type { GodotAbortSignal } from './abort.js'
import { checkBodyChunk } from './body.js'
import { GodotTextEncoder } from './encoding.js'
import { GodotHeaders } from './headers.js'
import {
  GodotRequest,
  type GodotRequestInit,
  type GodotRequestInput,
} from './request.js'
import {
  GodotResponse,
  isNullBodyStatus,
  isRedirectStatus,
} from './response.js'
import { ReadableStream } from './streams.js'
import { asyncDelay } from './timing.js'
import { GodotURL, resolveObjectURL } from './url.js'
import { concatBytes, decodeUtf8, percentDecodeToBytes } from './utf8.js'
import { base64ToBytes } from './base64.js'

export type GodotFetchInit = GodotRequestInit

// HTTPClient.Status enum values (from typings — numeric constants)
const Status = {
  STATUS_DISCONNECTED: 0,
  STATUS_RESOLVING: 1,
  STATUS_CANT_RESOLVE: 2,
  STATUS_CONNECTING: 3,
  STATUS_CANT_CONNECT: 4,
  STATUS_CONNECTED: 5,
  STATUS_REQUESTING: 6,
  STATUS_BODY: 7,
  STATUS_CONNECTION_ERROR: 8,
  STATUS_TLS_HANDSHAKE_ERROR: 9,
} as const

// HTTPClient.Method enum values
const METHOD_MAP: Record<string, number> = {
  GET: 0,
  HEAD: 1,
  POST: 2,
  PUT: 3,
  DELETE: 4,
  OPTIONS: 5,
  TRACE: 6,
  CONNECT: 7,
  PATCH: 8,
}

// HTTPClient does not expose the reason phrase of the response.
const STATUS_TEXT: Record<number, string> = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted',
  204: 'No Content',
  206: 'Partial Content',
  301: 'Moved Permanently',
  302: 'Found',
  303: 'See Other',
  304: 'Not Modified',
  307: 'Temporary Redirect',
  308: 'Permanent Redirect',
  400: 'Bad Request',
  401: 'Unauthorized',
  402: 'Payment Required',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  408: 'Request Timeout',
  409: 'Conflict',
  410: 'Gone',
  413: 'Payload Too Large',
  415: 'Unsupported Media Type',
  422: 'Unprocessable Entity',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  501: 'Not Implemented',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
}

const MAX_REDIRECTS = 20

/**
 * `HTTPClient` sends a whole body itself, but only one socket write per poll:
 * at most 16 KB per frame over TLS. Larger bodies go to the connection here.
 */
const DIRECT_WRITE_THRESHOLD = 16 * 1024
const WRITE_CHUNK_SIZE = 64 * 1024

/** Longest time that a transfer loop runs before it yields to the engine. */
const FRAME_BUDGET_MS = 6

// ---------------------------------------------------------------------------
// Errors and cancellation
// ---------------------------------------------------------------------------

/**
 * Browsers report every network failure with this message, and retry logic in
 * web libraries depends on it. The specific reason is in `cause`.
 */
function networkError(reason: string): TypeError {
  const error: TypeError & { cause?: unknown } = new TypeError(
    'Failed to fetch',
  )
  error.cause = new Error(reason)
  return error
}

/**
 * Settle with `work`, or reject as soon as `signal` aborts. The polling loops
 * also check the signal, to close the connection.
 */
function abortable<T>(
  signal: GodotAbortSignal | undefined,
  work: Promise<T>,
): Promise<T> {
  if (!signal) return work
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort)
    const settle = () => signal.removeEventListener('abort', onAbort)
    work.then(
      (value) => {
        settle()
        resolve(value)
      },
      (error) => {
        settle()
        reject(error)
      },
    )
  })
}

/** Yields to the engine when a loop used up its share of the frame. */
class FrameBudget {
  private _start = Date.now()
  private _lastUse = this._start

  /** Start a new share when the caller was idle since the last one. */
  resume(): void {
    if (Date.now() - this._lastUse >= FRAME_BUDGET_MS) this._start = Date.now()
  }

  async yieldIfSpent(): Promise<void> {
    this._lastUse = Date.now()
    if (this._lastUse - this._start >= FRAME_BUDGET_MS) await this.yieldNow()
  }

  async yieldNow(delay = 1): Promise<void> {
    await asyncDelay(delay)
    this._start = this._lastUse = Date.now()
  }
}

// ---------------------------------------------------------------------------
// One HTTP exchange
// ---------------------------------------------------------------------------

class HttpExchange {
  private readonly _client = new HTTPClient()
  private _closed = false

  constructor(
    private readonly _url: GodotURL,
    private readonly _signal: GodotAbortSignal | undefined,
  ) {}

  close(): void {
    if (this._closed) return
    this._closed = true
    this._client.close()
  }

  async connect(): Promise<void> {
    const { protocol, hostname, port, host } = this._url
    const isHttps = protocol === 'https:'
    const error = this._client.connect_to_host(
      // HTTPClient wants an IPv6 address without its brackets.
      hostname.replace(/^\[|\]$/g, ''),
      port ? parseInt(port, 10) : isHttps ? 443 : 80,
      isHttps ? TLSOptions.client() : undefined,
    )
    if (error !== 0) {
      throw networkError(`connect_to_host failed (error ${error})`)
    }

    while (true) {
      const status = this._poll()
      switch (status) {
        case Status.STATUS_CONNECTED:
          return
        case Status.STATUS_RESOLVING:
        case Status.STATUS_CONNECTING:
          await asyncDelay(1)
          break
        case Status.STATUS_CANT_RESOLVE:
          throw networkError(`DNS resolution failed for ${hostname}`)
        case Status.STATUS_CANT_CONNECT:
          throw networkError(`connection refused by ${host}`)
        case Status.STATUS_TLS_HANDSHAKE_ERROR:
          throw networkError(`TLS handshake failed with ${host}`)
        default:
          throw networkError(`connection to ${host} failed (status ${status})`)
      }
    }
  }

  async send(
    method: number,
    headers: GodotHeaders,
    body: Uint8Array | ReadableStream<Uint8Array> | null,
  ): Promise<void> {
    const path = (this._url.pathname || '/') + this._url.search

    if (
      body === null ||
      (body instanceof Uint8Array && body.byteLength <= DIRECT_WRITE_THRESHOLD)
    ) {
      const lines = headers.toGodotArray()
      this._checkRequest(
        body === null
          ? this._client.request(method, path, lines)
          : this._client.request_raw(
              method,
              path,
              lines,
              toExactArrayBuffer(body),
            ),
      )
      return
    }

    if (body instanceof Uint8Array) {
      headers.set('content-length', String(body.byteLength))
    } else {
      headers.delete('content-length')
      headers.set('transfer-encoding', 'chunked')
    }
    this._checkRequest(
      this._client.request(method, path, headers.toGodotArray()),
    )
    this._poll() // Writes the request head.

    if (body instanceof Uint8Array) {
      await this._write(body)
    } else {
      await this._writeChunked(body)
    }
  }

  async receiveHead(): Promise<{ status: number; headers: GodotHeaders }> {
    while (!this._client.has_response()) {
      const status = this._poll()
      if (status === Status.STATUS_BODY || this._client.has_response()) break
      if (status !== Status.STATUS_REQUESTING) {
        throw networkError('connection lost while waiting for the response')
      }
      await asyncDelay(1)
    }
    return {
      status: this._client.get_response_code(),
      headers: GodotHeaders.fromGodotArray(
        packedStringArrayToStrings(this._client.get_response_headers()),
      ),
    }
  }

  /**
   * The rest of the response as a stream. `onRead` runs on the first read.
   */
  createBody(
    headers: GodotHeaders,
    onRead: () => void,
  ): ReadableStream<Uint8Array> {
    const signal = this._signal
    const contentLength = headers.get('content-length')
    const chunked = /chunked/i.test(headers.get('transfer-encoding') ?? '')
    const budget = new FrameBudget()
    let received = 0
    let onAbort: (() => void) | null = null

    const finish = () => {
      if (onAbort) signal?.removeEventListener('abort', onAbort)
      onAbort = null
      this.close()
    }

    return new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          if (!signal) return
          onAbort = () => {
            finish()
            controller.error(signal.reason)
          }
          signal.addEventListener('abort', onAbort)
        },
        pull: async (controller) => {
          onRead()
          budget.resume()
          while (!this._closed) {
            if (this._client.get_status() === Status.STATUS_BODY) {
              const chunk = this._client.read_response_body_chunk()
              if (chunk.size() > 0) {
                const bytes = new Uint8Array(chunk.to_array_buffer())
                received += bytes.byteLength
                controller.enqueue(bytes)
                await budget.yieldIfSpent()
                return
              }
            }
            const status = this._client.get_status()
            if (status !== Status.STATUS_BODY) {
              // A server that closes the connection is a normal end only when
              // the response did not announce its length.
              const truncated =
                status === Status.STATUS_CONNECTION_ERROR ||
                (status === Status.STATUS_DISCONNECTED &&
                  (chunked ||
                    (contentLength !== null &&
                      received < Number(contentLength))))
              finish()
              if (truncated) {
                controller.error(
                  networkError('connection lost while reading the body'),
                )
              } else {
                controller.close()
              }
              return
            }
            await budget.yieldNow()
          }
        },
        cancel: () => {
          onRead()
          finish()
        },
      },
      { highWaterMark: 0 },
    )
  }

  private _poll(): number {
    if (this._signal?.aborted) {
      this.close()
      throw this._signal.reason
    }
    this._client.poll()
    return this._client.get_status()
  }

  private _checkRequest(error: number): void {
    if (error !== 0) throw networkError(`request failed (error ${error})`)
  }

  private async _writeChunked(
    stream: ReadableStream<Uint8Array>,
  ): Promise<void> {
    const encoder = new GodotTextEncoder()
    const lineEnd = encoder.encode('\r\n')
    const reader = stream.getReader()
    try {
      while (true) {
        const { done, value } = await abortable(this._signal, reader.read())
        if (done) break
        const chunk = checkBodyChunk(value)
        if (chunk.byteLength === 0) continue
        const size = encoder.encode(`${chunk.byteLength.toString(16)}\r\n`)
        const frame = new Uint8Array(concatBytes([size, chunk, lineEnd]))
        if (!(await this._write(frame))) {
          // The response does not wait for the app's stream to clean up.
          reader.cancel().catch(() => undefined)
          return
        }
      }
      await this._write(encoder.encode('0\r\n\r\n'))
    } catch (error) {
      reader.cancel(error).catch(() => undefined)
      this.close()
      throw error
    }
  }

  /**
   * Write bytes to the connection. Returns `false` when the server answered
   * before it had the whole body, for example with 413.
   */
  private async _write(bytes: Uint8Array): Promise<boolean> {
    const connection = this._client.get_connection()
    const budget = new FrameBudget()
    let offset = 0

    while (offset < bytes.byteLength) {
      const status = this._poll()
      if (this._client.has_response()) return false
      if (status !== Status.STATUS_REQUESTING) {
        throw networkError('connection lost while sending the body')
      }
      const chunk = bytes.subarray(offset, offset + WRITE_CHUNK_SIZE)
      const result = connection.put_partial_data(toExactArrayBuffer(chunk))
      const error = Number(result.get(0))
      const sent = Number(result.get(1))
      if (error !== 0) {
        throw networkError(`connection lost while sending (error ${error})`)
      }
      offset += sent
      if (sent === 0) await budget.yieldNow()
      else await budget.yieldIfSpent()
    }
    return true
  }
}

function toExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const { buffer, byteOffset, byteLength } = bytes
  return byteOffset === 0 && byteLength === buffer.byteLength
    ? (buffer as ArrayBuffer)
    : (buffer.slice(byteOffset, byteOffset + byteLength) as ArrayBuffer)
}

// ---------------------------------------------------------------------------
// Local schemes
// ---------------------------------------------------------------------------

function fetchBlobUrl(url: GodotURL): GodotResponse {
  const blob = resolveObjectURL(url.href.replace(/#.*$/, ''))
  if (!blob) throw networkError('the blob URL does not exist')
  return new GodotResponse(blob, {
    statusText: 'OK',
    headers: {
      'content-length': String(blob.size),
      'content-type': blob.type,
    },
    url: url.href,
  })
}

function fetchDataUrl(url: GodotURL): GodotResponse {
  const match = /^data:([^,]*?)(;\s*base64)?\s*,([^]*)$/i.exec(
    url.href.replace(/#.*$/, ''),
  )
  if (!match) throw networkError('invalid data URL')
  const [, type, base64, data] = match
  const decoded = percentDecodeToBytes(data)
  let bytes: Uint8Array
  try {
    bytes = base64
      ? base64ToBytes(decodeUtf8(decoded).replace(/\s+/g, ''))
      : decoded
  } catch {
    throw networkError('invalid base64 in a data URL')
  }
  return new GodotResponse(bytes, {
    statusText: 'OK',
    headers: {
      'content-type': type.startsWith(';')
        ? `text/plain${type}`
        : type || 'text/plain;charset=US-ASCII',
    },
    url: url.href,
  })
}

// ---------------------------------------------------------------------------
// Core fetch implementation
// ---------------------------------------------------------------------------

/** Header fields that describe a body, dropped when a redirect drops it. */
const BODY_HEADERS = [
  'content-encoding',
  'content-language',
  'content-length',
  'content-location',
  'content-type',
]

/** `patch` stays as written in `Request`, but Godot has only `PATCH`. */
function toGodotMethod(method: string): number {
  const name = method.toUpperCase()
  if (!Object.prototype.hasOwnProperty.call(METHOD_MAP, name)) {
    throw new TypeError(`fetch: unsupported method ${method}`)
  }
  return METHOD_MAP[name]
}

function redirectDropsBody(status: number, method: string): boolean {
  if (status === 303) return method !== 'GET' && method !== 'HEAD'
  return (status === 301 || status === 302) && method === 'POST'
}

async function fetchInternal(request: GodotRequest): Promise<GodotResponse> {
  const signal = request.signal
  const headers = new GodotHeaders(request.headers)
  let url = new GodotURL(request.url)
  let method = request.method
  // A redirect must not reach these: a server has no access to local data.
  if (url.protocol === 'blob:') return fetchBlobUrl(url)
  if (url.protocol === 'data:') return fetchDataUrl(url)
  toGodotMethod(method)

  let body: Uint8Array | ReadableStream<Uint8Array> | null = null
  if (request._isStreamBody()) body = request.body
  else if (request.hasBody) body = await request.bytes()

  for (let redirects = 0; ; redirects++) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw networkError(`unsupported scheme ${url.protocol}`)
    }

    const exchange = new HttpExchange(url, signal)
    try {
      const sent = new GodotHeaders(headers)
      if (!sent.has('host')) sent.set('host', url.host)
      await exchange.connect()
      await exchange.send(toGodotMethod(method), sent, body)
      const head = await exchange.receiveHead()
      const location = head.headers.get('location')

      if (
        !isRedirectStatus(head.status) ||
        location === null ||
        request.redirect === 'manual'
      ) {
        return createResponse(exchange, head, {
          method,
          url: url.href.replace(/#.*$/, ''),
          redirected: redirects > 0,
        })
      }

      exchange.close()
      if (request.redirect === 'error') {
        throw networkError('redirect response with redirect mode "error"')
      }
      if (redirects >= MAX_REDIRECTS) throw networkError('too many redirects')

      const next = GodotURL.parse(location, url)
      if (!next) throw networkError(`invalid redirect location ${location}`)
      if (redirectDropsBody(head.status, method)) {
        method = 'GET'
        body = null
        BODY_HEADERS.forEach((name) => headers.delete(name))
      } else if (body !== null && !(body instanceof Uint8Array)) {
        // A stream cannot be read a second time.
        throw networkError('a stream body cannot follow a redirect')
      }
      if (next.origin !== url.origin) {
        // Credentials belong to the origin that the caller named.
        headers.delete('authorization')
        headers.delete('cookie')
        headers.delete('host')
      }
      url = next
    } catch (error) {
      exchange.close()
      throw error
    }
  }
}

function createResponse(
  exchange: HttpExchange,
  head: { status: number; headers: GodotHeaders },
  init: { method: string; url: string; redirected: boolean },
): GodotResponse {
  const hasBody = init.method !== 'HEAD' && !isNullBodyStatus(head.status)
  let response: GodotResponse | null = null
  const body = hasBody
    ? exchange.createBody(head.headers, () => response?._markUsed())
    : null
  if (!hasBody) exchange.close()

  response = new GodotResponse(body, {
    status: head.status,
    statusText: STATUS_TEXT[head.status] ?? '',
    headers: head.headers,
    url: init.url,
    redirected: init.redirected,
  })._withType('basic')
  return response
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * `fetch()` implementation for the Godot JavaScript Runtime.
 *
 * Built on Godot's `HTTPClient` — works without adding nodes to the
 * scene tree. It resolves when the response headers arrive; `response.body`
 * streams the rest.
 *
 * Usage:
 *   import { fetch } from '@vue-godot/browser'
 *   const res = await fetch('https://api.example.com/data')
 *   const json = await res.json()
 */
export async function fetch(
  input: GodotRequestInput,
  init?: GodotFetchInit,
): Promise<GodotResponse> {
  const request = new GodotRequest(input, init)
  request.signal?.throwIfAborted()
  return abortable(request.signal, fetchInternal(request))
}
