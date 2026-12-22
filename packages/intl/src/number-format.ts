import core from './core-data.js'
import type { Decimal, NumericInput } from './decimal.js'
import { magnitude, shift, toDecimal } from './decimal.js'
import type { NumberData, PluralCategory, PluralText } from './locale-data.js'
import type { LocaleResources, LocalesArgument } from './locales.js'
import { resolveLocale, supportedLocales } from './locales.js'
import type { DigitOptions, Notation } from './number-digits.js'
import {
  formatDigits,
  resolveDigitOptions,
  roundDecimal,
} from './number-digits.js'
import type { FormatPart } from './options.js'
import {
  getOption,
  joinParts,
  splitPlaceholders,
  toOptions,
  WIDTHS,
} from './options.js'
import { pluralText, selectPlural } from './plural-rules.js'

const enum SymbolIndex {
  Decimal,
  Group,
  Percent,
  Plus,
  Minus,
  Exponent,
  Infinity,
  NaN,
  Approximately,
  Range,
}

const STYLES = ['decimal', 'percent', 'currency', 'unit'] as const
const SIGN_DISPLAYS = [
  'auto',
  'never',
  'always',
  'exceptZero',
  'negative',
] as const
const NBSP = '\u00a0'

let currencyDigits: Record<string, number> | undefined

export function defaultCurrencyDigits(currency: string): number {
  if (!currencyDigits) {
    currencyDigits = {}
    for (const [digits, codes] of Object.entries(core.currencyDigits)) {
      for (const code of codes.split(' ')) currencyDigits[code] = Number(digits)
    }
  }
  return currencyDigits[currency] ?? 2
}

/** A number and the texts next to it, without a currency name or a unit. */
interface Layers {
  prefix: FormatPart[]
  number: FormatPart[]
  suffix: FormatPart[]
  category: PluralCategory
}

interface Affixes {
  prefix: string
  suffix: string
  /** The accounting style has its own negative form. */
  negative?: Affixes
}

