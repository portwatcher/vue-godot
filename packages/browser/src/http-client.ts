// ---------------------------------------------------------------------------
// HTTP over Godot's HTTPClient, on the main thread
// ---------------------------------------------------------------------------
// For a body that is a stream, for the Web, where Godot has no sockets, and for
// a runtime without `GodotJavaScriptHttp` (see http-worker.ts).
//
// The HTTPClient needs manual polling via poll(). The loops below yield to the
// engine between polls, so network I/O never blocks a frame for long. The body
// reads from the connection only when somebody reads from the stream.
// ---------------------------------------------------------------------------

import { HTTPClient, StreamPeerTLS, TLSOptions } from 'godot'
import { packedStringArrayToStrings } from '@vue-godot/device'
import type { GodotAbortSignal } from './abort.js'
import { checkBodyChunk } from './body.js'
import { GodotTextEncoder } from './encoding.js'
import { GodotHeaders } from './headers.js'
import {
  abortable,
  networkError,
  type HttpExchange,
  type ResponseHead,
} from './http-exchange.js'
import { ReadableStream } from './streams.js'
import { asyncDelay } from './timing.js'
import type { GodotURL } from './url.js'
import { concatBytes } from './utf8.js'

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

/**
 * `HTTPClient` sends a whole body itself, but only one socket write per poll:
 * at most 16 KB per frame over TLS. Larger bodies go to the connection here.
 */
const DIRECT_WRITE_THRESHOLD = 16 * 1024
const WRITE_CHUNK_SIZE = 64 * 1024

/**
 * After the handshake a server of TLS 1.3 sends tickets, mostly one or two. They
 * are an error when Godot reads the response, but a poll of the stream takes one.
 */
const MAX_TICKETS = 4

/** Longest time that a transfer loop runs before it yields to the engine. */
const FRAME_BUDGET_MS = 6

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

export class ClientExchange implements HttpExchange {
  private readonly _client = new HTTPClient()
  private _closed = false
  private _head: ResponseHead | null = null

  constructor(
    private readonly _url: GodotURL,
    private readonly _signal: GodotAbortSignal | undefined,
  ) {}

  close(): void {
    if (this._closed) return
    this._closed = true
    this._client.close()
  }

  async start(
    method: number,
    headers: GodotHeaders,
    body: Uint8Array | ReadableStream<Uint8Array> | null,
  ): Promise<ResponseHead> {
    await this._connect()
    await this._send(method, headers, body)
    return (this._head = await this._receiveHead())
  }

  private async _connect(): Promise<void> {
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

  private async _send(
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
    this._pollConnected() // Writes the request head.

    if (body instanceof Uint8Array) {
      await this._write(body)
    } else {
      await this._writeChunked(body)
    }
  }

  private async _receiveHead(): Promise<ResponseHead> {
    while (!this._client.has_response()) {
      const status = this._pollConnected()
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

  takeBody(onRead: () => void): ReadableStream<Uint8Array> {
    const signal = this._signal
    const headers = this._head?.headers
    const contentLength = headers?.get('content-length') ?? null
    const chunked = /chunked/i.test(headers?.get('transfer-encoding') ?? '')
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

  private _pollConnected(): number {
    const stream = this._client.get_connection()
    if (stream instanceof StreamPeerTLS) {
      for (let count = 0; count < MAX_TICKETS; count++) stream.poll()
    }
    return this._poll()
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
      const status = this._pollConnected()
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
