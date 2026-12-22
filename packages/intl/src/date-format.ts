import type { IntervalField } from './date-interval.js'
import { INTERVAL_FIELDS, intervalPattern } from './date-interval.js'
import type { PatternItem } from './date-pattern.js'
import {
  combine,
  parsePattern,
  PatternGenerator,
  skeletonOf,
} from './date-pattern.js'
import { defaultTimeZone } from './default-time-zone.js'
import type { DateData, NameWidths, ZoneNames } from './locale-data.js'
import type { LocaleResources, LocalesArgument } from './locales.js'
import { resolveLocale, supportedLocales } from './locales.js'
import type { FormatPart, Width } from './options.js'
import {
  getBooleanOption,
  getNumberOption,
  getOption,
  joinParts,
  toOptions,
  WIDTHS,
} from './options.js'
import {
  canonicalTimeZone,
  cldrZone,
  metazone,
  zoneOffset,
} from './time-zone.js'

type HourCycle = 'h11' | 'h12' | 'h23' | 'h24'
type Style = 'full' | 'long' | 'medium' | 'short'
type Defaults = 'date' | 'time' | 'all'

const STYLES: readonly Style[] = ['full', 'long', 'medium', 'short']
const NUMERIC = ['2-digit', 'numeric'] as const
const MONTHS = ['2-digit', 'numeric', 'narrow', 'short', 'long'] as const
const ZONE_NAMES = [
  'short',
  'long',
  'shortOffset',
  'longOffset',
  'shortGeneric',
  'longGeneric',
] as const
const HOUR_LETTERS: Record<HourCycle, string> = {
  h11: 'K',
  h12: 'h',
  h23: 'H',
  h24: 'k',
}
const WIDTH_LENGTH: Record<Width, number> = { short: 3, long: 4, narrow: 5 }
const PART_TYPES: Record<string, string> = {
  G: 'era',
  y: 'year',
  M: 'month',
  L: 'month',
  E: 'weekday',
  c: 'weekday',
  d: 'day',
  a: 'dayPeriod',
  B: 'dayPeriod',
  h: 'hour',
  H: 'hour',
  k: 'hour',
  K: 'hour',
  m: 'minute',
  s: 'second',
  S: 'fractionalSecond',
  z: 'timeZoneName',
  v: 'timeZoneName',
  O: 'timeZoneName',
}
const COMPONENTS = [
  'weekday',
  'era',
  'year',
  'month',
  'day',
  'dayPeriod',
  'hour',
  'minute',
  'second',
  'fractionalSecondDigits',
  'timeZoneName',
] as const

export type DateInput = Date | number | undefined

/** A date in the wall-clock time of a zone. */
interface LocalDate {
  time: number
  offset: number
  daylight: boolean
  era: number
  year: number
  month: number
  day: number
  weekday: number
  hour: number
  minute: number
  second: number
  millisecond: number
}

const generators = new WeakMap<DateData, PatternGenerator>()

function generatorFor(resources: LocaleResources): PatternGenerator {
  const data = resources.get('date')
  let generator = generators.get(data)
  if (!generator) {
    generator = new PatternGenerator(data, resources.get('number').symbols[0])
    generators.set(data, generator)
  }
  return generator
}

export class DateTimeFormat {
  private readonly locale: string
  private readonly resources: LocaleResources
  private readonly timeZone: string
  private readonly pattern: string
  private readonly items: PatternItem[]
  private readonly dateStyle?: Style
  private readonly timeStyle?: Style
  private readonly requested: Record<string, unknown> = {}
  private bound?: (date?: DateInput) => string

