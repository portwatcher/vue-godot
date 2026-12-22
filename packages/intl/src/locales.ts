import { clearFormatters } from './formatter-cache.js'
import type { LocaleData, LocaleSections } from './locale-data.js'

/** The parsed data of one locale. A section is parsed when it is first used. */
export class LocaleResources {
  readonly locale: string
  private readonly source: LocaleData
  private readonly sections: Partial<LocaleSections> = {}

  constructor(source: LocaleData) {
    this.locale = source.locale
    this.source = source
  }

  get<K extends keyof LocaleSections>(section: K): LocaleSections[K] {
    let value: LocaleSections[K] | undefined = this.sections[section]
    if (value === undefined) {
      value = JSON.parse(this.source[section]) as LocaleSections[K]
      this.sections[section] = value
    }
    return value
  }
}

const registered = new Map<string, LocaleResources>()
let defaultLocale: string | undefined

/** Add locale data. The first locale is the default until one is set. */
export function registerLocales(locales: LocaleData[]): void {
  for (const data of locales) {
    registered.set(data.locale, new LocaleResources(data))
  }
  clearFormatters()
}

export function registeredLocales(): string[] {
  return [...registered.keys()]
}

export function setDefaultLocale(tag: string | undefined): void {
  defaultLocale = tag
  clearFormatters()
}

export interface ParsedLocale {
  /** Language, script, region and variants, without extensions. */
  base: string
  language: string
  script?: string
  region?: string
  /** Unicode extension keywords, such as `hc` and `kn`. */
  keywords: Record<string, string>
}

const LANGUAGE_ALIASES: Record<string, string> = {
  iw: 'he',
  in: 'id',
  ji: 'yi',
  tl: 'fil',
}

export function parseLocale(tag: string): ParsedLocale {
  const invalid = () =>
    new RangeError(`Incorrect locale information provided: ${tag}`)
  const parts = tag.toLowerCase().split('-')
  let index = 0
  let language = parts[index++]
  if (!/^([a-z]{2,3}|[a-z]{5,8})$/.test(language)) throw invalid()
  language = LANGUAGE_ALIASES[language] ?? language
  const base = [language]
  let script: string | undefined
  let region: string | undefined
  if (/^[a-z]{4}$/.test(parts[index] ?? '')) {
    script = parts[index][0].toUpperCase() + parts[index++].slice(1)
    base.push(script)
  }
  if (/^([a-z]{2}|\d{3})$/.test(parts[index] ?? '')) {
    region = parts[index++].toUpperCase()
    base.push(region)
  }
  while (/^([a-z\d]{5,8}|\d[a-z\d]{3})$/.test(parts[index] ?? '')) {
    base.push(parts[index++])
  }
  const keywords: Record<string, string> = {}
  while (index < parts.length) {
    const singleton = parts[index++]
    if (!/^[a-z\d]$/.test(singleton)) throw invalid()
    const start = index
    let key = ''
    while (
      index < parts.length &&
      /^[a-z\d]{1,8}$/.test(parts[index]) &&
      (parts[index].length > 1 || singleton === 'x')
    ) {
      const part = parts[index++]
      if (singleton !== 'u') continue
      if (part.length === 2) keywords[(key = part)] = ''
      else if (key) keywords[key] += (keywords[key] ? '-' : '') + part
    }
    if (index === start) throw invalid()
  }
  return { base: base.join('-'), language, script, region, keywords }
}

export type LocalesArgument =
  | string
  | Intl.Locale
  | readonly (string | Intl.Locale)[]

/** The spec's CanonicalizeLocaleList; keeps Unicode extensions. */
export function canonicalizeLocales(locales?: LocalesArgument): string[] {
  if (locales === undefined) return []
  if (locales === null) throw new TypeError('Cannot convert null to object')
  const list = Array.isArray(locales)
    ? (locales as readonly (string | Intl.Locale)[])
    : [locales as string | Intl.Locale]
  const result: string[] = []
  for (const entry of list) {
    if (
      typeof entry !== 'string' &&
      (typeof entry !== 'object' || entry === null)
    ) {
      throw new TypeError('Language ID should be string or object.')
    }
    const text = String(entry)
    const parsed = parseLocale(text)
    const extension = /-[a-z\d]-.*$/i.exec(text)
    const tag = parsed.base + (extension ? extension[0].toLowerCase() : '')
    if (!result.includes(tag)) result.push(tag)
  }
  return result
}

const TRADITIONAL_REGIONS = ['TW', 'HK', 'MO']

/** The registered data that fits a tag best, by its parents. */
function lookup({
  base,
  language,
  script,
  region,
}: ParsedLocale): LocaleResources | undefined {
  const candidates = [base]
  if (
    language === 'zh' &&
    !script &&
    region &&
    TRADITIONAL_REGIONS.includes(region)
  ) {
    candidates.push(`zh-Hant-${region}`, 'zh-Hant')
  }
  for (let tag = base; tag.includes('-'); ) {
    tag = tag.slice(0, tag.lastIndexOf('-'))
    candidates.push(tag)
  }
  for (const candidate of candidates) {
    const found = registered.get(candidate)
    if (found) return found
  }
  return undefined
}

export interface ResolvedLocale {
  locale: string
  keywords: Record<string, string>
  resources: LocaleResources
}

export function resolveLocale(locales?: LocalesArgument): ResolvedLocale {
  const requested = canonicalizeLocales(locales)
  if (defaultLocale) requested.push(defaultLocale)
  for (const tag of requested) {
    const parsed = parseLocale(tag)
    const resources = lookup(parsed)
    if (resources)
      return { locale: parsed.base, keywords: parsed.keywords, resources }
  }
  const first = registered.values().next().value
  if (!first) {
    throw new RangeError(
      'No locale data is registered. Pass it to installIntl({ locales: [...] }).',
    )
  }
  return { locale: first.locale, keywords: {}, resources: first }
}

/** `supportedLocalesOf` of every Intl constructor. */
export function supportedLocales(locales?: LocalesArgument): string[] {
  return canonicalizeLocales(locales).filter((tag) => lookup(parseLocale(tag)))
}
