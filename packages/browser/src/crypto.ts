// ---------------------------------------------------------------------------
// Web Crypto subset for the Godot JavaScript Runtime
// ---------------------------------------------------------------------------
//   crypto.getRandomValues()  → Godot Crypto.generate_random_bytes()
//                               (mbedTLS CTR-DRBG, a CSPRNG)
//   crypto.randomUUID()       → RFC 9562 version 4 UUID from the same source
//   crypto.subtle.digest()    → Godot HashingContext (SHA-1, SHA-256)
//   crypto.subtle.importKey(), verify() → Godot Crypto (public keys of ECDSA with P-256)
//
// Other SubtleCrypto methods and algorithms reject with NotSupportedError.
// ---------------------------------------------------------------------------

import { Crypto as GodotNativeCrypto, HashingContext } from 'godot'
import { GodotCryptoKey, importP256, pointOfJwk, verifyP256, type GodotEcJsonWebKey } from './crypto-key.js'

export type GodotCryptoErrorName =
  | 'NotSupportedError'
  | 'QuotaExceededError'
  | 'TypeMismatchError'
  | 'OperationError'
  | 'DataError'
  | 'InvalidAccessError'
  | 'SyntaxError'

/** DOMException-shaped error thrown by the crypto polyfill. */
export class GodotCryptoError extends Error {
  override readonly name: GodotCryptoErrorName

  constructor(name: GodotCryptoErrorName, message: string) {
    super(message)
    this.name = name
    Object.setPrototypeOf(this, GodotCryptoError.prototype)
  }
}

export type GodotDigestAlgorithm = 'SHA-1' | 'SHA-256'
export type GodotAlgorithmIdentifier = string | { name: string }
export type GodotBufferSource = ArrayBuffer | ArrayBufferView

/** Maximum bytes per getRandomValues() call (Web Crypto limit). */
export const MAX_RANDOM_VALUES_BYTES = 65536

type IntegerTypedArray =
  | Int8Array
  | Uint8Array
  | Uint8ClampedArray
  | Int16Array
  | Uint16Array
  | Int32Array
  | Uint32Array
  | BigInt64Array
  | BigUint64Array

let nativeCrypto: GodotNativeCrypto | null = null

function nativeRandomBytes(length: number): Uint8Array {
  if (length === 0) return new Uint8Array(0)
  nativeCrypto ??= new GodotNativeCrypto()
  const bytes = new Uint8Array(nativeCrypto.generate_random_bytes(length).to_array_buffer())
  if (bytes.byteLength !== length) {
    throw new GodotCryptoError('OperationError', 'Godot Crypto returned too few random bytes.')
  }
  return bytes
}

function isIntegerTypedArray(value: unknown): value is IntegerTypedArray {
  return (
    value instanceof Int8Array ||
    value instanceof Uint8Array ||
    value instanceof Uint8ClampedArray ||
    value instanceof Int16Array ||
    value instanceof Uint16Array ||
    value instanceof Int32Array ||
    value instanceof Uint32Array ||
    (typeof BigInt64Array !== 'undefined' && value instanceof BigInt64Array) ||
    (typeof BigUint64Array !== 'undefined' && value instanceof BigUint64Array)
  )
}

/** Fill an integer typed array with cryptographically strong random values. */
export function getRandomValues<T extends ArrayBufferView | null>(array: T): T {
  if (!isIntegerTypedArray(array)) {
    throw new GodotCryptoError(
      'TypeMismatchError',
      "Failed to execute 'getRandomValues': the argument is not an integer typed array.",
    )
  }
  if (array.byteLength > MAX_RANDOM_VALUES_BYTES) {
    throw new GodotCryptoError(
      'QuotaExceededError',
      `Failed to execute 'getRandomValues': the requested length exceeds ${MAX_RANDOM_VALUES_BYTES} bytes.`,
    )
  }
  new Uint8Array(array.buffer, array.byteOffset, array.byteLength).set(
    nativeRandomBytes(array.byteLength),
  )
  return array
}

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'))

/** RFC 9562 version 4 UUID, lower-case. */
export function randomUUID(): `${string}-${string}-${string}-${string}-${string}` {
  const b = nativeRandomBytes(16)
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = Array.from(b, (byte) => HEX[byte])
  return `${h.slice(0, 4).join('')}-${h.slice(4, 6).join('')}-${h.slice(6, 8).join('')}-${h.slice(8, 10).join('')}-${h.slice(10, 16).join('')}`
}

function normalizeDigestAlgorithm(algorithm: GodotAlgorithmIdentifier): GodotDigestAlgorithm {
  const name =
    typeof algorithm === 'string'
      ? algorithm
      : algorithm && typeof algorithm === 'object' && typeof algorithm.name === 'string'
        ? algorithm.name
        : ''
  switch (name.toUpperCase()) {
    case 'SHA-1':
      return 'SHA-1'
    case 'SHA-256':
      return 'SHA-256'
    default:
      throw new GodotCryptoError(
        'NotSupportedError',
        `Algorithm "${name}" is not supported by crypto.subtle.digest in Godot (SHA-1 and SHA-256 are).`,
      )
  }
}

function bufferSourceBytes(data: GodotBufferSource): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data.slice(0))
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength))
  }
  throw new TypeError("Failed to execute a method of 'SubtleCrypto': the data is not an ArrayBuffer or ArrayBufferView.")
}

