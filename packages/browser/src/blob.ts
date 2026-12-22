// ---------------------------------------------------------------------------
// Minimal Blob implementation for the Godot JavaScript Runtime
// ---------------------------------------------------------------------------

import { GodotTextDecoder, GodotTextEncoder, toUint8Array } from './encoding.js'
import { ReadableStream } from './streams.js'
import { concatBytes } from './utf8.js'

export type GodotBlobPart = ArrayBuffer | ArrayBufferView | string | GodotBlob

// Large enough to keep the per-chunk cost low, small enough to stay responsive.
const STREAM_CHUNK_SIZE = 256 * 1024

/**
 * A simplified `Blob` implementation backed by an ArrayBuffer.
 */
export class GodotBlob {
  private _buffer: ArrayBuffer
  private _type: string

  constructor(parts?: Iterable<GodotBlobPart>, options?: { type?: string }) {
    const type = String(options?.type ?? '')
    // A line break in the type would add headers to a multipart body.
    this._type = /[^\x20-\x7e]/.test(type) ? '' : type
    const encoder = new GodotTextEncoder()
    this._buffer = concatBytes(
      Array.from(parts ?? [], (part) => {
        if (part instanceof GodotBlob) return new Uint8Array(part._buffer)
        if (part instanceof ArrayBuffer || ArrayBuffer.isView(part)) {
          return toUint8Array(part)
        }
        return encoder.encode(String(part))
      }),
    )
  }

  get size(): number {
    return this._buffer.byteLength
  }

  get type(): string {
    return this._type
  }

  get [Symbol.toStringTag](): string {
    return 'Blob'
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    return this._buffer.slice(0)
  }

  async bytes(): Promise<Uint8Array> {
    return new Uint8Array(await this.arrayBuffer())
  }

  async text(): Promise<string> {
    return new GodotTextDecoder().decode(this._buffer)
  }

  stream(): ReadableStream<Uint8Array> {
    const buffer = this._buffer
    let offset = 0
    return new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (offset < buffer.byteLength) {
            const end = Math.min(offset + STREAM_CHUNK_SIZE, buffer.byteLength)
            controller.enqueue(new Uint8Array(buffer.slice(offset, end)))
            offset = end
          }
          if (offset >= buffer.byteLength) controller.close()
        },
      },
      { highWaterMark: 0 },
    )
  }

  slice(start?: number, end?: number, contentType?: string): GodotBlob {
    const buf = this._buffer.slice(start ?? 0, end ?? this._buffer.byteLength)
    return GodotBlob._fromBuffer(buf, contentType ?? '')
  }

  /** @internal The content without a copy; do not change it. */
  _bytes(): Uint8Array {
    return new Uint8Array(this._buffer)
  }

  /** @internal Create a Blob wrapping an existing buffer. */
  static _fromBuffer(buffer: ArrayBuffer, type: string): GodotBlob {
    const blob = new GodotBlob([], { type })
    blob._buffer = buffer
    return blob
  }
}
