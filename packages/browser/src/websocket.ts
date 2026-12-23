// ---------------------------------------------------------------------------
// WebSocket polyfill for the Godot JavaScript Runtime
// ---------------------------------------------------------------------------
// Browser-shaped WebSocket wrapper backed by Godot's WebSocketPeer.
// ---------------------------------------------------------------------------

import { TLSOptions, WebSocketPeer } from 'godot'
import { GodotBlob } from './blob.js'
import { createDOMException } from './dom-exception.js'
import { toUint8Array } from './encoding.js'
import {
  GodotEvent,
  GodotEventTarget,
  reportListenerError,
} from './event-target.js'
import {
  clearInterval as clearGodotInterval,
  performance as godotPerformance,
  setInterval as setGodotInterval,
  setTimeout as setGodotTimeout,
} from './timing.js'
import { GodotURL } from './url.js'
import { decodeUtf8, encodeUtf8 } from './utf8.js'

export type GodotWebSocketBinaryType = 'arraybuffer' | 'blob'
export type GodotWebSocketData =
  | string
  | ArrayBuffer
  | ArrayBufferView
  | GodotBlob
export type GodotWebSocketEventHandler = (event: GodotEvent) => void
export type GodotWebSocketMessageEventHandler = (
  event: GodotMessageEvent,
) => void
export type GodotWebSocketCloseEventHandler = (event: GodotCloseEvent) => void

/** Settings that a browser does not have. */
export interface GodotWebSocketOptions {
  /**
   * The largest message to receive, in bytes: a whole number from 125 to
   * 16777215, which is the default. A larger message ends the connection with
   * code 1009. An open socket holds two to three times this much memory.
   */
  maxPayload?: number
}

const ReadyState = {
  CONNECTING: 0,
  OPEN: 1,
  CLOSING: 2,
  CLOSED: 3,
} as const

const GodotPeerState = {
  STATE_CONNECTING: 0,
  STATE_OPEN: 1,
  STATE_CLOSING: 2,
  STATE_CLOSED: 3,
} as const

const WriteMode = {
  WRITE_MODE_TEXT: 0,
  WRITE_MODE_BINARY: 1,
} as const

const POLL_INTERVAL_MS = 16
/**
 * How long one poll may go on to read messages, with the time of the app's
 * handlers: a quarter of a frame at 60 frames per second. It reads at least one
 * message, and the rest waits for the next poll.
 */
const READ_BUDGET_MS = 4
/** Godot refuses larger messages, and its default is only 64 KiB. */
const SEND_LIMIT = 16 * 1024 * 1024
/**
 * The default and the largest `maxPayload`. Godot allocates this much for a
 * message, and a ring buffer of the next larger power of two. For 16 MiB
 * exactly that would be 32 MiB.
 */
const RECEIVE_LIMIT = 16 * 1024 * 1024 - 1
/** Godot applies the limit to a ping or close frame too: up to 125 bytes. */
const MIN_RECEIVE_LIMIT = 125
const SEND_QUEUE_LENGTH = 65536
/** How long a server may take to answer the closing handshake. */
const CLOSE_TIMEOUT_MS = 3000
/** How long a message may take before `close()` gives up on it. */
const SEND_TIMEOUT_MS = 30_000
const MAX_REASON_BYTES = 123
/** RFC 6455 codes that never travel on the wire. */
const NO_STATUS = 1005
const ABNORMAL_CLOSURE = 1006

export class GodotMessageEvent extends GodotEvent {
  readonly data: string | ArrayBuffer | GodotBlob
  readonly origin: string
  readonly lastEventId = ''

  constructor(
    type: 'message',
    init: { data: string | ArrayBuffer | GodotBlob; origin?: string },
  ) {
    super(type)
    this.data = init.data
    this.origin = init.origin ?? ''
  }
}

export class GodotCloseEvent extends GodotEvent {
  readonly code: number
  readonly reason: string
  readonly wasClean: boolean

  constructor(
    type: 'close',
    init?: { code?: number; reason?: string; wasClean?: boolean },
  ) {
    super(type)
    this.code = init?.code ?? 0
    this.reason = init?.reason ?? ''
    this.wasClean = init?.wasClean ?? false
  }
}

