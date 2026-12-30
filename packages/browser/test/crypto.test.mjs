import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { register } from 'node:module'
import test from 'node:test'

register(new URL('./godot-loader.mjs', import.meta.url).href)

const {
  GodotCryptoError,
  GodotSubtleCrypto,
  GodotWebCrypto,
  MAX_RANDOM_VALUES_BYTES,
  atob,
  base64UrlDecode,
  base64UrlEncode,
  btoa,
  crypto,
  digestSync,
  getRandomValues,
  installBrowserAPIs,
  randomUUID,
} = await import('../dist/index.js')

const hex = (buffer) => Buffer.from(new Uint8Array(buffer)).toString('hex')
const ascii = (text) => new TextEncoder().encode(text)

test('base64url follows RFC 4648 §10 vectors without padding', () => {
  const vectors = [
    ['', ''],
    ['f', 'Zg'],
    ['fo', 'Zm8'],
    ['foo', 'Zm9v'],
    ['foob', 'Zm9vYg'],
    ['fooba', 'Zm9vYmE'],
    ['foobar', 'Zm9vYmFy'],
  ]
  for (const [input, expected] of vectors) {
    assert.equal(base64UrlEncode(ascii(input)), expected)
    assert.equal(Buffer.from(base64UrlDecode(expected)).toString(), input)
    assert.equal(base64UrlEncode(ascii(input), { padding: true }), btoa(input))
  }
})

test('base64url uses - and _ and round-trips all byte values', () => {
  const bytes = Uint8Array.from({ length: 256 }, (_, i) => i)
  const encoded = base64UrlEncode(bytes)
  assert.equal(encoded, Buffer.from(bytes).toString('base64url'))
  assert.match(encoded, /^[A-Za-z0-9_-]+$/)
  assert.deepEqual(base64UrlDecode(encoded), bytes)
  assert.deepEqual(base64UrlDecode(`${encoded}=`), bytes)
  assert.equal(base64UrlEncode(new Uint16Array([0xfbff]).buffer), Buffer.from([0xff, 0xfb]).toString('base64url'))
  assert.throws(() => base64UrlDecode('ab+c'), TypeError)
  assert.throws(() => base64UrlDecode('abcde'), TypeError)
})

test('atob and btoa keep browser behaviour after the shared encoder refactor', () => {
  assert.equal(btoa('hello'), 'aGVsbG8=')
  assert.equal(atob('aGVsbG8='), 'hello')
  assert.equal(atob(' aGVs bG8= '), 'hello')
  assert.equal(atob(btoa('ÿ\u0000\u0080')), 'ÿ\u0000\u0080')
  assert.throws(() => btoa('Ā'), { name: 'InvalidCharacterError' })
  assert.throws(() => atob('a*b'), { name: 'InvalidCharacterError' })
})

test('getRandomValues fills integer typed arrays from Godot Crypto', () => {
  const before = globalThis.__godotCryptoCalls ?? 0
  const bytes = new Uint8Array(32)
  assert.equal(getRandomValues(bytes), bytes)
  assert.ok(bytes.some((value) => value !== 0))
  const words = crypto.getRandomValues(new Uint32Array(4))
  assert.equal(words.length, 4)
  const view = new Uint8Array(new ArrayBuffer(8), 4, 4)
  getRandomValues(view)
  assert.deepEqual(Array.from(new Uint8Array(view.buffer, 0, 4)), [0, 0, 0, 0])
  assert.equal((globalThis.__godotCryptoCalls ?? 0) - before, 3)
  assert.equal(getRandomValues(new Uint8Array(0)).length, 0)
})

test('getRandomValues rejects non-integer arrays and quota overflow', () => {
  assert.throws(() => getRandomValues(new Float32Array(4)), { name: 'TypeMismatchError' })
  assert.throws(() => getRandomValues(new DataView(new ArrayBuffer(4))), { name: 'TypeMismatchError' })
  assert.throws(() => getRandomValues(new Uint8Array(MAX_RANDOM_VALUES_BYTES + 1)), { name: 'QuotaExceededError' })
  assert.doesNotThrow(() => getRandomValues(new Uint8Array(MAX_RANDOM_VALUES_BYTES)))
  try {
    getRandomValues(new Float64Array(1))
  } catch (error) {
    assert.ok(error instanceof GodotCryptoError)
  }
})

