import { Collator } from './collator.js'
import type { DateInput } from './date-format.js'
import { DateTimeFormat } from './date-format.js'
import { setDefaultTimeZone } from './default-time-zone.js'
import { DisplayNames } from './display-names.js'
import { ListFormat } from './list-format.js'
import type { LocaleData } from './locale-data.js'
import { Locale } from './locale-class.js'
import type { LocalesArgument } from './locales.js'
import {
  canonicalizeLocales,
  registerLocales,
  resolveLocale,
  setDefaultLocale,
} from './locales.js'
import type { NumericInput } from './decimal.js'
import { NumberFormat } from './number-format.js'
import { PluralRules } from './plural-rules.js'
import { RelativeTimeFormat } from './relative-time-format.js'
import { Segmenter } from './segmenter.js'
import { timeZoneNames } from './time-zone.js'

type Constructor = new (...args: never[]) => object

/** `Intl.NumberFormat()` works without `new`, as three constructors do in the spec. */
function callable<T extends Constructor>(type: T): T {
  return new Proxy(type, {
    apply: (target, _self, args) => Reflect.construct(target, args),
  })
}

function supportedValuesOf(key: string): string[] {
  const { resources } = resolveLocale()
  switch (key) {
    case 'calendar':
      return ['gregory']
    case 'collation':
      return ['default']
    case 'numberingSystem':
      return ['latn']
    case 'currency':
      return Object.keys(resources.get('number').currencies).sort()
    case 'unit':
      return Object.keys(resources.get('number').units)
        .filter((unit) => !unit.includes('-per-'))
        .sort()
    case 'timeZone':
      return timeZoneNames().filter(
        (name) => name.includes('/') && !name.startsWith('Etc/'),
      )
  }
  throw new RangeError(`Invalid key : ${key}`)
}

/** An `Intl` object that uses the registered locales. */
export const GodotIntl = {
  Collator: callable(Collator),
  DateTimeFormat: callable(DateTimeFormat),
  DisplayNames,
  ListFormat,
  Locale,
  NumberFormat: callable(NumberFormat),
  PluralRules,
  RelativeTimeFormat,
  Segmenter,
  getCanonicalLocales: (locales?: LocalesArgument): string[] =>
    canonicalizeLocales(locales),
  supportedValuesOf,
}

export interface InstallIntlOptions {
  /** Data from `@vue-godot/intl/locales/<locale>`. */
  locales: LocaleData[]
  /** The locale for calls without one. The default is `navigator.language`. */
  defaultLocale?: string
  /** The IANA time zone for calls without one. The default is the device's zone. */
  timeZone?: string
}

const formatters = new Map<string, unknown>()

/** `toLocaleString` often runs in lists, so its formatters are kept. */
function cached<T>(
  kind: string,
  locales: unknown,
  options: unknown,
  create: () => T,
): T {
  const key = `${kind}|${String(locales)}|${options === undefined ? '' : JSON.stringify(options)}`
  let value = formatters.get(key) as T | undefined
  if (value === undefined) {
    if (formatters.size >= 100) formatters.clear()
    formatters.set(key, (value = create()))
  }
  return value
}

function define(
  target: object,
  name: string,
  value: (...args: never[]) => unknown,
): void {
  Object.defineProperty(target, name, {
    value,
    writable: true,
    configurable: true,
  })
}

function installLocaleMethods(): void {
  const formatNumber = function (
    this: NumericInput,
    locales?: LocalesArgument,
    options?: Intl.NumberFormatOptions,
  ): string {
    return cached(
      'n',
      locales,
      options,
      () => new NumberFormat(locales, options),
    ).format(this.valueOf() as NumericInput)
  }
  define(Number.prototype, 'toLocaleString', formatNumber)
  define(BigInt.prototype, 'toLocaleString', formatNumber)

  const dateMethod = (
    required: 'date' | 'time' | 'any',
    defaults: 'date' | 'time' | 'all',
  ) =>
    function (
      this: Date,
      locales?: LocalesArgument,
      options?: Intl.DateTimeFormatOptions,
    ): string {
      const time: DateInput = this.getTime()
      if (Number.isNaN(time)) return 'Invalid Date'
      const create = () =>
        new DateTimeFormat(locales, options, required, defaults)
      return cached(defaults, locales, options, create).format(time)
    }
  define(Date.prototype, 'toLocaleString', dateMethod('any', 'all'))
  define(Date.prototype, 'toLocaleDateString', dateMethod('date', 'date'))
  define(Date.prototype, 'toLocaleTimeString', dateMethod('time', 'time'))

  define(
    String.prototype,
    'localeCompare',
    function (
      this: string,
      other: string,
      locales?: LocalesArgument,
      options?: Intl.CollatorOptions,
    ): number {
      const create = () => new Collator(locales, options)
      return cached('c', locales, options, create).compare(
        String(this),
        String(other),
      )
    },
  )
}

function deviceLocale(): string | undefined {
  const { navigator } = globalThis as { navigator?: { language?: unknown } }
  return typeof navigator?.language === 'string'
    ? navigator.language
    : undefined
}

/**
 * Set `globalThis.Intl` and the `toLocale…String` methods. Call it again to add
 * locales or to change the default locale and time zone.
 */
export function installIntl(options: InstallIntlOptions): void {
  registerLocales(options.locales)
  setDefaultLocale(
    canonicalizeLocales(options.defaultLocale ?? deviceLocale())[0],
  )
  setDefaultTimeZone(options.timeZone)
  formatters.clear()
  Object.defineProperty(globalThis, 'Intl', {
    value: GodotIntl,
    writable: true,
    configurable: true,
  })
  installLocaleMethods()
}
