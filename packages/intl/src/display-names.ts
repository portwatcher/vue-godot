import type { LocaleResources, LocalesArgument } from './locales.js'
import { parseLocale, resolveLocale, supportedLocales } from './locales.js'
import { getOption, toOptions, WIDTHS } from './options.js'

const TYPES = ['region', 'language', 'script', 'currency'] as const
type NameType = (typeof TYPES)[number]

export class DisplayNames {
  private readonly locale: string
  private readonly resources: LocaleResources
  private readonly type: NameType
  private readonly style: 'long' | 'short' | 'narrow'
  private readonly fallback: 'code' | 'none'
  private readonly languageDisplay: 'dialect' | 'standard'

  constructor(
    locales: LocalesArgument | undefined,
    options: Intl.DisplayNamesOptions,
  ) {
    const { locale, resources } = resolveLocale(locales)
    if (options === undefined)
      throw new TypeError('Cannot convert undefined to object')
    const source = toOptions(options)
    this.locale = locale
    this.resources = resources
    this.style = getOption(source, 'style', WIDTHS, 'long')
    const type = getOption(source, 'type', TYPES, undefined)
    if (type === undefined)
      throw new TypeError('Required option "type" must not be undefined')
    this.type = type
    this.fallback = getOption(source, 'fallback', ['code', 'none'], 'code')
    this.languageDisplay = getOption(
      source,
      'languageDisplay',
      ['dialect', 'standard'],
      'dialect',
    )
  }

  static supportedLocalesOf(locales?: LocalesArgument): string[] {
    return supportedLocales(locales)
  }

  of(code: string): string | undefined {
    const text = String(code)
    const canonical = this.canonicalize(text)
    return (
      this.find(canonical) ?? (this.fallback === 'code' ? canonical : undefined)
    )
  }

  private canonicalize(code: string): string {
    const valid = {
      region: /^([a-z]{2}|\d{3})$/i,
      script: /^[a-z]{4}$/i,
      currency: /^[a-z]{3}$/i,
      language: /^[a-z]{2,8}(-[a-z\d]+)*$/i,
    }[this.type]
    if (!valid.test(code))
      throw new RangeError(`Invalid argument to Intl.DisplayNames.of: ${code}`)
    switch (this.type) {
      case 'language':
        return parseLocale(code).base
      case 'script':
        return code[0].toUpperCase() + code.slice(1).toLowerCase()
      default:
        return code.toUpperCase()
    }
  }

  private find(code: string): string | undefined {
    if (this.type === 'currency') {
      const entry = this.resources.get('number').currencies[code]
      if (!entry || code === 'XXX') return undefined
      if (this.style === 'long') return entry[0]
      const symbol = entry[2] || code
      return this.style === 'narrow' ? (entry[3] ?? symbol) : symbol
    }
    const names = this.resources.get('names')
    if (this.type === 'region') return names.region[code]
    if (this.type === 'script') return names.script[code]

    const { language, script, region } = parseLocale(code)
    let base = names.language[language]
    const details: string[] = []
    let rest = [script, region]
    if (this.languageDisplay === 'dialect') {
      if (names.language[code]) return names.language[code]
      const known = script && region ? undefined : (script ?? region)
      const name = known && names.language[`${language}-${known}`]
      if (name) {
        base = name
        rest = []
      }
    }
    if (base === undefined) return undefined
    for (const part of rest) {
      if (part)
        details.push(
          (part.length === 4 ? names.script : names.region)[part] ?? part,
        )
    }
    if (details.length === 0) return base
    const joined = details.reduce((first, second) =>
      names.separator.replace('{0}', first).replace('{1}', second),
    )
    return names.pattern.replace('{0}', base).replace('{1}', joined)
  }

  resolvedOptions(): Intl.ResolvedDisplayNamesOptions {
    return {
      locale: this.locale,
      style: this.style,
      type: this.type,
      fallback: this.fallback,
      ...(this.type === 'language'
        ? { languageDisplay: this.languageDisplay }
        : {}),
    }
  }

  get [Symbol.toStringTag](): string {
    return 'Intl.DisplayNames'
  }
}