const DIGEST_CHUNK_BYTES = 1 << 20

/** Synchronous digest used by crypto.subtle.digest() and other packages. */
export function digestSync(algorithm: GodotAlgorithmIdentifier, data: GodotBufferSource): ArrayBuffer {
  const name = normalizeDigestAlgorithm(algorithm)
  const bytes = bufferSourceBytes(data)
  const context = new HashingContext()
  const started = context.start(
    name === 'SHA-1' ? HashingContext.HashType.HASH_SHA1 : HashingContext.HashType.HASH_SHA256,
  )
  if (started !== 0) {
    throw new GodotCryptoError('OperationError', `HashingContext.start failed with error ${String(started)}.`)
  }
  // HashingContext rejects empty chunks: an empty input hashes no chunk.
  for (let offset = 0; offset < bytes.byteLength; offset += DIGEST_CHUNK_BYTES) {
    const updated = context.update(bytes.subarray(offset, offset + DIGEST_CHUNK_BYTES))
    if (updated !== 0) {
      throw new GodotCryptoError('OperationError', `HashingContext.update failed with error ${String(updated)}.`)
    }
  }
  return context.finish().to_array_buffer()
}

function unsupported(method: string): Promise<never> {
  return Promise.reject(
    new GodotCryptoError('NotSupportedError', `crypto.subtle.${method}() is not supported in Godot.`),
  )
}

export type GodotEcdsaImport = { name: string; namedCurve?: string }
export type GodotEcdsaVerify = { name: string; hash?: GodotAlgorithmIdentifier }

const nameOf = (algorithm: GodotAlgorithmIdentifier | undefined) =>
  String(typeof algorithm === 'object' ? algorithm.name : algorithm).toUpperCase()

/** SubtleCrypto subset: digest(), and importKey() and verify() for public keys of ECDSA with P-256. */
export class GodotSubtleCrypto {
  digest(algorithm: GodotAlgorithmIdentifier, data: GodotBufferSource): Promise<ArrayBuffer> {
    try {
      return Promise.resolve(digestSync(algorithm, data))
    } catch (error) {
      return Promise.reject(error)
    }
  }

  /** `jwk` or `raw` (the uncompressed point, 65 bytes). */
  async importKey(
    format: string,
    data: GodotEcJsonWebKey | GodotBufferSource,
    algorithm: GodotEcdsaImport,
    extractable: boolean,
    usages: readonly string[],
  ): Promise<GodotCryptoKey> {
    if (nameOf(algorithm) !== 'ECDSA' || algorithm.namedCurve !== 'P-256' || (format !== 'jwk' && format !== 'raw')) {
      throw new GodotCryptoError(
        'NotSupportedError',
        'crypto.subtle.importKey() takes public ECDSA keys with P-256 in Godot, as "jwk" or "raw".',
      )
    }
    if (usages.some((usage) => usage !== 'verify')) {
      throw new GodotCryptoError('SyntaxError', 'A public ECDSA key can only have the usage "verify".')
    }
    let point: Uint8Array | null
    if (format === 'jwk') {
      point = pointOfJwk(data as GodotEcJsonWebKey)
    } else {
      const bytes = bufferSourceBytes(data as GodotBufferSource)
      point = bytes[0] === 4 ? bytes.subarray(1) : null
    }
    const key = point && importP256(point, extractable, [...usages])
    if (!key) throw new GodotCryptoError('DataError', 'The data is not a public key of P-256.')
    return key
  }

  async verify(
    algorithm: GodotEcdsaVerify,
    key: GodotCryptoKey,
    signature: GodotBufferSource,
    data: GodotBufferSource,
  ): Promise<boolean> {
    if (nameOf(algorithm) !== 'ECDSA' || nameOf(algorithm.hash) !== 'SHA-256') {
      throw new GodotCryptoError('NotSupportedError', 'crypto.subtle.verify() supports ECDSA with SHA-256 in Godot.')
    }
    if (!(key instanceof GodotCryptoKey) || !key.usages.includes('verify')) {
      throw new GodotCryptoError('InvalidAccessError', 'The key does not have the usage "verify".')
    }
    return verifyP256(key, bufferSourceBytes(signature), new Uint8Array(digestSync('SHA-256', data)))
  }

  encrypt(): Promise<never> { return unsupported('encrypt') }
  decrypt(): Promise<never> { return unsupported('decrypt') }
  sign(): Promise<never> { return unsupported('sign') }
  generateKey(): Promise<never> { return unsupported('generateKey') }
  deriveKey(): Promise<never> { return unsupported('deriveKey') }
  deriveBits(): Promise<never> { return unsupported('deriveBits') }
  exportKey(): Promise<never> { return unsupported('exportKey') }
  wrapKey(): Promise<never> { return unsupported('wrapKey') }
  unwrapKey(): Promise<never> { return unsupported('unwrapKey') }
}

/** The `crypto` global: getRandomValues(), randomUUID() and a part of `subtle`. */
export class GodotWebCrypto {
  readonly subtle = new GodotSubtleCrypto()

  getRandomValues<T extends ArrayBufferView | null>(array: T): T {
    return getRandomValues(array)
  }

  randomUUID(): `${string}-${string}-${string}-${string}-${string}` {
    return randomUUID()
  }
}

export const crypto = new GodotWebCrypto()
