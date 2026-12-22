export type RoundingMode =
  | 'ceil'
  | 'floor'
  | 'expand'
  | 'trunc'
  | 'halfCeil'
  | 'halfFloor'
  | 'halfExpand'
  | 'halfTrunc'
  | 'halfEven'

/** `0.digits × 10^point`; zero has no digits. */
export interface Decimal {
  kind: 'finite' | 'infinity' | 'nan'
  negative: boolean
  digits: string
  point: number
}

export type NumericInput = number | bigint | string

export function toDecimal(input: unknown): Decimal {
  const special = (kind: Decimal['kind'], negative = false): Decimal => ({
    kind,
    negative,
    digits: '',
    point: 0,
  })
  let text: string
  if (typeof input === 'bigint') text = input.toString()
  else if (
    typeof input === 'string' &&
    /^\s*[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?\s*$/i.test(input)
  ) {
    // A decimal string keeps digits that a Number would lose.
    text = input.trim()
  } else {
    const value = Number(input)
    if (Number.isNaN(value)) return special('nan')
    if (!Number.isFinite(value)) return special('infinity', value < 0)
    text = Object.is(value, -0) ? '-0' : String(value)
  }
  const match = /^([-+]?)(\d*)\.?(\d*)(?:e([-+]?\d+))?$/i.exec(text)
  if (!match) return special('nan')
  const [, sign, integer, fraction, exponent] = match
  const all = integer + fraction
  const digits = all.replace(/^0+/, '')
  const point =
    integer.length - (all.length - digits.length) + Number(exponent ?? 0)
  return normalize({ kind: 'finite', negative: sign === '-', digits, point })
}

function normalize(value: Decimal): Decimal {
  const digits = value.digits.replace(/0+$/, '')
  return { ...value, digits, point: digits ? value.point : 0 }
}

export function shift(value: Decimal, power: number): Decimal {
  return value.digits ? { ...value, point: value.point + power } : value
}

/** The exponent of the first digit: 0 for 1 to 9, -1 for 0.1. */
export function magnitude(value: Decimal): number {
  return value.digits ? value.point - 1 : 0
}

function roundsUp(
  mode: RoundingMode,
  negative: boolean,
  rest: string,
  odd: boolean,
): boolean {
  if (!/[1-9]/.test(rest)) return false
  switch (mode) {
    case 'expand':
      return true
    case 'trunc':
      return false
    case 'ceil':
      return !negative
    case 'floor':
      return negative
  }
  if (rest[0] !== '5' || /[1-9]/.test(rest.slice(1))) return rest[0] >= '5'
  switch (mode) {
    case 'halfCeil':
      return !negative
    case 'halfFloor':
      return negative
    case 'halfTrunc':
      return false
    case 'halfEven':
      return odd
    default:
      return true
  }
}

/** Keep `fractionDigits` digits after the point; a negative count rounds tens. */
export function roundToFraction(
  value: Decimal,
  fractionDigits: number,
  mode: RoundingMode,
  increment = 1,
): Decimal {
  if (!value.digits) return value
  const kept = value.point + fractionDigits
  if (increment > 1)
    return roundToIncrement(value, fractionDigits, mode, increment)
  if (kept >= value.digits.length) return value
  // Below the first digit, the dropped part begins with zeros.
  const rest = kept < 0 ? `0${value.digits}` : value.digits.slice(kept)
  const head = kept > 0 ? value.digits.slice(0, kept) : ''
  const odd = head !== '' && Number(head[head.length - 1]) % 2 === 1
  if (!roundsUp(mode, value.negative, rest, odd)) {
    return normalize({ ...value, digits: head })
  }
  let index = head.length - 1
  while (index >= 0 && head[index] === '9') index--
  if (index < 0)
    return {
      ...value,
      digits: '1',
      point: 1 - fractionDigits + Math.max(kept, 0),
    }
  return {
    ...value,
    digits: head.slice(0, index) + String(Number(head[index]) + 1),
  }
}

function roundToIncrement(
  value: Decimal,
  fractionDigits: number,
  mode: RoundingMode,
  increment: number,
): Decimal {
  // Work in units of the last kept digit, as exact fractions of one increment.
  const kept = Math.max(value.point + fractionDigits, 0)
  const head = value.digits.slice(0, kept).padEnd(kept, '0') || '0'
  const tail =
    '0'.repeat(Math.max(-(value.point + fractionDigits), 0)) +
    value.digits.slice(kept)
  const step = BigInt(increment)
  const scale = 10n ** BigInt(tail.length)
  const exact = BigInt(head + tail)
  const quotient = exact / (step * scale)
  const twice = (exact % (step * scale)) * 2n
  const rest =
    twice === 0n
      ? '0'
      : twice < step * scale
        ? '1'
        : twice === step * scale
          ? '5'
          : '9'
  const rounded =
    (quotient +
      (roundsUp(mode, value.negative, rest, quotient % 2n === 1n) ? 1n : 0n)) *
    step
  const digits = rounded === 0n ? '' : rounded.toString()
  return normalize({ ...value, digits, point: digits.length - fractionDigits })
}

export function roundToSignificant(
  value: Decimal,
  count: number,
  mode: RoundingMode,
): Decimal {
  return roundToFraction(value, count - value.point, mode)
}

/** Integer and fraction digits, with at least the asked number of each. */
export function toDigits(
  value: Decimal,
  minimumInteger = 1,
  minimumFraction = 0,
): [integer: string, fraction: string] {
  const { digits, point } = value
  const integer = point > 0 ? digits.slice(0, point).padEnd(point, '0') : ''
  const fraction =
    point >= 0 ? digits.slice(point) : '0'.repeat(-point) + digits
  return [
    integer.padStart(minimumInteger, '0'),
    fraction.padEnd(minimumFraction, '0'),
  ]
}
