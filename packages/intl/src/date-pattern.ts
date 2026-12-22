import type { DateData } from './locale-data.js'

/**
 * Chooses a date pattern for the fields that were asked for, with the same
 * method as ICU's DateTimePatternGenerator.
 */

export interface PatternField {
  letter: string
  length: number
}
export type PatternItem = string | PatternField

export function parsePattern(pattern: string): PatternItem[] {
  const items: PatternItem[] = []
  const literal = (text: string) => {
    const last = items.length - 1
    if (typeof items[last] === 'string') items[last] += text
    else items.push(text)
  }
  for (let index = 0; index < pattern.length; ) {
    const char = pattern[index]
    if (char === "'") {
      if (pattern[index + 1] === "'") {
        literal("'")
        index += 2
        continue
      }
      const end = pattern.indexOf("'", index + 1)
      literal(pattern.slice(index + 1, end))
      index = end + 1
    } else if (/[A-Za-z]/.test(char)) {
      let end = index
      while (pattern[end] === char) end++
      items.push({ letter: char, length: end - index })
      index = end
    } else {
      literal(char)
      index++
    }
  }
  return items
}

export function patternText(items: PatternItem[]): string {
  return items
    .map((item) =>
      typeof item === 'string'
        ? item.replace(/'/g, "''").replace(/[A-Za-z]+/g, "'$&'")
        : item.letter.repeat(item.length),
    )
    .join('')
}

/** Field positions in ICU's order. */
const enum Field {
  Era,
  Year,
  Month,
  Weekday,
  Day,
  DayPeriod,
  Hour,
  Minute,
  Second,
  Fraction,
  Zone,
  Count,
}

const APPEND_KEYS = ['G', 'y', 'M', 'E', 'd', 'a', 'H', 'm', 's', 'S', 'z']
const DATE_FIELDS = [
  Field.Era,
  Field.Year,
  Field.Month,
  Field.Weekday,
  Field.Day,
]
const TIME_FIELDS = [
  Field.DayPeriod,
  Field.Hour,
  Field.Minute,
  Field.Second,
  Field.Fraction,
  Field.Zone,
]

const NUMERIC = 0x100
const NARROW = -0x101
const SHORTER = -0x102
const SHORT = -0x103
const LONG = -0x104
const DELTA = 0x10
const EXTRA = 0x10000
const MISSING = 0x1000

/** The field of a letter, and a number that is close for similar forms. */
function classify(letter: string, length: number): [Field, number] | undefined {
  const text = (delta: number): number =>
    (length === 5
      ? NARROW
      : length === 6
        ? SHORTER
        : length === 4
          ? LONG
          : SHORT) + delta
  switch (letter) {
    case 'G':
      return [Field.Era, text(0)]
    case 'y':
      return [Field.Year, NUMERIC + length]
    case 'M':
      return [Field.Month, length <= 2 ? NUMERIC + length : text(0)]
    case 'L':
      return [
        Field.Month,
        length <= 2 ? NUMERIC + DELTA + length : text(-DELTA),
      ]
    case 'E':
      return [Field.Weekday, text(0)]
    case 'c':
      return [
        Field.Weekday,
        length <= 2 ? NUMERIC + 2 * DELTA + length : text(-2 * DELTA),
      ]
    case 'd':
      return [Field.Day, NUMERIC + length]
    case 'a':
      return [Field.DayPeriod, text(0)]
    case 'B':
      return [Field.DayPeriod, text(-3 * DELTA)]
    case 'H':
      return [Field.Hour, NUMERIC + 10 * DELTA + length]
    case 'k':
      return [Field.Hour, NUMERIC + 11 * DELTA + length]
    case 'h':
      return [Field.Hour, NUMERIC + length]
    case 'K':
      return [Field.Hour, NUMERIC + DELTA + length]
    case 'm':
      return [Field.Minute, NUMERIC + length]
    case 's':
      return [Field.Second, NUMERIC + length]
    case 'S':
      return [Field.Fraction, NUMERIC + length]
    case 'z':
      return [Field.Zone, length <= 3 ? SHORT : LONG]
    case 'v':
      return [Field.Zone, (length <= 3 ? SHORT : LONG) - 2 * DELTA]
    case 'O':
      return [Field.Zone, (length <= 3 ? SHORT : LONG) - DELTA]
  }
  return undefined
}

interface Skeleton {
  types: number[]
  letters: string[]
  lengths: number[]
}

function parseSkeleton(text: string): Skeleton {
  const skeleton: Skeleton = {
    types: new Array<number>(Field.Count).fill(0),
    letters: new Array<string>(Field.Count).fill(''),
    lengths: new Array<number>(Field.Count).fill(0),
  }
  for (const item of parsePattern(text)) {
    if (typeof item === 'string') continue
    const found = classify(item.letter, item.length)
    if (!found) continue
    const [field, type] = found
    skeleton.types[field] = type
    skeleton.letters[field] = item.letter
    skeleton.lengths[field] = item.length
  }
  const hour = skeleton.letters[Field.Hour]
  if (hour === 'h' || hour === 'K') {
    if (!skeleton.types[Field.DayPeriod]) {
      skeleton.types[Field.DayPeriod] = SHORT
      skeleton.letters[Field.DayPeriod] = 'a'
      skeleton.lengths[Field.DayPeriod] = 1
    }
  } else if (hour) {
    skeleton.types[Field.DayPeriod] = 0
    skeleton.letters[Field.DayPeriod] = ''
    skeleton.lengths[Field.DayPeriod] = 0
  }
  return skeleton
}

interface Candidate {
  skeleton: Skeleton
  pattern: string
  /** From CLDR's `availableFormats`, and not from a style or a single field. */
  specified: boolean
}

interface Match {
  candidate: Candidate
  missing: number[]
  extra: boolean
}

export class PatternGenerator {
  private readonly candidates: Candidate[]
  private readonly data: DateData
  /** Between seconds and their fraction. */
  private readonly decimal: string
  private readonly cache = new Map<string, string>()
  private matchHour = true

  constructor(data: DateData, decimal: string) {
    this.data = data
    this.decimal = decimal
    const byKey = new Map<string, Candidate>()
    const add = (key: string, pattern: string, specified: boolean) => {
      const skeleton = parseSkeleton(key)
      const id = skeleton.letters
        .map((letter, field) => letter.repeat(skeleton.lengths[field]))
        .join('')
      if (specified || !byKey.has(id))
        byKey.set(id, { skeleton, pattern, specified })
    }
    // The styles come first: when two patterns are equally close, ICU takes a style.
    for (const pattern of [...data.date, ...data.time])
      add(pattern, pattern, false)
    for (const [key, pattern] of Object.entries(data.available))
      add(key, pattern, true)
    for (const letter of [
      'G',
      'y',
      'M',
      'E',
      'd',
      'a',
      'H',
      'm',
      's',
      'S',
      'v',
    ]) {
      add(letter, letter, false)
    }
    const firstField = ({ skeleton }: Candidate) =>
      skeleton.types.findIndex((type) => type !== 0)
    this.candidates = [...byKey.values()].sort(
      (a, b) => firstField(a) - firstField(b),
    )
  }

  /** `matchHour` gives the hour the length that was asked for, as `Intl` needs. */
  best(request: string, matchHour = true): string {
    const key = request + (matchHour ? '' : '!')
    let pattern = this.cache.get(key)
    if (pattern === undefined) {
      this.matchHour = matchHour
      this.cache.set(key, (pattern = this.find(request)))
    }
    return pattern
  }

  private find(request: string): string {
    const wanted = parseSkeleton(request)
    const all = wanted.types.flatMap((type, field) => (type ? [field] : []))
    const whole = this.closest(wanted, all)
    if (whole.missing.length === 0 && !whole.extra)
      return this.adjust(whole.candidate, wanted)

    const date = this.build(
      wanted,
      all.filter((field) => DATE_FIELDS.includes(field)),
    )
    const time = this.build(
      wanted,
      all.filter((field) => TIME_FIELDS.includes(field)),
    )
    if (!date || !time) return date || time
    const months = wanted.lengths[Field.Month]
    const style =
      months === 4
        ? wanted.types[Field.Weekday]
          ? 0
          : 1
        : months === 3
          ? 2
          : 3
    return combine(this.data.joinAt[style], time, date)
  }

  /** Take the closest pattern, then append the fields that it does not have. */
  private build(wanted: Skeleton, fields: number[]): string {
    if (fields.length === 0) return ''
    let match = this.closest(wanted, fields)
    let result = this.adjust(match.candidate, wanted)
    let missing = match.missing
    while (missing.length > 0) {
      if (
        missing.length === 1 &&
        missing[0] === Field.Fraction &&
        wanted.types[Field.Second]
      ) {
        const digits = 'S'.repeat(wanted.lengths[Field.Fraction])
        return result.replace(/s+/, `$&${this.decimal}${digits}`)
      }
      const before = missing
      match = this.closest(wanted, before)
      if (match.missing.length === before.length) break
      missing = match.missing
      const found = before.filter((field) => !missing.includes(field))
      const key = APPEND_KEYS[found[found.length - 1]]
      result = (this.data.append[key] ?? '{0} {1}')
        .replace('{0}', () => result)
        .replace('{1}', () => this.adjust(match.candidate, wanted))
        .replace('{2}', () => `'${this.data.fieldNames[key] ?? key}'`)
    }
    return result
  }

  private closest(wanted: Skeleton, fields: number[]): Match {
    let best: Match | undefined
    let bestDistance = Infinity
    for (const candidate of this.candidates) {
      const { types } = candidate.skeleton
      let distance = 0
      const missing: number[] = []
      let extra = false
      for (let field = 0; field < Field.Count; field++) {
        const mine = fields.includes(field) ? wanted.types[field] : 0
        const other = types[field]
        if (mine === other) continue
        if (mine === 0) {
          distance += EXTRA
          extra = true
        } else if (other === 0) {
          distance += MISSING
          missing.push(field)
        } else distance += Math.abs(mine - other)
      }
      if (distance < bestDistance) {
        bestDistance = distance
        best = { candidate, missing, extra }
        if (distance === 0) break
      }
    }
    if (!best) throw new Error('No date patterns')
    return best
  }

  /** Give the fields of a pattern the lengths that were asked for. */
  private adjust(
    { pattern, skeleton, specified }: Candidate,
    wanted: Skeleton,
  ): string {
    const items = parsePattern(pattern).map((item): PatternItem => {
      if (typeof item === 'string') return item
      const found = classify(item.letter, item.length)
      if (!found || !wanted.types[found[0]]) return item
      const [field, type] = found
      const letter = wanted.letters[field]
      let length = wanted.lengths[field]
      const keepsLength =
        field === Field.Minute ||
        field === Field.Second ||
        (field === Field.Hour && !this.matchHour)
      if (keepsLength) length = item.length
      else if (specified) {
        const isNumeric = type > 0
        const wantsNumeric = wanted.types[field] > 0
        if (skeleton.lengths[field] === length || isNumeric !== wantsNumeric) {
          length = item.length
        }
      }
      const keepsLetter =
        field === Field.Hour || field === Field.Month || field === Field.Weekday
      return {
        letter: keepsLetter || field === Field.Year ? item.letter : letter,
        length,
      }
    })
    return patternText(items)
  }
}

/** Fill `{0}` with a time and `{1}` with a date. */
export function combine(join: string, time: string, date: string): string {
  return join.replace(/\{([01])\}/g, (_, index) =>
    index === '0' ? time : date,
  )
}

/** The skeleton of a pattern: its fields in the standard order. */
export function skeletonOf(pattern: string): string {
  const { letters, lengths } = parseSkeleton(pattern)
  return letters.map((letter, field) => letter.repeat(lengths[field])).join('')
}