function normalizeProtocols(protocols: string | readonly string[]): string[] {
  const list = typeof protocols === 'string' ? [protocols] : [...protocols]
  const isToken = (text: string) => /^[!#$%&'*+\-.^_`|~\dA-Za-z]+$/.test(text)
  if (new Set(list).size !== list.length || !list.every(isToken)) {
    throw createDOMException(
      `The subprotocol list '${list.join(', ')}' is invalid.`,
      'SyntaxError',
    )
  }
  return list
}

function normalizeMaxPayload(value: number = RECEIVE_LIMIT): number {
  if (
    !Number.isInteger(value) ||
    value < MIN_RECEIVE_LIMIT ||
    value > RECEIVE_LIMIT
  ) {
    throw new RangeError(
      `maxPayload must be a whole number from ${MIN_RECEIVE_LIMIT} to ${RECEIVE_LIMIT}, not ${value}.`,
    )
  }
  return value
}

function normalizeUrl(url: string | GodotURL): GodotURL {
  let parsed: GodotURL
  try {
    parsed = new GodotURL(String(url))
  } catch {
    throw createDOMException(`The URL '${url}' is invalid.`, 'SyntaxError')
  }
  if (parsed.protocol === 'http:') parsed.protocol = 'ws:'
  else if (parsed.protocol === 'https:') parsed.protocol = 'wss:'
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    throw createDOMException(
      `The URL's scheme must be 'ws:' or 'wss:', not '${parsed.protocol}'.`,
      'SyntaxError',
    )
  }
  if (parsed.href.includes('#')) {
    throw createDOMException(
      'The URL of a WebSocket must not have a fragment.',
      'SyntaxError',
    )
  }
  return parsed
}

export class GodotWebSocket extends GodotEventTarget {
  static readonly CONNECTING = ReadyState.CONNECTING
  static readonly OPEN = ReadyState.OPEN
  static readonly CLOSING = ReadyState.CLOSING
  static readonly CLOSED = ReadyState.CLOSED

  readonly CONNECTING = ReadyState.CONNECTING
  readonly OPEN = ReadyState.OPEN
  readonly CLOSING = ReadyState.CLOSING
  readonly CLOSED = ReadyState.CLOSED

  readonly url: string
  readonly extensions = ''

  binaryType: GodotWebSocketBinaryType = 'blob'
  onopen: GodotWebSocketEventHandler | null = null
  onmessage: GodotWebSocketMessageEventHandler | null = null
  onerror: GodotWebSocketEventHandler | null = null
  onclose: GodotWebSocketCloseEventHandler | null = null

  private _peer = new WebSocketPeer()
  private readonly _origin: string
  private _readyState: number = ReadyState.CONNECTING
  private _pollIntervalId: number | null = null
  private _closeDeadline = Infinity
  /** A close that waits until the messages before it are sent. */
  private _pendingClose: { code: number; reason: string } | null = null
  private _unsent = 0
  /** Messages that are read, but whose events are still to come. */
  private readonly _inbox: { body: ArrayBuffer; isText: boolean }[] = []
  /** The last poll used up its time, so messages may wait. */
  private _mayHaveMore = false
  private _inMessageHandler = false
  /** An error that is reported after the events of the inbox. */
  private _failure: string | null = null
  private _finished = false
  /** The protocol of the connection, once its peer is gone. */
  private _finalProtocol = ''

  constructor(
    url: string | GodotURL,
    protocols: string | readonly string[] = [],
    options: GodotWebSocketOptions = {},
  ) {
    super()
    const parsed = normalizeUrl(url)
    this.url = parsed.href
    this._origin = parsed.origin

    const names = normalizeProtocols(protocols)
    if (names.length > 0) this._peer.supported_protocols = names
    this._peer.inbound_buffer_size = normalizeMaxPayload(options.maxPayload)
    this._peer.outbound_buffer_size = SEND_LIMIT
    // Godot drops unread messages when it handles the close frame. It reads
    // nothing more while its queue is full, so with a queue of one message the
    // close frame waits until the last message is out.
    this._peer.max_queued_packets = 1

    const error = this._peer.connect_to_url(
      this.url,
      parsed.protocol === 'wss:' ? TLSOptions.client() : undefined,
    )
    if (error !== 0) {
      setGodotTimeout(() => this._fail(`connect_to_url failed (${error})`), 0)
      return
    }
    this._pollIntervalId = setGodotInterval(
      () => this._poll(),
      POLL_INTERVAL_MS,
    )
  }

