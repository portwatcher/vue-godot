// ---------------------------------------------------------------------------
// Web Streams: the maintained `web-streams-polyfill` reference implementation
// plus the text streams that it leaves to the host
// ---------------------------------------------------------------------------

import {
  ByteLengthQueuingStrategy,
  CountQueuingStrategy,
  ReadableStream,
  TransformStream,
  WritableStream,
} from 'web-streams-polyfill'
import { GodotTextDecoder, GodotTextEncoder } from './encoding.js'

export {
  ByteLengthQueuingStrategy,
  CountQueuingStrategy,
  ReadableStream,
  TransformStream,
  WritableStream,
}

export class GodotTextDecoderStream {
  readonly encoding: string
  readonly fatal: boolean
  readonly ignoreBOM: boolean
  readonly readable: ReadableStream<string>
  readonly writable: WritableStream<ArrayBuffer | ArrayBufferView>

  constructor(
    label = 'utf-8',
    options?: { fatal?: boolean; ignoreBOM?: boolean },
  ) {
    const decoder = new GodotTextDecoder(label, options)
    const transform = new TransformStream<
      ArrayBuffer | ArrayBufferView,
      string
    >({
      transform(chunk, controller) {
        const text = decoder.decode(chunk, { stream: true })
        if (text !== '') controller.enqueue(text)
      },
      flush(controller) {
        const text = decoder.decode()
        if (text !== '') controller.enqueue(text)
      },
    })
    this.encoding = decoder.encoding
    this.fatal = decoder.fatal
    this.ignoreBOM = decoder.ignoreBOM
    this.readable = transform.readable
    this.writable = transform.writable
  }
}

export class GodotTextEncoderStream {
  readonly encoding = 'utf-8'
  readonly readable: ReadableStream<Uint8Array>
  readonly writable: WritableStream<string>

  constructor() {
    const encoder = new GodotTextEncoder()
    // A surrogate pair can arrive in two chunks.
    let pending = ''
    const transform = new TransformStream<string, Uint8Array>({
      transform(chunk, controller) {
        let text = pending + String(chunk)
        const last = text.charCodeAt(text.length - 1)
        pending = last >= 0xd800 && last <= 0xdbff ? text.slice(-1) : ''
        if (pending !== '') text = text.slice(0, -1)
        if (text !== '') controller.enqueue(encoder.encode(text))
      },
      flush(controller) {
        if (pending !== '') controller.enqueue(encoder.encode(pending))
      },
    })
    this.readable = transform.readable
    this.writable = transform.writable
  }
}

/** True for this package's streams and for a host's own `ReadableStream`. */
export function isReadableStream(
  value: unknown,
): value is ReadableStream<Uint8Array> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { getReader?: unknown }).getReader === 'function'
  )
}
