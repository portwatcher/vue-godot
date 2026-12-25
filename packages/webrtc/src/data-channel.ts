import {
  fireEvent,
  GodotBlob,
  GodotEvent,
  GodotMessageEvent,
} from '@vue-godot/browser'
import { invalidState } from './errors.js'
import { TypedEventTarget, type EventHandler } from './events.js'
import { encodeText, readUnicode } from './text.js'

export interface GodotRTCDataChannelInit {
  ordered?: boolean
  maxPacketLifeTime?: number
  maxRetransmits?: number
  protocol?: string
  /** Both sides open the channel themselves, with the same `id`. */
  negotiated?: boolean
  id?: number
}

/** For the label and the protocol of a channel, which share its first packet. */
const MAX_NAME_BYTES = 1488
/** The native part needs the numbers after this one. A browser has 65534. */
const LAST_STREAM = 64511

/** `[EnforceRange] unsigned short` of Web IDL. */
function readShort(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined
  const number = Math.trunc(Number(value))
  if (!(number >= 0 && number <= 65535)) {
    throw new TypeError(`${name} is a number from 0 to 65535, not ${String(value)}.`)
  }
  // Not the -0 of a small negative number.
  return number + 0
}

/** The options as a browser reads them. */
export function readChannelOptions(
  name: unknown,
  init: GodotRTCDataChannelInit,
): GodotRTCDataChannelInit & { label: string; protocol: string } {
  const id = readShort(init.id, 'id')
  const maxPacketLifeTime = readShort(init.maxPacketLifeTime, 'maxPacketLifeTime')
  const maxRetransmits = readShort(init.maxRetransmits, 'maxRetransmits')
  const label = readUnicode(name)
  const protocol = init.protocol === undefined ? '' : readUnicode(init.protocol)
  if (encodeText(label + protocol).length > MAX_NAME_BYTES) {
    throw new TypeError(
      `The label and the protocol of a channel have ${MAX_NAME_BYTES} bytes together.`,
    )
  }
  if (maxPacketLifeTime !== undefined && maxRetransmits !== undefined) {
    throw new TypeError('Set maxPacketLifeTime or maxRetransmits, not both.')
  }
  const negotiated = Boolean(init.negotiated)
  if (negotiated && (id === undefined || id > LAST_STREAM)) {
    throw new TypeError(`A negotiated channel needs an id from 0 to ${LAST_STREAM}.`)
  }
  return {
    label,
    protocol,
    ordered: init.ordered === undefined || Boolean(init.ordered),
    maxPacketLifeTime,
    maxRetransmits,
    negotiated,
    // The two sides find the number of any other channel themselves.
    id: negotiated ? id : undefined,
  }
}

export type GodotRTCDataChannelState =
  | 'connecting'
  | 'open'
  | 'closing'
  | 'closed'

/** What a channel needs from its connection. */
export interface ChannelOwner {
  readonly maxMessageSize: number
  send(key: number, binary: boolean, data: Uint8Array): void
  close(key: number): void
}

function toBytes(data: ArrayBuffer | ArrayBufferView | GodotBlob): Uint8Array {
  if (data instanceof GodotBlob) return data._bytes()
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  }
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  throw new TypeError('A data channel sends text, a Blob, an ArrayBuffer or a view of one.')
}

