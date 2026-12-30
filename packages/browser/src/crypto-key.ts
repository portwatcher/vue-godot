// Public keys of ECDSA with P-256, and the check of their signatures (`ES256` of JSON Web Tokens).
import { Crypto as GodotCrypto, CryptoKey as GodotKey, HashingContext } from 'godot'
import { base64UrlDecode, btoa } from './base64.js'

export interface GodotEcdsaAlgorithm {
  readonly name: 'ECDSA'
  readonly namedCurve: 'P-256'
}

/** The part of a JSON Web Key that a public key of P-256 needs. */
export interface GodotEcJsonWebKey {
  kty?: string
  crv?: string
  x?: string
  y?: string
  d?: string
}

/** Everything of a P-256 public key in SPKI format that comes before the two coordinates. */
const SPKI_HEAD = Uint8Array.from([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01,
  0x07, 0x03, 0x42, 0x00, 0x04,
])
const COORDINATE_BYTES = 32

/** Outside the class, so that its types need no `godot`. */
const natives = new WeakMap<GodotCryptoKey, GodotKey>()

/** `CryptoKey`: only `importKey()` makes one. */
export class GodotCryptoKey {
  readonly type = 'public'
  readonly algorithm: GodotEcdsaAlgorithm = { name: 'ECDSA', namedCurve: 'P-256' }
  readonly extractable: boolean
  readonly usages: readonly string[]

  constructor(extractable: boolean, usages: readonly string[]) {
    this.extractable = extractable
    this.usages = usages
  }

  get [Symbol.toStringTag](): string {
    return 'CryptoKey'
  }
}

/** Null when the bytes are not a point of the curve. */
export function importP256(point: Uint8Array, extractable: boolean, usages: readonly string[]): GodotCryptoKey | null {
  if (point.byteLength !== 2 * COORDINATE_BYTES) return null
  const lines = btoa(String.fromCharCode(...SPKI_HEAD, ...point)).match(/.{1,64}/g) ?? []
  const native = new GodotKey()
  const error = native.load_from_string(`-----BEGIN PUBLIC KEY-----\n${lines.join('\n')}\n-----END PUBLIC KEY-----\n`, true)
  if (error) return null
  const key = new GodotCryptoKey(extractable, usages)
  natives.set(key, native)
  return key
}

/** The two coordinates of a public key, or null. */
export function pointOfJwk(jwk: GodotEcJsonWebKey): Uint8Array | null {
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || jwk.d !== undefined || !jwk.x || !jwk.y) return null
  const [x, y] = [base64UrlDecode(jwk.x), base64UrlDecode(jwk.y)]
  if (x.byteLength !== COORDINATE_BYTES || y.byteLength !== COORDINATE_BYTES) return null
  return Uint8Array.from([...x, ...y])
}

/** A DER INTEGER: no zeros in front, but one where the first bit would make the number negative. */
function derInteger(bytes: Uint8Array): number[] {
  const first = bytes.findIndex((byte) => byte !== 0)
  const digits = first < 0 ? [0] : [...bytes.subarray(first)]
  if (digits[0] & 0x80) digits.unshift(0)
  return [0x02, digits.length, ...digits]
}

/** `signature` is r and s, 32 bytes each, as Web Crypto has it. Godot takes the DER format. */
export function verifyP256(key: GodotCryptoKey, signature: Uint8Array, sha256: Uint8Array): boolean {
  const native = natives.get(key)
  if (!native || signature.byteLength !== 2 * COORDINATE_BYTES) return false
  const body = [...derInteger(signature.subarray(0, COORDINATE_BYTES)), ...derInteger(signature.subarray(COORDINATE_BYTES))]
  return new GodotCrypto().verify(
    HashingContext.HashType.HASH_SHA256,
    sha256,
    Uint8Array.from([0x30, body.length, ...body]),
    native,
  )
}
