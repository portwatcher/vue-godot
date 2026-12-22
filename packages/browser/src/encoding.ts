// ---------------------------------------------------------------------------
// TextEncoder / TextDecoder polyfills for the Godot JavaScript Runtime
// ---------------------------------------------------------------------------
// Only UTF-8 is supported (matching the web platform's practical reality).
// ---------------------------------------------------------------------------

import { encodeUtf8, Utf8Decoder } from './utf8.js'

interface NativeTextEncoderLike {
  encode(input?: string): Uint8Array
}

type NativeTextEncoderConstructor = new () => NativeTextEncoderLike

/** UTF-8 `TextEncoder`. */
export class GodotTextEncoder {
  readonly encoding = 'utf-8'

  encode(input: string = ''): Uint8Array {
    // Fast path when the host already provides a native encoder.
    const g: Record<string, unknown> = globalThis
    const TextEncoderCtor = g['TextEncoder']
    if (
      typeof TextEncoderCtor === 'function' &&
      TextEncoderCtor !== GodotTextEncoder
    ) {
      return new (TextEncoderCtor as NativeTextEncoderConstructor)().encode(
        input,
      )
    }
    return encodeUtf8(String(input))
  }

  encodeInto(
    source: string,
    destination: Uint8Array,
  ): { read: number; written: number } {
    let read = 0
    let written = 0
    for (const char of source) {
      const bytes = encodeUtf8(char)
      if (written + bytes.length > destination.length) break
      destination.set(bytes, written)
      written += bytes.length
      read += char.length
    }
    return { read, written }
  }
}

const UTF8_LABELS = new Set([
  'unicode-1-1-utf-8',
  'unicode11utf8',
  'unicode20utf8',
  'utf-8',
  'utf8',
  'x-unicode20utf8',
])

/** View any `BufferSource` as bytes without a copy. */
export function toUint8Array(input: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (input instanceof Uint8Array) return input
  return ArrayBuffer.isView(input)
    ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
    : new Uint8Array(input)
}

/** UTF-8 `TextDecoder` with `stream`, `fatal`, and `ignoreBOM`. */
export class GodotTextDecoder {
  readonly encoding = 'utf-8'
  readonly fatal: boolean
  readonly ignoreBOM: boolean

  private _decoder: Utf8Decoder | null = null
  private _bomSeen = false

  constructor(
    label: string = 'utf-8',
    options?: { fatal?: boolean; ignoreBOM?: boolean },
  ) {
    if (!UTF8_LABELS.has(String(label).trim().toLowerCase())) {
      throw new RangeError(`TextDecoder: unsupported encoding "${label}".`)
    }
    this.fatal = options?.fatal ?? false
    this.ignoreBOM = options?.ignoreBOM ?? false
  }

  decode(
    input?: ArrayBuffer | ArrayBufferView,
    options?: { stream?: boolean },
  ): string {
    const stream = options?.stream ?? false
    const decoder = (this._decoder ??= new Utf8Decoder(this.fatal))
    let text: string
    try {
      text = decoder.decode(
        input ? toUint8Array(input) : new Uint8Array(0),
        !stream,
      )
    } catch (error) {
      this._decoder = null
      this._bomSeen = false
      throw error
    }

    if (!this._bomSeen && text !== '') {
      this._bomSeen = true
      if (!this.ignoreBOM && text.charCodeAt(0) === 0xfeff) text = text.slice(1)
    }
    if (!stream) {
      this._decoder = null
      this._bomSeen = false
    }
    return text
  }
}