  get readyState(): number {
    return this._readyState
  }

  get protocol(): string {
    if (this._readyState === ReadyState.CONNECTING) return ''
    return this._finished
      ? this._finalProtocol
      : this._peer.get_selected_protocol()
  }

  get bufferedAmount(): number {
    return this._readyState === ReadyState.OPEN ||
      this._readyState === ReadyState.CLOSING
      ? Number(this._peer.get_current_outbound_buffered_amount())
      : 0
  }

  close(code?: number, reason = ''): void {
    if (
      code !== undefined &&
      code !== 1000 &&
      !(code >= 3000 && code <= 4999)
    ) {
      throw createDOMException(
        `The close code must be 1000 or between 3000 and 4999, not ${code}.`,
        'InvalidAccessError',
      )
    }
    if (encodeUtf8(reason).byteLength > MAX_REASON_BYTES) {
      throw createDOMException(
        `The close reason must not be longer than ${MAX_REASON_BYTES} bytes.`,
        'SyntaxError',
      )
    }
    if (this._readyState >= ReadyState.CLOSING) return

    const wasConnecting = this._readyState === ReadyState.CONNECTING
    this._readyState = ReadyState.CLOSING
    if (wasConnecting) {
      // There is no connection yet, so there is no closing handshake.
      setGodotTimeout(
        () => this._fail('closed before the connection was established'),
        0,
      )
      return
    }
    this._pendingClose = { code: code ?? 1000, reason }
    this._continueClose()
  }

