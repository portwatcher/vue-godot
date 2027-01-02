// ---------------------------------------------------------------------------
// UTF-8 primitives shared by TextEncoder/TextDecoder, URL, and form encoding
// ---------------------------------------------------------------------------

// `String.fromCharCode.apply` is far cheaper in an interpreter than string
// concatenation per character, but the argument count must stay bounded.
const CHUNK_SIZE = 4096

/** Encode a JS string as UTF-8. Lone surrogates become U+FFFD. */
export function encodeUtf8(input: string): Uint8Array {
  const length = input.length
  // Three bytes per UTF-16 code unit is the worst case.
  const bytes = new Uint8Array(length * 3)
  let offset = 0

  for (let i = 0; i < length; i++) {
    let code = input.charCodeAt(i)

    if (code < 0x80) {
      bytes[offset++] = code
      continue
    }

    if (code >= 0xd800 && code <= 0xdfff) {
      const low = i + 1 < length ? input.charCodeAt(i + 1) : 0
      if (code <= 0xdbff && low >= 0xdc00 && low <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (low - 0xdc00) + 0x10000
        i++
      } else {
        code = 0xfffd
      }
    }

    if (code < 0x800) {
      bytes[offset++] = 0xc0 | (code >> 6)
    } else {
      if (code < 0x10000) {
        bytes[offset++] = 0xe0 | (code >> 12)
      } else {
        bytes[offset++] = 0xf0 | (code >> 18)
        bytes[offset++] = 0x80 | ((code >> 12) & 0x3f)
      }
      bytes[offset++] = 0x80 | ((code >> 6) & 0x3f)
    }
    bytes[offset++] = 0x80 | (code & 0x3f)
  }

  return bytes.slice(0, offset)
}

// eslint-disable-next-line no-control-regex
const NON_ASCII = /[^\0-\x7f]/

/** Of godot-js-runtime: the text of valid UTF-8, or `null`. Older ones do not have it. */
const decodeNatively = (globalThis as Record<symbol, unknown>)[
  Symbol.for('godot-js-runtime.decodeUtf8')
] as ((bytes: Uint8Array) => string | null) | undefined

/** Move `end` back so that it does not split a multi-byte sequence. */
function sequenceBoundary(bytes: Uint8Array, end: number): number {
  let lead = end - 1
  while (lead >= 0 && end - lead < 4 && (bytes[lead] & 0xc0) === 0x80) lead--
  if (lead < 0) return end
  const byte = bytes[lead]
  const size = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1
  return lead + size > end ? lead : end
}

/** Decode a chunk natively, or return `null` when it is not valid UTF-8. */
function decodeValidChunk(chunk: Uint8Array): string | null {
  const binary = String.fromCharCode.apply(null, chunk as unknown as number[])
  if (!NON_ASCII.test(binary)) return binary
  try {
    return decodeURIComponent(escape(binary))
  } catch {
    return null
  }
}

/**
 * Incremental UTF-8 decoder that follows the WHATWG Encoding algorithm:
 * a truncated or invalid sequence yields one U+FFFD per maximal subpart.
 */
export class Utf8Decoder {
  private _codePoint = 0
  private _needed = 0
  private _seen = 0
  private _lower = 0x80
  private _upper = 0xbf

  constructor(private readonly _fatal = false) {}

  /** Decode `bytes`. With `flush`, an unfinished sequence is an error. */
  decode(bytes: Uint8Array, flush: boolean): string {
    const whole = this._needed === 0 ? decodeNatively?.(bytes) : null
    if (typeof whole === 'string') return whole

    let output = ''
    let units: number[] = []
    const length = bytes.length
    let start = 0

    // Valid chunks go through the engine's native string functions, which is
    // much faster in an interpreter than the loop below.
    while (this._needed === 0 && length - start > 0) {
      const end = sequenceBoundary(bytes, Math.min(length, start + CHUNK_SIZE))
      if (end <= start) break
      const chunk = decodeValidChunk(bytes.subarray(start, end))
      if (chunk === null) break
      output += chunk
      start = end
    }

    for (let i = start; i < length; i++) {
      const byte = bytes[i]

      if (this._needed === 0) {
        if (byte < 0x80) {
          units.push(byte)
        } else if (byte >= 0xc2 && byte <= 0xdf) {
          this._needed = 1
          this._codePoint = byte & 0x1f
        } else if (byte >= 0xe0 && byte <= 0xef) {
          if (byte === 0xe0) this._lower = 0xa0
          if (byte === 0xed) this._upper = 0x9f
          this._needed = 2
          this._codePoint = byte & 0x0f
        } else if (byte >= 0xf0 && byte <= 0xf4) {
          if (byte === 0xf0) this._lower = 0x90
          if (byte === 0xf4) this._upper = 0x8f
          this._needed = 3
          this._codePoint = byte & 0x07
        } else {
          units.push(this._invalid())
        }
      } else if (byte < this._lower || byte > this._upper) {
        this._reset()
        units.push(this._invalid())
        i-- // The byte starts a new sequence.
      } else {
        this._lower = 0x80
        this._upper = 0xbf
        this._codePoint = (this._codePoint << 6) | (byte & 0x3f)
        if (++this._seen === this._needed) {
          const codePoint = this._codePoint
          this._reset()
          if (codePoint > 0xffff) {
            units.push(
              0xd800 + ((codePoint - 0x10000) >> 10),
              0xdc00 + ((codePoint - 0x10000) & 0x3ff),
            )
          } else {
            units.push(codePoint)
          }
        }
      }

      if (units.length >= CHUNK_SIZE) {
        output += String.fromCharCode.apply(null, units)
        units = []
      }
    }

    if (flush && this._needed !== 0) {
      this._reset()
      units.push(this._invalid())
    }

    return units.length > 0
      ? output + String.fromCharCode.apply(null, units)
      : output
  }

  private _reset(): void {
    this._codePoint = 0
    this._needed = 0
    this._seen = 0
    this._lower = 0x80
    this._upper = 0xbf
  }

  private _invalid(): number {
    if (this._fatal) {
      this._reset()
      throw new TypeError('The encoded data was not valid.')
    }
    return 0xfffd
  }
}

/** Decode a complete UTF-8 byte sequence without BOM handling. */
export function decodeUtf8(bytes: Uint8Array, fatal = false): string {
  return new Utf8Decoder(fatal).decode(bytes, true)
}

const HEX = '0123456789ABCDEF'

export function percentEncodeByte(byte: number): string {
  return `%${HEX[byte >> 4]}${HEX[byte & 15]}`
}

/** Percent-decode a string to bytes. Malformed escapes stay as they are. */
export function percentDecodeToBytes(input: string): Uint8Array {
  const bytes = encodeUtf8(input)
  let offset = 0
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0x25 && i + 2 < bytes.length) {
      const high = hexValue(bytes[i + 1])
      const low = hexValue(bytes[i + 2])
      if (high >= 0 && low >= 0) {
        bytes[offset++] = high * 16 + low
        i += 2
        continue
      }
    }
    bytes[offset++] = bytes[i]
  }
  return bytes.subarray(0, offset)
}

function hexValue(byte: number): number {
  if (byte >= 0x30 && byte <= 0x39) return byte - 0x30
  const lower = byte | 0x20
  return lower >= 0x61 && lower <= 0x66 ? lower - 0x57 : -1
}

/** Join byte chunks into one new buffer. */
export function concatBytes(chunks: readonly Uint8Array[]): ArrayBuffer {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged.buffer as ArrayBuffer
}