/** Split `¤#,##0.00;(¤#,##0.00)` around its digits. */
function parsePattern(pattern: string): Affixes {
  const [positive, negative] = pattern.split(';')
  const split = (text: string): Affixes => {
    const match = /^([^#0]*)[#0,.]+(.*)$/.exec(text)
    return { prefix: match?.[1] ?? '', suffix: match?.[2] ?? '' }
  }
  return negative
    ? { ...split(positive), negative: split(negative) }
    : split(positive)
}

type UseGrouping = 'always' | 'auto' | 'min2' | false

function resolveGrouping(options: object, notation: Notation): UseGrouping {
  const value = (options as Record<string, unknown>).useGrouping
  const fallback: UseGrouping = notation === 'compact' ? 'min2' : 'auto'
  if (value === undefined || value === 'true' || value === 'false')
    return fallback
  if (value === true) return 'always'
  if (!value) return false
  return getOption(
    options,
    'useGrouping',
    ['always', 'auto', 'min2'] as const,
    fallback,
  )
}

export class NumberFormat {
  private readonly locale: string
  private readonly resources: LocaleResources
  private readonly style: (typeof STYLES)[number]
  private readonly currency?: string
  private readonly currencyDisplay: 'code' | 'symbol' | 'narrowSymbol' | 'name'
  private readonly currencySign: 'standard' | 'accounting'
  private readonly unit?: string
  private readonly unitDisplay: 'long' | 'short' | 'narrow'
  private readonly notation: Notation
  private readonly compactDisplay: 'short' | 'long'
  private readonly signDisplay: (typeof SIGN_DISPLAYS)[number]
  private readonly useGrouping: UseGrouping
  private readonly digits: DigitOptions
  private affixes?: Affixes
  private bound?: (value: NumericInput) => string

  constructor(locales?: LocalesArgument, options?: Intl.NumberFormatOptions) {
    const { locale, resources } = resolveLocale(locales)
    const source = toOptions(options)
    this.locale = locale
    this.resources = resources
    this.style = getOption(source, 'style', STYLES, 'decimal')
    const currency = getOption(source, 'currency', undefined, undefined)
    if (currency !== undefined && !/^[a-z]{3}$/i.test(currency)) {
      throw new RangeError(`Invalid currency code : ${currency}`)
    }
    if (this.style === 'currency') {
      if (!currency)
        throw new TypeError('Currency code is required with currency style.')
      this.currency = currency.toUpperCase()
    }
    this.currencyDisplay = getOption(
      source,
      'currencyDisplay',
      ['code', 'symbol', 'narrowSymbol', 'name'],
      'symbol',
    )
    this.currencySign = getOption(
      source,
      'currencySign',
      ['standard', 'accounting'],
      'standard',
    )
    const unit = getOption(source, 'unit', undefined, undefined)
    this.unitDisplay = getOption(source, 'unitDisplay', WIDTHS, 'short')
    if (this.style === 'unit') {
      if (!unit) throw new TypeError('Unit is required with unit style.')
      this.unit = unit
    }
    if (unit !== undefined && !this.isKnownUnit(unit)) {
      throw new RangeError(
        `Invalid unit argument for Intl.NumberFormat() '${unit}'`,
      )
    }
    this.notation = getOption(
      source,
      'notation',
      ['standard', 'scientific', 'engineering', 'compact'],
      'standard',
    )
    const digits =
      this.currency && this.notation === 'standard'
        ? defaultCurrencyDigits(this.currency)
        : 0
    this.digits = resolveDigitOptions(
      source,
      digits,
      this.currency && this.notation === 'standard'
        ? digits
        : this.style === 'percent'
          ? 0
          : 3,
      this.notation,
    )
    this.compactDisplay = getOption(
      source,
      'compactDisplay',
      ['short', 'long'],
      'short',
    )
    this.useGrouping = resolveGrouping(source, this.notation)
    this.signDisplay = getOption(source, 'signDisplay', SIGN_DISPLAYS, 'auto')
  }

  static supportedLocalesOf(locales?: LocalesArgument): string[] {
    return supportedLocales(locales)
  }

  private get data(): NumberData {
    return this.resources.get('number')
  }

  /** A percent sign from the number pattern, and not a spelled-out unit. */
  private get isPercent(): boolean {
    return (
      this.style === 'percent' ||
      (this.unit === 'percent' && this.unitDisplay !== 'long')
    )
  }

  private isKnownUnit(unit: string): boolean {
    const { units } = this.data
    const [amount, per, ...rest] = unit.split('-per-')
    return (
      unit in units || (amount in units && per in units && rest.length === 0)
    )
  }

  /** A function that keeps its formatter, as in browsers. */
  get format(): (value: NumericInput) => string {
    return (this.bound ??= (value) => joinParts(this.formatToParts(value)))
  }

  formatToParts(value?: NumericInput): FormatPart[] {
    return this.build(toDecimal(value))
  }

  formatRange(start: NumericInput, end: NumericInput): string {
    return joinParts(this.formatRangeToParts(start, end))
  }

  formatRangeToParts(start: NumericInput, end: NumericInput): FormatPart[] {
    if (start === undefined || end === undefined)
      throw new TypeError('Invalid range')
    const from = this.layers(toDecimal(start))
    const to = this.layers(toDecimal(end))
    if (from.number.concat(to.number).some((part) => part.type === 'nan')) {
      throw new RangeError('Invalid argument, start or end is NaN')
    }
    const { symbols } = this.data
    const tag = (parts: FormatPart[], source: string) =>
      parts.map((part) => ({ ...part, source }))
    const inner = ({ prefix, number, suffix }: Layers) => [
      ...prefix,
      ...number,
      ...suffix,
    ]
    if (joinParts(inner(from)) === joinParts(inner(to))) {
      const sign = {
        type: 'approximatelySign',
        value: symbols[SymbolIndex.Approximately],
      }
      return tag(this.wrap([sign, ...inner(from)], from.category), 'shared')
    }
    // ICU writes the text around both numbers once, when it is longer than one character.
    const around = ({ prefix, suffix }: Layers) => [
      joinParts(prefix),
      joinParts(suffix),
    ]
    const affixes = around(from)
    const collapse =
      affixes.join('\n') === around(to).join('\n') &&
      Array.from(affixes.join('')).length > 1
    const repeats =
      from.number.some((part) => part.type.startsWith('exponent')) ||
      (!collapse && affixes.concat(around(to)).join('') !== '')
    const separator = symbols[SymbolIndex.Range].replace(/\{\d\}/g, '')
    const literal = {
      type: 'literal',
      value: repeats && !/^\s/.test(separator) ? ` ${separator} ` : separator,
      source: 'shared',
    }
    const parts = [
      ...(collapse ? tag(from.prefix, 'shared') : []),
      ...tag(collapse ? from.number : inner(from), 'startRange'),
      literal,
      ...tag(collapse ? to.number : inner(to), 'endRange'),
      ...(collapse ? tag(from.suffix, 'shared') : []),
    ]
    const category =
      this.resources.get('plural').ranges[`${from.category} ${to.category}`] ??
      to.category
    return this.wrap(parts, category).map((part) => ({
      source: 'shared',
      ...part,
    }))
  }

  private build(input: Decimal): FormatPart[] {
    const { prefix, number, suffix, category } = this.layers(input)
    return this.wrap([...prefix, ...number, ...suffix], category)
  }

  private layers(input: Decimal): Layers {
    const value = this.style === 'percent' ? shift(input, 2) : input
    const { symbols } = this.data
    if (value.kind !== 'finite') {
      const number =
        value.kind === 'nan'
          ? { type: 'nan', value: symbols[SymbolIndex.NaN] }
          : { type: 'infinity', value: symbols[SymbolIndex.Infinity] }
      const sign = this.sign(value.negative, value.kind === 'nan')
      return this.decorate([number], sign, 'other')
    }

    let scaled = value
    let exponent = 0
    let compact: PluralText | undefined
    if (this.notation !== 'standard') {
      const choose = (power: number) => {
        ;[exponent, compact] = this.scale(power)
        scaled = shift(value, -exponent)
      }
      choose(magnitude(value))
      // Rounding may add a digit: 999,999 becomes 1M and not 1000K.
      const rounded = roundDecimal(scaled, this.digits)
      if (rounded.digits && magnitude(rounded) > magnitude(scaled)) {
        choose(magnitude(rounded) + exponent)
      }
    }

    const [integer, fraction] = formatDigits(scaled, this.digits)
    const parts = this.group(integer)
    if (fraction) {
      parts.push(
        { type: 'decimal', value: symbols[SymbolIndex.Decimal] },
        { type: 'fraction', value: fraction },
      )
    }
    if (this.notation === 'scientific' || this.notation === 'engineering') {
      parts.push({
        type: 'exponentSeparator',
        value: symbols[SymbolIndex.Exponent],
      })
      if (exponent < 0) {
        parts.push({
          type: 'exponentMinusSign',
          value: symbols[SymbolIndex.Minus],
        })
      }
      parts.push({ type: 'exponentInteger', value: String(Math.abs(exponent)) })
    }
    const rules = this.resources.get('plural').cardinal
    const power = compact === undefined ? 0 : exponent
    // `1 Million` follows the 1, but `Kilometer` follows the whole number.
    const compactText =
      compact &&
      pluralText(compact, selectPlural(rules, integer, fraction, power))
    const [wholeInteger, wholeFraction] = movePoint(integer, fraction, exponent)
    const category = selectPlural(rules, wholeInteger, wholeFraction, power)
    const isZero = !/[1-9]/.test(integer + fraction)
    const sign = this.sign(value.negative, isZero)
    return this.decorate(parts, sign, category, compactText)
  }

  /** The power of ten to divide by, and the compact pattern for it. */
  private scale(power: number): [number, PluralText?] {
    if (this.notation === 'scientific') return [power]
    if (this.notation === 'engineering') return [Math.floor(power / 3) * 3]
    if (power < 3) return [0]
    const { compactLong, compactShort, compactCurrency } = this.data
    const inCurrency = this.currency && this.currencyDisplay !== 'name'
    const patterns = inCurrency
      ? (compactCurrency ?? compactShort)
      : this.compactDisplay === 'long'
        ? compactLong
        : compactShort
    const index = Math.min(power - 3, patterns.length - 1)
    const pattern = patterns[index]
    const text = pluralText(pattern, 'other')
    if (text === '0') return [0]
    const zeros = /0+/.exec(text)?.[0].length ?? 1
    return [index + 3 - zeros + 1, pattern]
  }

  private group(integer: string): FormatPart[] {
    const { minimumGrouping, symbols, decimal } = this.data
    const minimum =
      this.useGrouping === 'always'
        ? 1
        : this.useGrouping === 'min2'
          ? Math.max(2, minimumGrouping)
          : minimumGrouping
    const [primary, secondary] = groupSizes(decimal)
    if (this.useGrouping === false || integer.length < primary + minimum) {
      return [{ type: 'integer', value: integer }]
    }
    const groups: string[] = []
    let end = integer.length
    let size = primary
    while (end > 0) {
      groups.unshift(integer.slice(Math.max(end - size, 0), end))
      end -= size
      size = secondary
    }
    const parts: FormatPart[] = []
    groups.forEach((value, index) => {
      if (index)
        parts.push({ type: 'group', value: symbols[SymbolIndex.Group] })
      parts.push({ type: 'integer', value })
    })
    return parts
  }

  private sign(negative: boolean, isZero: boolean): '' | '-' | '+' {
    switch (this.signDisplay) {
      case 'never':
        return ''
      case 'always':
        return negative ? '-' : '+'
      case 'exceptZero':
        return isZero ? '' : negative ? '-' : '+'
      case 'negative':
        return negative && !isZero ? '-' : ''
      default:
        return negative ? '-' : ''
    }
  }

  /** Put the sign, currency, percent sign and compact text around a number. */
  private decorate(
    number: FormatPart[],
    sign: '' | '-' | '+',
    category: PluralCategory,
    compact?: string,
  ): Layers {
    const { data } = this
    const inPattern =
      this.currency !== undefined && this.currencyDisplay !== 'name'
    let affixes = (this.affixes ??= parsePattern(
      inPattern
        ? this.currencySign === 'accounting'
          ? data.accounting
          : data.currency
        : this.isPercent && this.notation !== 'compact'
          ? data.percent
          : '0',
    ))
    // A compact currency pattern has the currency in it, and no accounting form.
    const isCompactCurrency = compact !== undefined && /¤/.test(compact)
    let signs = sign
    if (sign === '-' && affixes.negative && !isCompactCurrency) {
      affixes = affixes.negative
      signs = ''
    }
    const before: FormatPart[] = []
    const after: FormatPart[] = []
    if (signs) {
      before.push(
        signs === '-'
          ? { type: 'minusSign', value: data.symbols[SymbolIndex.Minus] }
          : { type: 'plusSign', value: data.symbols[SymbolIndex.Plus] },
      )
    }
    if (compact) {
      const { prefix, suffix } = parsePattern(compact)
      const outer = isCompactCurrency ? { prefix: '', suffix: '' } : affixes
      before.push(
        ...this.affix(outer.prefix, 'prefix', number),
        ...this.affix(prefix, 'prefix', number, 'compact'),
      )
      after.push(
        ...this.affix(suffix, 'suffix', number, 'compact'),
        ...this.affix(outer.suffix, 'suffix', number),
      )
    } else {
      before.push(...this.affix(affixes.prefix, 'prefix', number))
      after.push(...this.affix(affixes.suffix, 'suffix', number))
    }
    return { prefix: before, number, suffix: after, category }
  }

  /** Add the name of a currency or a unit. */
  private wrap(parts: FormatPart[], category: PluralCategory): FormatPart[] {
    const { data } = this
    if (this.currency && this.currencyDisplay === 'name') {
      const [name, names] = data.currencies[this.currency] ?? [this.currency]
      const text = names ? pluralText(names, category) : name
      return splitPlaceholders(pluralText(data.currencyName, category)).flatMap(
        (piece) =>
          piece === 0
            ? parts
            : [
                piece === 1
                  ? { type: 'currency', value: text }
                  : { type: 'literal', value: String(piece) },
              ],
      )
    }
    if (this.isPercent) {
      return this.notation === 'compact'
        ? this.wrapUnit(parts, category, 'percent')
        : parts
    }
    return this.unit ? this.wrapUnit(parts, category, this.unit) : parts
  }

  private wrapUnit(
    parts: FormatPart[],
    category: PluralCategory,
    unit: string,
  ): FormatPart[] {
    const { units, per } = this.data
    const width = WIDTHS.indexOf(this.unitDisplay)
    let pattern: string
    if (unit in units) pattern = pluralText(units[unit][width][0], category)
    else {
      const [amount, divisor] = unit.split('-per-')
      const text = pluralText(units[amount][width][0], category)
      const [one, perPattern] = units[divisor][width]
      pattern = perPattern
        ? perPattern.replace('{0}', text)
        : per[width]
            .replace('{0}', text)
            .replace('{1}', pluralText(one, 'one').replace('{0}', '').trim())
    }
    const result: FormatPart[] = []
    for (const piece of splitPlaceholders(pattern)) {
      if (typeof piece === 'number') result.push(...parts)
      else result.push(...labelled(piece, 'unit'))
    }
    return result
  }

  /** Turn a pattern's prefix or suffix into parts. */
  private affix(
    text: string,
    side: 'prefix' | 'suffix',
    number: FormatPart[],
    type = 'literal',
  ): FormatPart[] {
    if (!text) return []
    const parts: FormatPart[] = []
    const plain = text.replace(/'([^']*)'/g, '$1')
    for (const piece of plain.split(/([¤%])/)) {
      if (piece === '¤') {
        parts.push({ type: 'currency', value: this.currencyText() })
      } else if (piece === '%') {
        parts.push({
          type: this.unit ? 'unit' : 'percentSign',
          value: this.data.symbols[SymbolIndex.Percent],
        })
      } else if (piece) {
        parts.push(...labelled(piece, type))
      }
    }
    // CLDR currencySpacing: a letter next to a digit gets a space.
    const near = side === 'prefix' ? parts[parts.length - 1] : parts[0]
    if (near.type === 'currency' && number[0].type === 'integer') {
      const edge =
        side === 'prefix' ? near.value[near.value.length - 1] : near.value[0]
      if (!/[\p{S}\p{Z}]/u.test(edge)) {
        const space = { type: 'literal', value: NBSP }
        if (side === 'prefix') parts.push(space)
        else parts.unshift(space)
      }
    }
    return parts
  }

  private currencyText(): string {
    const code = this.currency ?? ''
    if (this.currencyDisplay === 'code') return code
    const entry = this.data.currencies[code]
    const symbol = entry?.[2] || code
    return this.currencyDisplay === 'narrowSymbol'
      ? (entry?.[3] ?? symbol)
      : symbol
  }

  resolvedOptions(): Intl.ResolvedNumberFormatOptions {
    const { digits } = this
    const result: Record<string, unknown> = {
      locale: this.locale,
      numberingSystem: 'latn',
      style: this.style,
    }
    if (this.currency) {
      result.currency = this.currency
      result.currencyDisplay = this.currencyDisplay
      result.currencySign = this.currencySign
    }
    if (this.unit) {
      result.unit = this.unit
      result.unitDisplay = this.unitDisplay
    }
    result.minimumIntegerDigits = digits.minimumInteger
    if (digits.maximumFraction !== undefined) {
      result.minimumFractionDigits = digits.minimumFraction
      result.maximumFractionDigits = digits.maximumFraction
    }
    if (digits.maximumSignificant !== undefined) {
      result.minimumSignificantDigits = digits.minimumSignificant
      result.maximumSignificantDigits = digits.maximumSignificant
    }
    result.useGrouping = this.useGrouping
    result.notation = this.notation
    if (this.notation === 'compact') result.compactDisplay = this.compactDisplay
    result.signDisplay = this.signDisplay
    result.roundingIncrement = digits.roundingIncrement
    result.roundingMode = digits.roundingMode
    result.roundingPriority = digits.roundingPriority
    result.trailingZeroDisplay = digits.trailingZeroDisplay
    return result as unknown as Intl.ResolvedNumberFormatOptions
  }

  get [Symbol.toStringTag](): string {
    return 'Intl.NumberFormat'
  }
}

/** The digits of a number times a power of ten. */
function movePoint(
  integer: string,
  fraction: string,
  power: number,
): [integer: string, fraction: string] {
  if (power >= 0) {
    return [
      integer + fraction.slice(0, power).padEnd(power, '0'),
      fraction.slice(power),
    ]
  }
  const digits = integer.padStart(1 - power, '0')
  return [digits.slice(0, power), digits.slice(power) + fraction]
}

/** The primary and secondary group size of `#,##0.###` or `#,##,##0.###`. */
function groupSizes(pattern: string): [number, number] {
  const groups = pattern.split('.')[0].split(',')
  const primary =
    groups.length > 1 ? groups[groups.length - 1].length : Infinity
  return [
    primary,
    groups.length > 2 ? groups[groups.length - 2].length : primary,
  ]
}

/** Spaces at the ends of a unit or compact text are literals. */
function labelled(text: string, type: string): FormatPart[] {
  const [, before, middle, after] =
    /^([\s\u200e\u200f]*)([^]*?)([\s\u200e\u200f]*)$/.exec(text) ?? []
  const parts: FormatPart[] = []
  if (before) parts.push({ type: 'literal', value: before })
  if (middle) parts.push({ type, value: middle })
  if (after) parts.push({ type: 'literal', value: after })
  return parts
}