  send(data: GodotWebSocketData): void {
    if (this._readyState === ReadyState.CONNECTING) {
      throw createDOMException(
        'The WebSocket is still connecting.',
        'InvalidStateError',
      )
    }
    if (this._readyState !== ReadyState.OPEN) return
    if (this._mayHaveMore || this._inMessageHandler) {
      // When a write fails, Godot drops everything that is still unread.
      while (this._receive());
      // The end of the connection was behind the messages.
      if (this._peer.get_ready_state() !== GodotPeerState.STATE_OPEN) return
    }

    let error: number
    if (data instanceof GodotBlob) {
      error = this._sendBinary(data._bytes())
    } else if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
      error = this._sendBinary(toUint8Array(data))
    } else {
      error = this._peer.send_text(String(data))
    }
    if (error === 0) return
    const message = `send failed (${error})`
    if (this._inbox.length === 0) this._fail(message)
    else {
      // The messages that came before the failure still give their events.
      this._readyState = ReadyState.CLOSING
      this._failure = message
      this._peer.close(-1)
    }
  }

  /** Start the closing handshake as soon as nothing is left to send or read. */
  private _continueClose(): void {
    if (!this._pendingClose) return
    const unsent = this.bufferedAmount
    if (unsent > 0) {
      // Godot counts a message until its last byte is out, so the amount can
      // stay the same for a while on a slow connection.
      if (unsent !== this._unsent) {
        this._unsent = unsent
        this._closeDeadline = Date.now() + SEND_TIMEOUT_MS
      }
      return
    }
    if (this._mayHaveMore) {
      // Godot gives no more messages once the handshake has started.
      this._closeDeadline = Math.min(
        this._closeDeadline,
        Date.now() + SEND_TIMEOUT_MS,
      )
      return
    }
    const { code, reason } = this._pendingClose
    this._pendingClose = null
    this._closeDeadline = Date.now() + CLOSE_TIMEOUT_MS
    this._peer.close(code, reason)
  }

  private _sendBinary(data: Uint8Array): number {
    return this._peer.send(data, WriteMode.WRITE_MODE_BINARY)
  }

  private _poll(): void {
    if (this._readyState === ReadyState.CLOSED) return
    const readUntil = godotPerformance.now() + READ_BUDGET_MS
    this._receive()

    let state = this._peer.get_ready_state()
    if (
      state === GodotPeerState.STATE_OPEN &&
      this._readyState === ReadyState.CONNECTING
    ) {
      this._readyState = ReadyState.OPEN
      // The size of the receive queue is fixed now; this one is for sending.
      this._peer.max_queued_packets = SEND_QUEUE_LENGTH
      this._emit(this.onopen, new GodotEvent('open'))
    }
    this._mayHaveMore = false
    // A handler can end the connection, for example when its send() fails.
    while (!this._finished && this._inbox.length > 0) {
      this._emitMessage()
      this._mayHaveMore = godotPerformance.now() >= readUntil
      if (this._mayHaveMore) break
      if (this._inbox.length === 0) this._receive()
    }
    if (this._finished) return
    state = this._peer.get_ready_state()
    if (state === GodotPeerState.STATE_OPEN) this._continueClose()
    else if (this._inbox.length === 0) {
      if (this._failure !== null) this._fail(this._failure)
      else if (state === GodotPeerState.STATE_CLOSED) this._handleClosed()
      else if (this._readyState === ReadyState.OPEN) {
        this._readyState = ReadyState.CLOSING
        this._closeDeadline = Date.now() + CLOSE_TIMEOUT_MS
      }
    }
    // A dead connection never answers, for example after the device slept.
    if (Date.now() > this._closeDeadline) {
      this._finish(ABNORMAL_CLOSURE, '', false)
    }
  }

  /**
   * Read at most one message. It never stays in the peer, which drops it when a
   * later poll() finds a broken connection.
   */
  private _receive(): boolean {
    this._peer.poll()
    if (this._peer.get_available_packet_count() === 0) return false
    const body = this._peer.get_packet().to_array_buffer()
    this._inbox.push({ body, isText: this._peer.was_string_packet() })
    return true
  }

  private _emitMessage(): void {
    const message = this._inbox.shift()
    if (!message) return
    const { body, isText } = message
    const data = isText
      ? decodeUtf8(new Uint8Array(body))
      : this.binaryType === 'arraybuffer'
        ? body
        : GodotBlob._fromBuffer(body, '')
    this._inMessageHandler = true
    this._emit(
      this.onmessage,
      new GodotMessageEvent('message', { data, origin: this._origin }),
    )
    this._inMessageHandler = false
  }

  private _handleClosed(): void {
    if (this._readyState === ReadyState.CONNECTING) {
      this._fail('the connection could not be established')
      return
    }
    const code = Number(this._peer.get_close_code())
    // Godot reports -1 without a closing handshake, and 0 or 1005 without a code.
    if (code === -1) this._finish(ABNORMAL_CLOSURE, '', false)
    else this._finish(code || NO_STATUS, this._peer.get_close_reason(), true)
  }

  private _fail(message: string): void {
    if (this._readyState === ReadyState.CLOSED) return
    this._readyState = ReadyState.CLOSED
    this._emit(this.onerror, new GodotEvent('error'))
    this._finish(ABNORMAL_CLOSURE, message, false)
  }

  private _finish(code: number, reason: string, wasClean: boolean): void {
    if (this._finished) return
    this._finished = true
    if (this._pollIntervalId !== null) clearGodotInterval(this._pollIntervalId)
    this._pollIntervalId = null
    this._closeDeadline = Infinity
    this._readyState = ReadyState.CLOSED
    // A negative code drops the connection without a closing handshake.
    if (!wasClean) this._peer.close(-1)
    // A closed peer keeps the memory of its receive buffer (16 MB by default),
    // and the app can hold a closed socket for a long time.
    this._finalProtocol = this._peer.get_selected_protocol()
    this._peer = new WebSocketPeer()
    this._emit(
      this.onclose,
      new GodotCloseEvent('close', { code, reason, wasClean }),
    )
  }

  /** An exception in app code must not break the connection. */
  private _emit<E extends GodotEvent>(
    handler: ((event: E) => void) | null,
    event: E,
  ): void {
    event.target = this
    event.currentTarget = this
    try {
      handler?.call(this, event)
    } catch (error) {
      reportListenerError(error)
    }
    this.dispatchEvent(event)
  }
}
