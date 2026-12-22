import type { Decimal, RoundingMode } from './decimal.js'
import { roundToFraction, roundToSignificant, toDigits } from './decimal.js'
import { getNumberOption, getOption } from './options.js'

const ROUNDING_MODES: readonly RoundingMode[] = [
  'ceil',
  'floor',
  'expand',
  'trunc',
  'halfCeil',
  'halfFloor',
  'halfExpand',
  'halfTrunc',
  'halfEven',
]
const INCREMENTS = [
  1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000,
]

export type Notation = 'standard' | 'scientific' | 'engineering' | 'compact'
export type RoundingPriority = 'auto' | 'morePrecision' | 'lessPrecision'

/** A digit limit that is `undefined` does not apply. */
export interface DigitOptions {
  minimumInteger: number
  minimumFraction?: number
  maximumFraction?: number
  minimumSignificant?: number
  maximumSignificant?: number
  roundingMode: RoundingMode
  roundingIncrement: number
  roundingPriority: RoundingPriority
  trailingZeroDisplay: 'auto' | 'stripIfInteger'
}

/** ECMA-402 SetNumberFormatDigitOptions. */
export function resolveDigitOptions(
  options: object,
  defaultMinimum: number,
  defaultMaximum: number,
  notation: Notation,
): DigitOptions {
  const has = (name: string) =>
    (options as Record<string, unknown>)[name] !== undefined
  const minimumInteger =
    getNumberOption(options, 'minimumIntegerDigits', 1, 21) ?? 1
  const roundingIncrement =
    getNumberOption(options, 'roundingIncrement', 1, 5000) ?? 1
  if (!INCREMENTS.includes(roundingIncrement)) {
    throw new RangeError('roundingIncrement value is out of range.')
  }
  const result: DigitOptions = {
    minimumInteger,
    roundingMode: getOption(
      options,
      'roundingMode',
      ROUNDING_MODES,
      'halfExpand',
    ),
    roundingIncrement,
    roundingPriority: getOption(
      options,
      'roundingPriority',
      ['auto', 'morePrecision', 'lessPrecision'],
      'auto',
    ),
    trailingZeroDisplay: getOption(
      options,
      'trailingZeroDisplay',
      ['auto', 'stripIfInteger'],
      'auto',
    ),
  }
  const hasSignificant =
    has('minimumSignificantDigits') || has('maximumSignificantDigits')
  const hasFraction =
    has('minimumFractionDigits') || has('maximumFractionDigits')
  const auto = result.roundingPriority === 'auto'
  const needSignificant = !auto || hasSignificant
  const needFraction =
    !auto || !(hasSignificant || (!hasFraction && notation === 'compact'))

  if (needSignificant) {
    const minimum =
      getNumberOption(options, 'minimumSignificantDigits', 1, 21) ?? 1
    result.minimumSignificant = minimum
    result.maximumSignificant =
      getNumberOption(options, 'maximumSignificantDigits', minimum, 21) ?? 21
  }
  if (needFraction) {
    let minimum = getNumberOption(options, 'minimumFractionDigits', 0, 100)
    let maximum = getNumberOption(options, 'maximumFractionDigits', 0, 100)
    if (minimum === undefined && maximum === undefined) {
      minimum = defaultMinimum
      maximum = defaultMaximum
    } else if (minimum === undefined) {
      minimum = Math.min(defaultMinimum, maximum ?? 0)
    } else if (maximum === undefined) {
      maximum = Math.max(defaultMaximum, minimum)
    } else if (minimum > maximum) {
      throw new RangeError('maximumFractionDigits value is out of range.')
    }
    result.minimumFraction = minimum
    result.maximumFraction = maximum
  }
  if (!needSignificant && !needFraction) {
    // The compact default: an integer, or two significant digits.
    result.minimumFraction = 0
    result.maximumFraction = 0
    result.minimumSignificant = 1
    result.maximumSignificant = 2
    result.roundingPriority = 'morePrecision'
  }
  if (roundingIncrement !== 1) {
    if (needSignificant || !auto) {
      throw new TypeError(
        'roundingIncrement cannot be used with significant digits',
      )
    }
    if (result.maximumFraction !== result.minimumFraction) {
      if (has('minimumFractionDigits') && has('maximumFractionDigits')) {
        throw new RangeError(
          'maximumFractionDigits not equal to minimumFractionDigits',
        )
      }
      result.minimumFraction = result.maximumFraction
    }
  }
  return result
}

/** Which limit applies: `true` for significant digits. */
function usesSignificant(value: Decimal, options: DigitOptions): boolean {
  if (options.maximumSignificant === undefined) return false
  if (options.maximumFraction === undefined) return true
  const significantEnd =
    options.maximumSignificant - (value.digits ? value.point : 1)
  const moreSignificant = significantEnd > options.maximumFraction
  return options.roundingPriority === 'lessPrecision'
    ? !moreSignificant
    : moreSignificant
}

export function roundDecimal(value: Decimal, options: DigitOptions): Decimal {
  return usesSignificant(value, options)
    ? roundToSignificant(
        value,
        options.maximumSignificant ?? 21,
        options.roundingMode,
      )
    : roundToFraction(
        value,
        options.maximumFraction ?? 0,
        options.roundingMode,
        options.roundingIncrement,
      )
}

/** Round and split; the digits have no grouping yet. */
export function formatDigits(
  value: Decimal,
  options: DigitOptions,
): [integer: string, fraction: string] {
  const rounded = roundDecimal(value, options)
  const minimumFraction = usesSignificant(value, options)
    ? Math.max(
        (options.minimumSignificant ?? 1) -
          (rounded.digits ? rounded.point : 1),
        0,
      )
    : (options.minimumFraction ?? 0)
  const [integer, fraction] = toDigits(
    rounded,
    options.minimumInteger,
    minimumFraction,
  )
  const strip =
    options.trailingZeroDisplay === 'stripIfInteger' && /^0*$/.test(fraction)
  return [integer, strip ? '' : fraction]
}
