// ---------------------------------------------------------------------------
// MessageChannel, MessagePort and BroadcastChannel for the Godot JavaScript
// Runtime
// ---------------------------------------------------------------------------
// An app has one JavaScript context, so every message stays in it. A message is
// a structured clone, and it arrives in a later task, as in a browser.
// ---------------------------------------------------------------------------

import { createDOMException } from './dom-exception.js'
import { GodotEventTarget, reportListenerError } from './event-target.js'
import { GodotMessageEvent } from './message-event.js'
import {
  structuredClone,
  type GodotStructuredSerializeOptions,
} from './structured-clone.js'
import { setTimeout } from './timing.js'

export type GodotMessageHandler = (event: GodotMessageEvent<unknown>) => void

/** Calls `onmessage` and the listeners. */
abstract class MessageTarget extends GodotEventTarget {
  protected _handler: GodotMessageHandler | null = null
  /** Never called: a message that cannot be cloned fails in `postMessage()`. */
  onmessageerror: GodotMessageHandler | null = null

  get onmessage(): GodotMessageHandler | null {
    return this._handler
  }
  set onmessage(handler: GodotMessageHandler | null) {
    this._handler = typeof handler === 'function' ? handler : null
  }

  protected _emit(data: unknown): void {
    const event = new GodotMessageEvent<unknown>('message', { data })
    event.target = this
    event.currentTarget = this
    try {
      this._handler?.call(this, event)
    } catch (error) {
      reportListenerError(error)
    }
    if (!event._stopImmediate) this.dispatchEvent(event)
  }
}

/** One end of a `MessageChannel`. Messages wait until the port is started. */
export class GodotMessagePort extends MessageTarget {
  private _other: GodotMessagePort | null = null
  private _waiting: unknown[] = []
  private _started = false

  /** @internal */
  static _connect(a: GodotMessagePort, b: GodotMessagePort): void {
    a._other = b
    b._other = a
  }

  /** As in a browser, setting `onmessage` starts the port. */
  override get onmessage(): GodotMessageHandler | null {
    return super.onmessage
  }
  override set onmessage(handler: GodotMessageHandler | null) {
    super.onmessage = handler
    this.start()
  }

  postMessage(
    message: unknown,
    options?: readonly ArrayBuffer[] | GodotStructuredSerializeOptions,
  ): void {
    const transfer = Array.isArray(options)
      ? { transfer: options as readonly ArrayBuffer[] }
      : (options as GodotStructuredSerializeOptions | undefined)
    // A message to a closed port is cloned too, so that it fails the same way.
    const data = structuredClone(message, transfer)
    this._other?._receive(data)
  }

  start(): void {
    if (this._started) return
    this._started = true
    for (const _ of this._waiting) this._schedule()
  }

  close(): void {
    // Messages that are already on their way to the other port still arrive.
    if (this._other) this._other._other = null
    this._other = null
    this._waiting = []
    this._started = false
  }

  private _receive(data: unknown): void {
    this._waiting.push(data)
    if (this._started) this._schedule()
  }

  private _schedule(): void {
    setTimeout(() => {
      if (this._waiting.length > 0) this._emit(this._waiting.shift())
    })
  }

  get [Symbol.toStringTag](): string {
    return 'MessagePort'
  }
}

/** Two connected ports. */
export class GodotMessageChannel {
  readonly port1 = new GodotMessagePort()
  readonly port2 = new GodotMessagePort()

  constructor() {
    GodotMessagePort._connect(this.port1, this.port2)
  }

  get [Symbol.toStringTag](): string {
    return 'MessageChannel'
  }
}

const channels = new Set<GodotBroadcastChannel>()

/** Sends messages to the other channels of the app that have the same name. */
export class GodotBroadcastChannel extends MessageTarget {
  readonly name: string
  private _closed = false

  constructor(name: string) {
    super()
    if (arguments.length === 0) {
      throw new TypeError('BroadcastChannel needs a name.')
    }
    this.name = String(name)
    channels.add(this)
  }

  postMessage(message: unknown): void {
    if (this._closed) {
      throw createDOMException(
        'The BroadcastChannel is closed.',
        'InvalidStateError',
      )
    }
    const data = structuredClone(message)
    for (const channel of channels) {
      if (channel === this || channel.name !== this.name) continue
      setTimeout(() => {
        if (!channel._closed) channel._emit(structuredClone(data))
      })
    }
  }

  close(): void {
    this._closed = true
    channels.delete(this)
  }

  get [Symbol.toStringTag](): string {
    return 'BroadcastChannel'
  }
}