export class GodotRTCDataChannel extends TypedEventTarget<{
  open: GodotEvent
  close: GodotEvent
  closing: GodotEvent
  error: GodotEvent
  bufferedamountlow: GodotEvent
  message: GodotMessageEvent
}> {
  readonly label: string
  readonly ordered: boolean
  readonly maxPacketLifeTime: number | null
  readonly maxRetransmits: number | null
  readonly protocol: string
  readonly negotiated: boolean
  bufferedAmountLowThreshold = 0

  onopen: EventHandler = null
  onclose: EventHandler = null
  onclosing: EventHandler = null
  /** Never called: an error ends the channel with `close`. */
  onerror: EventHandler = null
  onbufferedamountlow: EventHandler = null
  onmessage: EventHandler<GodotMessageEvent> = null

  private binary: 'arraybuffer' | 'blob' = 'arraybuffer'
  private stream: number | null
  private state: GodotRTCDataChannelState = 'connecting'
  private wasOpen = false
  private buffered = 0

  /** @internal Made by `createDataChannel()`, or by the other side. */
  constructor(
    private readonly owner: ChannelOwner,
    /** @internal */
    readonly _key: number,
    init: GodotRTCDataChannelInit & { label: string },
  ) {
    super()
    this.label = init.label
    this.ordered = init.ordered ?? true
    this.maxPacketLifeTime = init.maxPacketLifeTime ?? null
    this.maxRetransmits = init.maxRetransmits ?? null
    this.protocol = init.protocol ?? ''
    this.negotiated = init.negotiated ?? false
    this.stream = init.id ?? null
  }

  /** The number of the stream. Null until the channel is open. */
  get id(): number | null {
    return this.stream
  }

  get readyState(): GodotRTCDataChannelState {
    return this.state
  }

  /** The bytes that `send()` took and that are not on their way yet. */
  get bufferedAmount(): number {
    return this.buffered
  }

  get binaryType(): 'arraybuffer' | 'blob' {
    return this.binary
  }
  set binaryType(type: 'arraybuffer' | 'blob') {
    // An unknown value changes nothing, as in a browser.
    if (type === 'arraybuffer' || type === 'blob') this.binary = type
  }

  send(data: string | ArrayBuffer | ArrayBufferView | GodotBlob): void {
    if (this.state !== 'open') {
      throw invalidState(`The data channel is ${this.state}, not open.`)
    }
    const text = typeof data === 'string'
    const bytes = text ? encodeText(data) : toBytes(data)
    if (bytes.byteLength > this.owner.maxMessageSize) {
      throw new TypeError(
        `A message of ${bytes.byteLength} bytes is too large. The other side takes ${this.owner.maxMessageSize}.`,
      )
    }
    this.buffered += bytes.byteLength
    this.owner.send(this._key, !text, bytes)
  }

  /** What is in the buffer still goes out. */
  close(): void {
    if (this.state === 'closing' || this.state === 'closed') return
    this.state = 'closing'
    this.owner.close(this._key)
  }

  /** @internal No other channel can have the number, until this one has ended or if it never opened. */
  _uses(stream: number): boolean {
    return this.stream === stream && (this.wasOpen || this.state === 'connecting')
  }

  /** @internal It can send now. The event comes with `_open()`. */
  _start(stream: number): void {
    this.stream = stream
    this.wasOpen = true
    if (this.state === 'connecting') this.state = 'open'
  }

  /** @internal */
  _open(stream: number): void {
    this._start(stream)
    if (this.state === 'open') fireEvent(this, new GodotEvent('open'))
  }

  /** @internal */
  _sent(bytes: number): void {
    const before = this.buffered
    this.buffered -= bytes
    const threshold = this.bufferedAmountLowThreshold
    if (before > threshold && this.buffered <= threshold) {
      fireEvent(this, new GodotEvent('bufferedamountlow'))
    }
  }

  /** @internal */
  _receive(data: string | Uint8Array<ArrayBuffer>): void {
    // Messages that were on their way when this side closed the channel still arrive, as in Chrome. The standard drops them.
    if (this.state !== 'open' && this.state !== 'closing') return
    fireEvent(
      this,
      new GodotMessageEvent('message', {
        data:
          typeof data === 'string'
            ? data
            : this.binary === 'blob'
              ? new GodotBlob([data])
              : data.buffer,
      }),
    )
  }

  /** @internal The other side closed the channel, or the closing of this side is over. */
  _close(): void {
    if (this.state === 'open') {
      this.state = 'closing'
      fireEvent(this, new GodotEvent('closing'))
    }
    this._end()
    fireEvent(this, new GodotEvent('close'))
  }

  /** @internal The connection is closed. */
  _end(): void {
    this.state = 'closed'
  }

  get [Symbol.toStringTag](): string {
    return 'RTCDataChannel'
  }
}