  constructor(
    locales?: LocalesArgument,
    options?: Intl.DateTimeFormatOptions,
    /** For the `toLocale…String` methods. */
    required: Defaults | 'any' = 'any',
    defaults: Defaults = 'date',
  ) {
    const { locale, keywords, resources } = resolveLocale(locales)
    const source = toOptions(options)
    this.locale = locale
    this.resources = resources
    const data = resources.get('date')

    const hour12 = getBooleanOption(source, 'hour12')
    let hourCycle = getOption(
      source,
      'hourCycle',
      ['h11', 'h12', 'h23', 'h24'] as const,
      /^h(11|12|23|24)$/.test(keywords.hc ?? '')
        ? (keywords.hc as HourCycle)
        : undefined,
    )
    if (hour12 !== undefined) {
      hourCycle = hour12 ? 'h12' : 'h23'
    }
    const zone = getOption(source, 'timeZone', undefined, undefined)
    this.timeZone =
      zone === undefined ? defaultTimeZone() : canonicalTimeZone(zone)

    const requested = this.requested
    const read = <T extends string>(
      name: string,
      allowed: readonly T[],
    ): T | undefined => {
      const value = getOption(source, name, allowed, undefined)
      if (value !== undefined) requested[name] = value
      return value
    }
    const weekday = read('weekday', WIDTHS)
    const era = read('era', WIDTHS)
    let year = read('year', NUMERIC)
    let month = read('month', MONTHS)
    let day = read('day', NUMERIC)
    const dayPeriod = read('dayPeriod', WIDTHS)
    let hour = read('hour', NUMERIC)
    let minute = read('minute', NUMERIC)
    let second = read('second', NUMERIC)
    const fraction = getNumberOption(source, 'fractionalSecondDigits', 1, 3)
    if (fraction) requested.fractionalSecondDigits = fraction
    const zoneName = read('timeZoneName', ZONE_NAMES)
    this.dateStyle = getOption(source, 'dateStyle', STYLES, undefined)
    this.timeStyle = getOption(source, 'timeStyle', STYLES, undefined)

    const generator = generatorFor(resources)
    if (this.dateStyle || this.timeStyle) {
      const conflict = COMPONENTS.find((name) => requested[name] !== undefined)
      if (conflict) {
        throw new TypeError(
          `Can't set option ${conflict} when ${this.dateStyle ? 'dateStyle' : 'timeStyle'} is used`,
        )
      }
      if (
        (required === 'date' && this.timeStyle) ||
        (required === 'time' && this.dateStyle)
      ) {
        throw new TypeError(
          `Invalid option : ${required === 'date' ? 'timeStyle' : 'dateStyle'}`,
        )
      }
      this.pattern = stylePattern(
        data,
        generator,
        this.dateStyle,
        this.timeStyle,
        hourCycle,
      )
    } else {
      const hasDate = weekday || year || month || day
      const hasTime = dayPeriod || hour || minute || second || fraction
      const needsDefaults = !(
        (required !== 'time' && hasDate) ||
        (required !== 'date' && hasTime)
      )
      if (needsDefaults && defaults !== 'time') {
        year =
          month =
          day =
          requested.year =
          requested.month =
          requested.day =
            'numeric'
      }
      if (needsDefaults && defaults !== 'date') {
        hour =
          minute =
          second =
          requested.hour =
          requested.minute =
          requested.second =
            'numeric'
      }
      const digits = (letter: string, value?: string) =>
        value ? letter.repeat(value === '2-digit' ? 2 : 1) : ''
      const text = (letter: string, value?: Width) =>
        value ? letter.repeat(WIDTH_LENGTH[value]) : ''
      const hourLetter = hourCycle ? HOUR_LETTERS[hourCycle] : data.hour
      const zoneLetters = {
        short: 'z',
        long: 'zzzz',
        shortOffset: 'O',
        longOffset: 'OOOO',
        shortGeneric: 'v',
        longGeneric: 'vvvv',
      }
      const skeleton = [
        text('E', weekday),
        text('G', era),
        digits('y', year),
        month === '2-digit' || month === 'numeric'
          ? digits('M', month)
          : text('M', month),
        digits('d', day),
        text('B', dayPeriod),
        digits(hourLetter, hour),
        digits('m', minute),
        digits('s', second),
        'S'.repeat(fraction ?? 0),
        zoneName ? zoneLetters[zoneName] : '',
      ].join('')
      const pattern = generator.best(skeleton)
      this.pattern =
        hour && hourCycle
          ? withHourLetter(pattern, HOUR_LETTERS[hourCycle])
          : pattern
    }
    this.items = parsePattern(this.pattern)
  }

