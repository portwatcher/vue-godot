import {
  fireEvent,
  GodotBlob,
  GodotEvent,
  GodotMessageEvent,
  GodotTextEncoder,
} from '@vue-godot/browser'
import { invalidState } from './errors.js'
import { TypedEventTarget, type EventHandler } from './events.js'

export interface GodotRTCDataChannelInit {
  ordered?: boolean
  maxPacketLifeTime?: number
  maxRetransmits?: number
  protocol?: string
  /** Both sides open the channel themselves, with the same `id`. */
  negotiated?: boolean
  id?: number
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

const encoder = new GodotTextEncoder()

export const encodeText = (text: string): Uint8Array => encoder.encode(text)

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
  private buffered = 0

  /** @internal Made by `createDataChannel()`, or by the other side. */
  constructor(
    private readonly owner: ChannelOwner,
    /** @internal */
    readonly _key: number,
    label: string,
    init: GodotRTCDataChannelInit,
  ) {
    super()
    this.label = label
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

  /** @internal */
  _open(stream: number): void {
    this.stream = stream
    if (this.state !== 'connecting') return
    this.state = 'open'
    fireEvent(this, new GodotEvent('open'))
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
    // Messages that were on their way when this side closed the channel still arrive.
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

  /** @internal `announced`: the other side closed the channel, and there is an event for that. */
  _close(announced: boolean): void {
    if (this.state === 'closed') return
    if (announced && this.state === 'open') {
      this.state = 'closing'
      fireEvent(this, new GodotEvent('closing'))
    }
    this.state = 'closed'
    fireEvent(this, new GodotEvent('close'))
  }

  get [Symbol.toStringTag](): string {
    return 'RTCDataChannel'
  }
}
