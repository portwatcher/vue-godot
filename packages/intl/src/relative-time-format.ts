import type { LocaleResources, LocalesArgument } from './locales.js'
import { resolveLocale, supportedLocales } from './locales.js'
import { NumberFormat } from './number-format.js'
import type { FormatPart } from './options.js'
import {
  getOption,
  joinParts,
  splitPlaceholders,
  toOptions,
  WIDTHS,
} from './options.js'
import { PluralRules, pluralText } from './plural-rules.js'

export class RelativeTimeFormat {
  private readonly locale: string
  private readonly resources: LocaleResources
  private readonly style: 'long' | 'short' | 'narrow'
  private readonly numeric: 'always' | 'auto'
  private readonly numbers: NumberFormat
  private readonly plurals: PluralRules

  constructor(
    locales?: LocalesArgument,
    options?: Intl.RelativeTimeFormatOptions,
  ) {
    const { locale, resources } = resolveLocale(locales)
    const source = toOptions(options)
    this.locale = locale
    this.resources = resources
    this.style = getOption(source, 'style', WIDTHS, 'long')
    this.numeric = getOption(source, 'numeric', ['always', 'auto'], 'always')
    this.numbers = new NumberFormat(locale)
    this.plurals = new PluralRules(locale)
  }

  static supportedLocalesOf(locales?: LocalesArgument): string[] {
    return supportedLocales(locales)
  }

  format(value: number, unit: Intl.RelativeTimeFormatUnit): string {
    return joinParts(this.formatToParts(value, unit))
  }

  formatToParts(
    value: number,
    unit: Intl.RelativeTimeFormatUnit,
  ): FormatPart[] {
    const number = Number(value)
    if (!Number.isFinite(number)) {
      throw new RangeError('Invalid time value')
    }
    const singular = String(unit).replace(/s$/, '')
    const data = this.resources.get('relative')
    if (!Object.prototype.hasOwnProperty.call(data, singular)) {
      throw new RangeError(`Invalid unit argument for format() '${unit}'`)
    }
    const [past, future, named] = data[singular][WIDTHS.indexOf(this.style)]
    if (this.numeric === 'auto') {
      const name = named[Object.is(number, -0) ? '0' : String(number)]
      if (name !== undefined) return [{ type: 'literal', value: name }]
    }
    const amount = Math.abs(number)
    const isPast = number < 0 || Object.is(number, -0)
    const pattern = pluralText(
      isPast ? past : future,
      this.plurals.select(amount),
    )
    return splitPlaceholders(pattern).flatMap((piece) =>
      typeof piece === 'string'
        ? [{ type: 'literal', value: piece }]
        : this.numbers
            .formatToParts(amount)
            .map((part) => ({ ...part, unit: singular })),
    )
  }

  resolvedOptions(): Intl.ResolvedRelativeTimeFormatOptions {
    return {
      locale: this.locale,
      style: this.style,
      numeric: this.numeric,
      numberingSystem: 'latn',
    }
  }

  get [Symbol.toStringTag](): string {
    return 'Intl.RelativeTimeFormat'
  }
}