  static supportedLocalesOf(locales?: LocalesArgument): string[] {
    return supportedLocales(locales)
  }

  /** A function that keeps its formatter, as in browsers. */
  get format(): (date?: DateInput) => string {
    return (this.bound ??= (date) => joinParts(this.formatToParts(date)))
  }

  formatToParts(date?: DateInput): FormatPart[] {
    return this.render(this.items, this.toLocal(toTime(date)))
  }

  formatRange(start: DateInput, end: DateInput): string {
    return joinParts(this.formatRangeToParts(start, end))
  }

  formatRangeToParts(start: DateInput, end: DateInput): FormatPart[] {
    if (start === undefined || end === undefined) {
      throw new TypeError('startDate or endDate cannot be undefined')
    }
    const from = this.toLocal(toTime(start))
    const to = this.toLocal(toTime(end))
    const tag = (parts: FormatPart[], source: string) =>
      parts.map((part) => ({ ...part, source }))
    const single = () => tag(this.render(this.items, from), 'shared')
    const field = INTERVAL_FIELDS.find(
      (name) => fieldValue(from, name) !== fieldValue(to, name),
    )
    if (!field) return single()

    const data = this.resources.get('date')
    const pattern = intervalPattern(
      data,
      generatorFor(this.resources),
      this.pattern,
      field,
    )
    if (pattern.kind === 'single') return single()
    if (pattern.kind === 'parts') {
      return this.tagInterval(
        this.render(pattern.first, from),
        this.render(pattern.second, to),
      )
    }
    const literal = (value: string): FormatPart[] =>
      value ? [{ type: 'literal', value, source: 'shared' }] : []
    const pair = data.intervalFallback
      .split(/(\{[01]\})/)
      .flatMap((piece) =>
        piece === '{0}'
          ? tag(this.render(pattern.items, from), 'startRange')
          : piece === '{1}'
            ? tag(this.render(pattern.items, to), 'endRange')
            : literal(piece),
      )
    if (pattern.kind === 'full') return pair
    return pattern.join
      .split(/(\{[01]\})/)
      .flatMap((piece) =>
        piece === '{0}'
          ? pair
          : piece === '{1}'
            ? tag(this.render(pattern.date, from), 'shared')
            : literal(piece),
      )
  }

  /** Fields that only one half has belong to both dates. */
  private tagInterval(first: FormatPart[], second: FormatPart[]): FormatPart[] {
    const only =
      (parts: FormatPart[], others: FormatPart[]) => (part: FormatPart) =>
        part.type !== 'literal' &&
        !others.some((other) => other.type === part.type)
    const isShared = [only(first, second), only(second, first)]
    const spans = [first, second].map((parts, index) => {
      const own = parts.map(
        (part) => part.type !== 'literal' && !isShared[index](part),
      )
      return { start: own.indexOf(true), end: own.lastIndexOf(true) }
    })
    return [first, second].flatMap((parts, index) =>
      parts.map((part, at) => ({
        ...part,
        source:
          at >= spans[index].start &&
          at <= spans[index].end &&
          spans[index].start >= 0
            ? index
              ? 'endRange'
              : 'startRange'
            : 'shared',
      })),
    )
  }

  private toLocal(time: number): LocalDate {
    const { offset, daylight } = zoneOffset(this.timeZone, time)
    const date = new Date(time + offset * 60_000)
    const year = date.getUTCFullYear()
    return {
      time,
      offset,
      daylight,
      era: year > 0 ? 1 : 0,
      year: year > 0 ? year : 1 - year,
      month: date.getUTCMonth(),
      day: date.getUTCDate(),
      weekday: date.getUTCDay(),
      hour: date.getUTCHours(),
      minute: date.getUTCMinutes(),
      second: date.getUTCSeconds(),
      millisecond: date.getUTCMilliseconds(),
    }
  }

