// ---------------------------------------------------------------------------
// Base64 for the Godot JavaScript Runtime
// ---------------------------------------------------------------------------
// The runtime does not expose the browser atob/btoa globals. One byte-level
// encoder/decoder serves the standard alphabet (atob/btoa) and the URL-safe
// alphabet of RFC 4648 §5 (base64url, used by PKCE, JWT and OAuth `state`).
// ---------------------------------------------------------------------------

const BASE64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const BASE64URL_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

// Minimal DOM-compat shim (atob/btoa spec says it throws DOMException)
class DOMException extends Error {
  override name = 'DOMException'
}

function encodeBytes(bytes: Uint8Array, alphabet: string, pad: boolean): string {
  let result = ''
  let i = 0
  while (i < bytes.length) {
    const a = bytes[i++]
    const hasB = i < bytes.length
    const b = hasB ? bytes[i++] : 0
    const hasC = i < bytes.length
    const c = hasC ? bytes[i++] : 0
    const triplet = (a << 16) | (b << 8) | c
    result += alphabet[(triplet >>> 18) & 0x3f]
    result += alphabet[(triplet >>> 12) & 0x3f]
    if (hasB) result += alphabet[(triplet >>> 6) & 0x3f]
    else if (pad) result += '='
    if (hasC) result += alphabet[triplet & 0x3f]
    else if (pad) result += '='
  }
  return result
}

function decodeToBytes(
  cleaned: string,
  alphabet: string,
  onInvalid: () => never,
): Uint8Array {
  if (cleaned.length % 4 === 1) onInvalid()
  const out = new Uint8Array(Math.floor((cleaned.length * 6) / 8))
  let bits = 0
  let value = 0
  let offset = 0
  for (let i = 0; i < cleaned.length; i++) {
    const idx = alphabet.indexOf(cleaned[i])
    if (idx === -1) onInvalid()
    value = ((value << 6) | idx) & 0xffffff
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[offset++] = (value >>> bits) & 0xff
    }
  }
  return out
}

function toBytes(input: Uint8Array | ArrayBuffer | ArrayBufferView): Uint8Array {
  if (input instanceof Uint8Array) return input
  if (input instanceof ArrayBuffer) return new Uint8Array(input)
  return new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
}

/**
 * Decode a base64-encoded string into a binary string
 * (each char's code-point is one byte, matching the browser `atob` spec).
 */
export function atob(encoded: string): string {
  const bytes = decodeToBytes(
    String(encoded).replace(/[\s=]/g, ''),
    BASE64_CHARS,
    () => {
      throw new DOMException(
        `Failed to execute 'atob': The string contains characters outside of the valid base64 range.`,
      )
    },
  )
  let result = ''
  for (let i = 0; i < bytes.length; i++) result += String.fromCharCode(bytes[i])
  return result
}

/**
 * Encode a binary string (each char code-point ≤ 255) into base64.
 */
export function btoa(input: string): string {
  const text = String(input)
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code > 255) {
      throw new DOMException(
        `Failed to execute 'btoa': The string to be encoded contains characters outside of the Latin1 range.`,
      )
    }
    bytes[i] = code
  }
  return encodeBytes(bytes, BASE64_CHARS, true)
}

export interface Base64UrlEncodeOptions {
  /** Append `=` padding. Default `false` (RFC 7636 and JWT use no padding). */
  padding?: boolean
}

/**
 * Encode bytes with the URL-safe base64 alphabet (RFC 4648 §5).
 * No padding by default.
 */
export function base64UrlEncode(
  input: Uint8Array | ArrayBuffer | ArrayBufferView,
  options: Base64UrlEncodeOptions = {},
): string {
  return encodeBytes(toBytes(input), BASE64URL_CHARS, options.padding === true)
}

/**
 * Decode a base64url string (padding optional) into bytes. Throws a
 * `TypeError` for characters outside the URL-safe alphabet.
 */
export function base64UrlDecode(input: string): Uint8Array {
  const text = String(input)
  const cleaned = text.replace(/=+$/, '')
  return decodeToBytes(cleaned, BASE64URL_CHARS, () => {
    throw new TypeError(`Invalid base64url string: ${JSON.stringify(text)}`)
  })
}
