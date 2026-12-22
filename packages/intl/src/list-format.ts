/// <reference lib="es2021.intl" preserve="true" />
import type { ListPatterns } from './locale-data.js'
import type { LocalesArgument } from './locales.js'
import { resolveLocale, supportedLocales } from './locales.js'
import type { FormatPart } from './options.js'
import {
  getOption,
  joinParts,
  splitPlaceholders,
  toOptions,
  WIDTHS,
} from './options.js'

export class ListFormat {
  private readonly locale: string
  private readonly type: 'conjunction' | 'disjunction' | 'unit'
  private readonly style: 'long' | 'short' | 'narrow'
  private readonly patterns: ListPatterns

  constructor(locales?: LocalesArgument, options?: Intl.ListFormatOptions) {
    const { locale, resources } = resolveLocale(locales)
    const source = toOptions(options)
    this.locale = locale
    this.type = getOption(
      source,
      'type',
      ['conjunction', 'disjunction', 'unit'],
      'conjunction',
    )
    this.style = getOption(source, 'style', WIDTHS, 'long')
    this.patterns = resources.get('list')[this.type][WIDTHS.indexOf(this.style)]
  }

  static supportedLocalesOf(locales?: LocalesArgument): string[] {
    return supportedLocales(locales)
  }

  format(list: Iterable<string>): string {
    return joinParts(this.formatToParts(list))
  }

  formatToParts(list: Iterable<string>): FormatPart[] {
    const items: FormatPart[] = []
    for (const value of list ?? []) {
      if (typeof value !== 'string') {
        throw new TypeError('Iterable yielded a value which is not a string')
      }
      items.push({ type: 'element', value })
    }
    if (items.length < 2) return items
    const [start, middle, end, pair] = this.patterns
    if (items.length === 2) return combine(pair, [items[0]], [items[1]])
    let result = combine(
      end,
      [items[items.length - 2]],
      [items[items.length - 1]],
    )
    for (let index = items.length - 3; index >= 0; index--) {
      result = combine(index === 0 ? start : middle, [items[index]], result)
    }
    return result
  }

  resolvedOptions(): Intl.ResolvedListFormatOptions {
    return { locale: this.locale, type: this.type, style: this.style }
  }

  get [Symbol.toStringTag](): string {
    return 'Intl.ListFormat'
  }
}

function combine(
  pattern: string,
  first: FormatPart[],
  second: FormatPart[],
): FormatPart[] {
  return splitPlaceholders(pattern).flatMap((piece) =>
    piece === 0
      ? first
      : piece === 1
        ? second
        : [{ type: 'literal', value: String(piece) }],
  )
}
