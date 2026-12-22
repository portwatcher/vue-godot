// ---------------------------------------------------------------------------
// Host parsing for the WHATWG URL implementation (domains, IDNA, IPv4, IPv6)
// ---------------------------------------------------------------------------

import { decodeUtf8, percentDecodeToBytes } from './utf8.js'

// eslint-disable-next-line no-control-regex
const FORBIDDEN_HOST = /[\0\t\n\r #/:<>?@[\\\]^|]/
// eslint-disable-next-line no-control-regex
const FORBIDDEN_DOMAIN = /[\0-\x20#%/:<>?@[\\\]^|\x7f]/
// eslint-disable-next-line no-control-regex
const NON_ASCII = /[^\0-\x7f]/

// The constructor form keeps Unicode property escapes out of the TypeScript
// target check; the runtime's QuickJS-ng supports them.
const DEFAULT_IGNORABLE = new RegExp(
  '[\\u00ad\\u034f\\u180b-\\u180f\\u200b\\u2060-\\u2064\\u206a-\\u206f\\ufe00-\\ufe0f\\ufeff]',
  'g',
)
const LEADING_MARK = new RegExp('^\\p{M}', 'u')
const INVALID_LABEL = new RegExp(
  '[\\p{Cc}\\p{Cf}\\p{Cn}\\p{Co}\\p{Cs}\\p{Z}\\u2ff0-\\u2fff\\ufffd]',
  'u',
)
const RTL = new RegExp(
  '[\\p{Script=Hebrew}\\p{Script=Arabic}\\p{Script=Syriac}\\p{Script=Thaana}\\p{Script=Nko}]',
  'u',
)
const LTR = new RegExp(
  '[\\p{Script=Latin}\\p{Script=Greek}\\p{Script=Cyrillic}\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}]',
  'u',
)
// NFKC turns these into text with dots, which UTS #46 does not allow.
const DOT_LIGATURE = /[\u2024-\u2026\u2488-\u249b]/
const JOINING_LETTER = new RegExp('[\\p{Script=Arabic}\\p{Script=Syriac}]', 'u')
const VIRAMA_BEFORE_JOINER = new RegExp(
  '[\\u094d\\u09cd\\u0a4d\\u0acd\\u0b4d\\u0bcd\\u0c4d\\u0ccd\\u0d4d\\u0dca\\u0e3a\\u0f84\\u1039]$',
)

/**
 * Parse and serialize a host. Returns `null` when the host is invalid.
 */
export function parseHost(input: string, isSpecial: boolean): string | null {
  if (input[0] === '[') {
    if (input[input.length - 1] !== ']') return null
    const pieces = parseIPv6(input.slice(1, -1))
    return pieces && `[${serializeIPv6(pieces)}]`
  }

  if (!isSpecial) {
    return FORBIDDEN_HOST.test(input) ? null : input
  }

  const domain =
    input.indexOf('%') === -1 ? input : decodeUtf8(percentDecodeToBytes(input))
  const ascii = domainToASCII(domain)
  if (ascii === null || ascii === '' || FORBIDDEN_DOMAIN.test(ascii)) {
    return null
  }
  return endsInNumber(ascii) ? parseIPv4(ascii) : ascii
}

// ---------------------------------------------------------------------------
// IDNA
// ---------------------------------------------------------------------------
// UTS #46 non-transitional processing, with the mapping table replaced by the
// engine's own NFKC normalization and case folding. That avoids a table of
// more than 100 KB; the README lists the difference.

function domainToASCII(domain: string): string | null {
  // An ASCII domain passes as it is, even with an invalid `xn--` label.
  if (!NON_ASCII.test(domain)) return domain.toLowerCase()
  if (DOT_LIGATURE.test(domain)) return null

  const mapped = mapDomain(domain)
  const labels: string[] = []

  for (const label of mapped.split('.')) {
    let unicode = label
    if (label.startsWith('xn--')) {
      const decoded = punycodeDecode(label.slice(4))
      // A valid A-label has non-ASCII content that is already mapped.
      if (
        decoded === null ||
        !NON_ASCII.test(decoded) ||
        mapDomain(decoded) !== decoded
      ) {
        return null
      }
      unicode = decoded
    }

    if (!NON_ASCII.test(unicode)) {
      labels.push(unicode)
      continue
    }
    if (!isValidLabel(unicode)) return null
    labels.push(`xn--${punycodeEncode(unicode)}`)
  }

  return labels.join('.')
}

function mapDomain(domain: string): string {
  return (
    domain
      .replace(DEFAULT_IGNORABLE, '')
      .replace(/\u1e9e/g, 'ß')
      .normalize('NFKC')
      // toLowerCase() makes a final capital sigma `ς`; case folding does not.
      .replace(/Σ/g, 'σ')
      .toLowerCase()
      .normalize('NFKC')
      .replace(/[\u3002\uff0e\uff61]/g, '.')
  )
}

function isValidLabel(label: string): boolean {
  if (LEADING_MARK.test(label)) return false
  const withoutJoiners = label.replace(
    /[\u200c\u200d]/g,
    (joiner, index: number) =>
      VIRAMA_BEFORE_JOINER.test(label.slice(0, index)) ||
      (joiner === '\u200c' &&
        JOINING_LETTER.test(label.charAt(index - 1)) &&
        JOINING_LETTER.test(label.charAt(index + 1)))
        ? ''
        : '\u200d',
  )
  if (INVALID_LABEL.test(withoutJoiners)) return false
  return !(RTL.test(label) && LTR.test(label))
}

const PUNYCODE_BASE = 36

function adaptBias(delta: number, count: number, first: boolean): number {
  let value = first ? Math.floor(delta / 700) : delta >> 1
  value += Math.floor(value / count)
  let k = 0
  while (value > 455) {
    value = Math.floor(value / 35)
    k += PUNYCODE_BASE
  }
  return k + Math.floor((36 * value) / (value + 38))
}

function punycodeThreshold(k: number, bias: number): number {
  return k <= bias ? 1 : k >= bias + 26 ? 26 : k - bias
}

function punycodeEncode(input: string): string {
  const codePoints = Array.from(input, (char) => char.codePointAt(0) ?? 0)
  let output = codePoints
    .filter((codePoint) => codePoint < 0x80)
    .map((codePoint) => String.fromCharCode(codePoint))
    .join('')
  const basicCount = output.length
  let handled = basicCount
  if (basicCount > 0) output += '-'

  let n = 0x80
  let delta = 0
  let bias = 72
  while (handled < codePoints.length) {
    const next = Math.min(...codePoints.filter((codePoint) => codePoint >= n))
    delta += (next - n) * (handled + 1)
    n = next
    for (const codePoint of codePoints) {
      if (codePoint < n) delta++
      if (codePoint !== n) continue
      let q = delta
      for (let k = PUNYCODE_BASE; ; k += PUNYCODE_BASE) {
        const t = punycodeThreshold(k, bias)
        if (q < t) break
        output += punycodeDigit(t + ((q - t) % (PUNYCODE_BASE - t)))
        q = Math.floor((q - t) / (PUNYCODE_BASE - t))
      }
      output += punycodeDigit(q)
      bias = adaptBias(delta, handled + 1, handled === basicCount)
      delta = 0
      handled++
    }
    delta++
    n++
  }
  return output
}

function punycodeDigit(digit: number): string {
  return String.fromCharCode(digit < 26 ? digit + 97 : digit + 22)
}

function punycodeDecode(input: string): string | null {
  const output: number[] = []
  const delimiter = input.lastIndexOf('-')
  for (let i = 0; i < delimiter; i++) output.push(input.charCodeAt(i))

  let n = 0x80
  let position = 0
  let bias = 72
  for (let index = delimiter + 1; index < input.length; ) {
    const start = position
    let weight = 1
    for (let k = PUNYCODE_BASE; ; k += PUNYCODE_BASE) {
      if (index >= input.length) return null
      const code = input.charCodeAt(index++)
      const digit =
        code >= 0x30 && code <= 0x39
          ? code - 22
          : code >= 0x61 && code <= 0x7a
            ? code - 97
            : -1
      if (digit < 0) return null
      position += digit * weight
      const t = punycodeThreshold(k, bias)
      if (digit < t) break
      weight *= PUNYCODE_BASE - t
      if (weight > 0x7fffffff) return null
    }
    const length = output.length + 1
    bias = adaptBias(position - start, length, start === 0)
    n += Math.floor(position / length)
    position %= length
    if (n > 0x10ffff) return null
    output.splice(position++, 0, n)
  }
  return String.fromCodePoint(...output)
}

// ---------------------------------------------------------------------------
// IPv4
// ---------------------------------------------------------------------------

function endsInNumber(host: string): boolean {
  const parts = host.split('.')
  if (parts[parts.length - 1] === '') {
    if (parts.length === 1) return false
    parts.pop()
  }
  const last = parts[parts.length - 1]
  return /^[0-9]+$/.test(last) || /^0x[0-9a-f]*$/i.test(last)
}

function parseIPv4Number(input: string): number {
  if (input === '') return NaN
  if (/^0x[0-9a-f]*$/i.test(input)) {
    return input.length === 2 ? 0 : parseInt(input.slice(2), 16)
  }
  if (input.length > 1 && input[0] === '0') {
    return /^[0-7]+$/.test(input) ? parseInt(input, 8) : NaN
  }
  return /^[0-9]+$/.test(input) ? parseInt(input, 10) : NaN
}

function parseIPv4(host: string): string | null {
  const parts = host.split('.')
  if (parts[parts.length - 1] === '' && parts.length > 1) parts.pop()
  if (parts.length > 4) return null

  const numbers = parts.map(parseIPv4Number)
  const last = numbers.length - 1
  for (let i = 0; i <= last; i++) {
    const limit = i === last ? Math.pow(256, 5 - numbers.length) : 256
    if (!(numbers[i] < limit)) return null
  }

  let address = numbers[last]
  for (let i = 0; i < last; i++) {
    address += numbers[i] * Math.pow(256, 3 - i)
  }
  return [24, 16, 8, 0]
    .map((shift) => Math.floor(address / Math.pow(2, shift)) % 256)
    .join('.')
}

// ---------------------------------------------------------------------------
// IPv6
// ---------------------------------------------------------------------------

function parseIPv6(input: string): number[] | null {
  let source = input
  const tail: number[] = []

  // An embedded IPv4 address fills the last two pieces.
  const embedded = /^(.*:)([0-9.]*\.[0-9.]*)$/.exec(source)
  if (embedded) {
    const octets = embedded[2].split('.')
    if (
      octets.length !== 4 ||
      !octets.every(
        (octet) => /^(0|[1-9][0-9]{0,2})$/.test(octet) && Number(octet) < 256,
      )
    ) {
      return null
    }
    const [a, b, c, d] = octets.map(Number)
    tail.push(a * 256 + b, c * 256 + d)
    source = embedded[1].endsWith('::') ? embedded[1] : embedded[1].slice(0, -1)
  }

  const halves = source.split('::')
  if (halves.length > 2) return null
  const parsed = halves.map((half) => (half === '' ? [] : half.split(':')))
  if (!parsed.every((half) => half.every((p) => /^[0-9a-f]{1,4}$/i.test(p)))) {
    return null
  }

  const head = parsed[0].map((piece) => parseInt(piece, 16))
  const rest = (parsed[1] ?? []).map((piece) => parseInt(piece, 16))
  const count = head.length + rest.length + tail.length
  if (halves.length === 1) {
    return count === 8 ? [...head, ...tail] : null
  }
  if (count > 7) return null
  const zeros = new Array<number>(8 - count).fill(0)
  return [...head, ...zeros, ...rest, ...tail]
}

function serializeIPv6(pieces: number[]): string {
  let bestStart = -1
  let bestLength = 1
  for (let i = 0; i < 8; i++) {
    let end = i
    while (end < 8 && pieces[end] === 0) end++
    if (end - i > bestLength) {
      bestStart = i
      bestLength = end - i
    }
    if (end > i) i = end
  }

  const hex = pieces.map((piece) => piece.toString(16))
  if (bestStart === -1) return hex.join(':')
  return `${hex.slice(0, bestStart).join(':')}::${hex
    .slice(bestStart + bestLength)
    .join(':')}`
}