  private render(items: PatternItem[], date: LocalDate): FormatPart[] {
    const parts: FormatPart[] = []
    for (const item of items) {
      if (typeof item === 'string') parts.push({ type: 'literal', value: item })
      else {
        parts.push({
          type: PART_TYPES[item.letter],
          value: this.field(item.letter, item.length, date, items),
        })
      }
    }
    return parts
  }

  private field(
    letter: string,
    length: number,
    date: LocalDate,
    items: PatternItem[],
  ): string {
    const data = this.resources.get('date')
    const pad = (value: number) => String(value).padStart(length, '0')
    /** Names are stored wide, abbreviated, narrow. */
    const width = length === 4 ? 0 : length === 5 ? 2 : 1
    const name = (names: NameWidths, index: number, alone: boolean) =>
      ((alone && names.alone) || names.format)[width][index]
    switch (letter) {
      case 'G':
        return data.eras[width][date.era]
      case 'y':
        return length === 2
          ? String(date.year % 100).padStart(2, '0')
          : pad(date.year)
      case 'M':
      case 'L':
        return length <= 2
          ? pad(date.month + 1)
          : name(data.months, date.month, letter === 'L')
      case 'E':
      case 'c':
        return name(data.days, date.weekday, letter === 'c')
      case 'd':
        return pad(date.day)
      case 'a':
        return periodName(data, date.hour < 12 ? 'am' : 'pm', width)
      case 'B':
        return periodName(data, flexiblePeriod(data, date, items), width)
      case 'h':
        return pad(date.hour % 12 || 12)
      case 'K':
        return pad(date.hour % 12)
      case 'H':
        return pad(date.hour)
      case 'k':
        return pad(date.hour || 24)
      case 'm':
        return pad(date.minute)
      case 's':
        return pad(date.second)
      case 'S':
        return String(date.millisecond).padStart(3, '0').slice(0, length)
      default:
        return this.zoneName(letter, length >= 4, date)
    }
  }

