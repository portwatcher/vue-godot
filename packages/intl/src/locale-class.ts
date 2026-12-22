import { parseLocale } from './locales.js'

/** The parts of `Intl.Locale` that need no extra data. */
export class Locale {
  readonly baseName: string
  readonly language: string
  readonly script: string | undefined
  readonly region: string | undefined
  readonly hourCycle: string | undefined
  readonly calendar: string | undefined
  readonly collation: string | undefined
  readonly numberingSystem: string | undefined
  readonly caseFirst: string | undefined
  readonly numeric: boolean
  private readonly text: string

  constructor(tag: string | Locale, options: Intl.LocaleOptions = {}) {
    if (typeof tag !== 'string' && !(tag instanceof Locale)) {
      throw new TypeError(
        "First argument to Intl.Locale constructor can't be empty or missing",
      )
    }
    const parsed = parseLocale(String(tag))
    const language = options.language ?? parsed.language
    const script = options.script ?? parsed.script
    const region = options.region ?? parsed.region
    const variants = parsed.base
      .split('-')
      .filter(
        (part, index) =>
          index > 0 && part !== parsed.script && part !== parsed.region,
      )
    const base = parseLocale(
      [language, script, region, ...variants].filter(Boolean).join('-'),
    )
    const keywords: Record<string, string> = { ...parsed.keywords }
    const set = (key: string, value: string | undefined) => {
      if (value !== undefined) keywords[key] = value
    }
    set('ca', options.calendar)
    set('co', options.collation)
    set('hc', options.hourCycle)
    set('kf', options.caseFirst)
    set(
      'kn',
      options.numeric === undefined
        ? undefined
        : options.numeric
          ? ''
          : 'false',
    )
    set('nu', options.numberingSystem)

    this.baseName = base.base
    this.language = base.language
    this.script = base.script
    this.region = base.region
    this.calendar = keywords.ca
    this.collation = keywords.co
    this.hourCycle = keywords.hc
    this.caseFirst = keywords.kf
    this.numeric = keywords.kn !== undefined && keywords.kn !== 'false'
    this.numberingSystem = keywords.nu
    const extension = Object.keys(keywords)
      .sort()
      .map((key) => `-${key}${keywords[key] ? `-${keywords[key]}` : ''}`)
      .join('')
    this.text = this.baseName + (extension ? `-u${extension}` : '')
  }

  toString(): string {
    return this.text
  }

  get [Symbol.toStringTag](): string {
    return 'Intl.Locale'
  }
}