test('randomUUID returns RFC 9562 version 4 UUIDs', () => {
  const seen = new Set()
  for (let i = 0; i < 50; i++) {
    const uuid = randomUUID()
    assert.match(uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    seen.add(uuid)
  }
  assert.equal(seen.size, 50)
})

test('subtle.digest matches SHA-256 and SHA-1 vectors', async () => {
  const subtle = crypto.subtle
  assert.ok(subtle instanceof GodotSubtleCrypto)
  assert.equal(hex(await subtle.digest('SHA-256', new Uint8Array(0))), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  assert.equal(hex(await subtle.digest('SHA-256', ascii('abc'))), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  assert.equal(
    hex(await subtle.digest({ name: 'sha-256' }, ascii('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
  )
  assert.equal(
    hex(await subtle.digest('SHA-256', new Uint8Array(1_000_000).fill(0x61))),
    'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0',
  )
  assert.equal(hex(await subtle.digest('SHA-1', ascii('abc'))), 'a9993e364706816aba3e25717850c26c9cd0d89d')
  assert.equal(hex(digestSync('SHA-256', ascii('abc').buffer)), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
})

test('subtle.digest accepts views at an offset', async () => {
  const buffer = ascii('xxabcxx')
  const view = new Uint8Array(buffer.buffer, 2, 3)
  assert.equal(hex(await crypto.subtle.digest('SHA-256', view)), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
})

test('PKCE S256 matches RFC 7636 appendix B', async () => {
  const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
  const challenge = base64UrlEncode(await crypto.subtle.digest('SHA-256', ascii(verifier)))
  assert.equal(challenge, 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')
})

test('a public P-256 key checks a signature, as jose does for ES256', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = publicKey.export({ format: 'jwk' })
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256' }
  const key = await crypto.subtle.importKey('jwk', jwk, algorithm, true, ['verify'])
  assert.equal(Object.prototype.toString.call(key), '[object CryptoKey]')
  assert.deepEqual([key.type, key.algorithm, key.usages], ['public', algorithm, ['verify']])
  const raw = Buffer.concat([Buffer.of(4), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')])
  const same = await crypto.subtle.importKey('raw', raw, algorithm, true, ['verify'])

  const check = { name: 'ECDSA', hash: 'SHA-256' }
  // Many signatures, because r and s have different lengths in DER.
  for (let index = 0; index < 64; index++) {
    const data = ascii(`message ${index}`)
    const signature = sign('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' })
    assert.equal(await crypto.subtle.verify(check, index % 2 ? key : same, signature, data), true)
    signature[40] ^= 1
    assert.equal(await crypto.subtle.verify(check, key, signature, data), false)
  }
  assert.equal(await crypto.subtle.verify(check, key, new Uint8Array(10), ascii('a')), false)

  const point = { ...jwk, y: jwk.x }
  await assert.rejects(crypto.subtle.importKey('jwk', point, algorithm, true, ['verify']), { name: 'DataError' })
  await assert.rejects(crypto.subtle.importKey('jwk', privateKey.export({ format: 'jwk' }), algorithm, true, ['verify']), { name: 'DataError' })
  await assert.rejects(crypto.subtle.importKey('jwk', jwk, algorithm, true, ['sign']), { name: 'SyntaxError' })
  await assert.rejects(crypto.subtle.importKey('jwk', jwk, { name: 'HMAC' }, true, ['verify']), { name: 'NotSupportedError' })
  const other = await crypto.subtle.importKey('jwk', jwk, algorithm, true, [])
  await assert.rejects(crypto.subtle.verify(check, other, new Uint8Array(64), ascii('a')), { name: 'InvalidAccessError' })
})

test('unsupported algorithms and methods reject with NotSupportedError', async () => {
  await assert.rejects(crypto.subtle.digest('SHA-512', ascii('abc')), { name: 'NotSupportedError' })
  await assert.rejects(crypto.subtle.digest('MD5', ascii('abc')), { name: 'NotSupportedError' })
  await assert.rejects(crypto.subtle.encrypt(), { name: 'NotSupportedError' })
  await assert.rejects(crypto.subtle.digest('SHA-256', 'text'), TypeError)
})

test('installBrowserAPIs installs crypto globals without replacing existing ones', () => {
  const g = globalThis
  const saved = { crypto: g.crypto, Crypto: g.Crypto, SubtleCrypto: g.SubtleCrypto }
  try {
    Object.defineProperty(g, 'crypto', { value: undefined, configurable: true, writable: true })
    g.Crypto = undefined
    g.SubtleCrypto = undefined
    installBrowserAPIs()
    assert.equal(g.crypto, crypto)
    assert.equal(g.Crypto, GodotWebCrypto)
    assert.equal(g.SubtleCrypto, GodotSubtleCrypto)
  } finally {
    Object.defineProperty(g, 'crypto', { value: saved.crypto, configurable: true, writable: true })
    g.Crypto = saved.Crypto
    g.SubtleCrypto = saved.SubtleCrypto
  }
})