  private zoneName(letter: string, long: boolean, date: LocalDate): string {
    const { gmt, metazones, zones } = this.resources.get('zoneNames')
    // Like Chrome, a zone on GMT shows its offset and not `Greenwich Mean Time`.
    if (letter !== 'O') {
      const index =
        (long ? 0 : 3) + (letter === 'v' ? 2 : date.daylight ? 1 : 0)
      const group = metazone(this.timeZone, date.time)
      const pick = (names?: ZoneNames) =>
        // A zone without daylight time has only its standard name.
        names?.[index] || (letter === 'v' ? names?.[index - 2] : undefined)
      const name =
        pick(zones[this.timeZone] ?? zones[cldrZone(this.timeZone)]) ||
        pick(
          group === undefined || group === 'GMT' ? undefined : metazones[group],
        )
      if (name) return name
    }
    const total = Math.abs(date.offset)
    const hours = Math.floor(total / 60)
    const minutes = Math.floor(total % 60)
    const sign = date.offset < 0 ? '-' : '+'
    const clock = long
      ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`
      : `${hours}${minutes ? `:${String(minutes).padStart(2, '0')}` : ''}`
    return gmt.replace('{0}', sign + clock)
  }

  resolvedOptions(): Intl.ResolvedDateTimeFormatOptions {
    const letters = new Set(
      this.items.flatMap((item) =>
        typeof item === 'string' ? [] : [item.letter],
      ),
    )
    const cycle = (Object.keys(HOUR_LETTERS) as HourCycle[]).find((name) =>
      letters.has(HOUR_LETTERS[name]),
    )
    const result: Record<string, unknown> = {
      locale: this.locale,
      calendar: 'gregory',
      numberingSystem: 'latn',
      timeZone: this.timeZone,
    }
    if (cycle) {
      result.hourCycle = cycle
      result.hour12 = cycle === 'h11' || cycle === 'h12'
    }
    if (this.dateStyle || this.timeStyle) {
      if (this.dateStyle) result.dateStyle = this.dateStyle
      if (this.timeStyle) result.timeStyle = this.timeStyle
    } else {
      for (const name of COMPONENTS) {
        const value = this.requested[name]
        if (value === undefined) continue
        const item = this.items.find(
          (entry) =>
            typeof entry !== 'string' && PART_TYPES[entry.letter] === name,
        )
        const isDigits = value === 'numeric' || value === '2-digit'
        result[name] =
          isDigits && item && typeof item !== 'string' && item.length <= 2
            ? item.length === 2
              ? '2-digit'
              : 'numeric'
            : value
      }
    }
    return result as unknown as Intl.ResolvedDateTimeFormatOptions
  }

  get [Symbol.toStringTag](): string {
    return 'Intl.DateTimeFormat'
  }
}

function fieldValue(date: LocalDate, field: IntervalField): number {
  switch (field) {
    case 'G':
      return date.era
    case 'y':
      return date.year
    case 'M':
      return date.month
    case 'd':
      return date.day
    case 'a':
      return date.hour < 12 ? 0 : 1
    case 'h':
      return date.hour
    case 'm':
      return date.minute
    case 's':
      return date.second
    case 'S':
      return date.millisecond
  }
}

function toTime(date: DateInput): number {
  const time = date === undefined ? Date.now() : Number(date)
  if (!Number.isFinite(time) || Math.abs(time) > 8.64e15) {
    throw new RangeError('Invalid time value')
  }
  return Math.trunc(time)
}

function periodName(data: DateData, name: string, width: number): string {
  const names = data.periods[name]
  return names[width] ?? names[0]
}

/** `in the morning`, by the locale's day period rules. */
function flexiblePeriod(
  data: DateData,
  date: LocalDate,
  items: PatternItem[],
): string {
  const { hour } = date
  const shows = (letter: string) =>
    items.some((item) => typeof item !== 'string' && item.letter === letter)
  const exact =
    (!shows('m') || date.minute === 0) && (!shows('s') || date.second === 0)
  // Like ICU: noon has its own name, midnight has the name of its night.
  if (exact && hour === 12 && data.periodRules.noon && data.periods.noon) {
    return 'noon'
  }
  for (const [name, [from, before]] of Object.entries(data.periodRules)) {
    if (before === undefined || !data.periods[name]) continue
    if (
      from < before
        ? hour >= from && hour < before
        : hour >= from || hour < before
    ) {
      return name
    }
  }
  return hour < 12 ? 'am' : 'pm'
}

function withHourLetter(pattern: string, letter: string): string {
  return pattern.replace(/'[^']*'|[hHkK]/g, (text) =>
    text.length === 1 ? letter : text,
  )
}

function stylePattern(
  data: DateData,
  generator: PatternGenerator,
  dateStyle?: Style,
  timeStyle?: Style,
  hourCycle?: HourCycle,
): string {
  const date = dateStyle && data.date[STYLES.indexOf(dateStyle)]
  const time = timeStyle && data.time[STYLES.indexOf(timeStyle)]
  const pattern =
    date && time
      ? combine(data.joinAt[STYLES.indexOf(dateStyle)], time, date)
      : (date ?? time ?? '')
  if (!time || !hourCycle) return pattern
  const letter = HOUR_LETTERS[hourCycle]
  if (
    parsePattern(time).some(
      (item) => typeof item !== 'string' && item.letter === letter,
    )
  ) {
    return pattern
  }
  const skeleton = skeletonOf(pattern)
    .replace(/a+/g, '')
    .replace(/[hHkK]/g, letter)
  return withHourLetter(generator.best(skeleton), letter)
}
