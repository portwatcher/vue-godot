import type { PatternGenerator, PatternItem } from './date-pattern.js'
import {
  combine,
  parsePattern,
  patternText,
  skeletonOf,
} from './date-pattern.js'
import type { DateData } from './locale-data.js'

/**
 * Chooses the pattern for two dates, with the same method as ICU's
 * DateIntervalFormat.
 */

/** Fields from the largest to the smallest, as pattern letters. */
export const INTERVAL_FIELDS = [
  'G',
  'y',
  'M',
  'd',
  'a',
  'h',
  'm',
  's',
  'S',
] as const
export type IntervalField = (typeof INTERVAL_FIELDS)[number]

export type IntervalPattern =
  /** The two parts of a pattern such as `MMM d – d`. */
  | { kind: 'parts'; first: PatternItem[]; second: PatternItem[] }
  /** Two complete dates. */
  | { kind: 'full'; items: PatternItem[] }
  /** One date with two complete times. */
  | { kind: 'times'; items: PatternItem[]; join: string; date: PatternItem[] }
  /** The pattern cannot show the difference. */
  | { kind: 'single' }

const LEVELS: Record<string, number> = {
  G: 0,
  y: 1,
  M: 2,
  L: 3,
  E: 3,
  c: 3,
  d: 3,
  a: 4,
  B: 4,
  h: 5,
  H: 5,
  k: 5,
  K: 5,
  m: 6,
  s: 7,
  S: 8,
  z: 0,
  v: 0,
  O: 0,
}

interface Skeletons {
  date: string
  time: string
  normalDate: string
  normalTime: string
}

function splitSkeleton(pattern: string): Skeletons {
  const skeleton = skeletonOf(pattern).replace(/O+/g, '').replace(/z+/g, 'z')
  const date = skeleton.replace(/[^GyMLEcd]/g, '')
  const time = skeleton.replace(/[GyMLEcda]/g, '')
  return {
    date,
    time,
    normalDate: date
      .replace(/M+/g, (text) => (text.length < 3 ? 'M' : text))
      .replace(/E+/g, (text) => (text.length <= 3 ? 'E' : text))
      .replace(/d+/g, 'd'),
    normalTime: time.replace(/([hHkKm])\1+/g, '$1'),
  }
}

function countLetters(skeleton: string): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const letter of skeleton) counts[letter] = (counts[letter] ?? 0) + 1
  return counts
}

/** The interval skeleton with the same fields that is closest in width. */
function closestSkeleton(data: DateData, skeleton: string): string | undefined {
  const wanted = skeleton
    .replace(/z/g, 'v')
    .replace(/K/g, 'h')
    .replace(/k/g, 'H')
  if (data.intervals[wanted]) return wanted
  const counts = countLetters(wanted)
  const letters = Object.keys(counts).sort().join('')
  let best: string | undefined
  let bestDistance = Infinity
  for (const key of Object.keys(data.intervals)) {
    const other = countLetters(key)
    if (Object.keys(other).sort().join('') !== letters) continue
    let distance = 0
    for (const letter of letters) {
      const isText = (count: number) => letter === 'M' && count > 2
      distance +=
        isText(counts[letter]) === isText(other[letter])
          ? Math.abs(counts[letter] - other[letter])
          : 0x100
    }
    if (distance < bestDistance) {
      best = key
      bestDistance = distance
    }
  }
  return best
}

/** Make the fields as wide as the skeleton asks, where CLDR has the normal width. */
function adjustWidths(pattern: string, wanted: string, found: string): string {
  const want = countLetters(wanted)
  const have = countLetters(found)
  const zone = wanted.includes('z') ? 'z' : 'v'
  return patternText(
    parsePattern(pattern).map((item) => {
      if (typeof item === 'string') return item
      if (item.letter === 'v') return { letter: zone, length: 1 }
      const letter =
        item.letter === 'L' ? 'M' : item.letter === 'c' ? 'E' : item.letter
      const target = want[letter] ?? 0
      if (letter === 'M' && target > 2 !== have.M > 2) return item
      return item.length === have[letter] && target > item.length
        ? { letter: item.letter, length: target }
        : item
    }),
  )
}

function hidesField(letters: string[], field: IntervalField): boolean {
  return letters.every((letter) => (LEVELS[letter] ?? Infinity) < LEVELS[field])
}

/** The text for a field, for a skeleton or for one with larger fields added. */
function intervalText(
  data: DateData,
  skeleton: string,
  field: IntervalField,
): string | undefined {
  const is24Hour = /[Hk]/.test(skeleton)
  const key = (field === 'a' || field === 'h') && is24Hour ? 'H' : field
  const candidates = [skeleton]
  if ('GyMd'.includes(field) && !hidesField([...skeleton], field)) {
    // Days in two years need the month too.
    if (field === 'y' && !/[ML]/.test(skeleton))
      candidates.push(`yM${skeleton}`)
    candidates.push(field + skeleton)
  }
  if (!closestSkeleton(data, skeleton)) return undefined
  for (const candidate of candidates) {
    const found = closestSkeleton(data, candidate)
    const text = found && data.intervals[found][key]
    if (text) return adjustWidths(text, candidate, found)
  }
  return undefined
}

/** The second date begins at the first field that repeats. */
function splitParts(pattern: string): IntervalPattern {
  const items = parsePattern(pattern)
  const seen = new Set<string>()
  const at = items.findIndex((item) => {
    if (typeof item === 'string') return false
    const letter =
      item.letter === 'L' ? 'M' : item.letter === 'c' ? 'E' : item.letter
    if (seen.has(letter)) return true
    seen.add(letter)
    return false
  })
  const end = at < 0 ? items.length : at
  return { kind: 'parts', first: items.slice(0, end), second: items.slice(end) }
}

export function intervalPattern(
  data: DateData,
  generator: PatternGenerator,
  pattern: string,
  field: IntervalField,
): IntervalPattern {
  const { date, time, normalDate, normalTime } = splitSkeleton(pattern)
  const whole = skeletonOf(pattern)
  const best = (skeleton: string) => generator.best(skeleton, false)
  const full = (skeleton: string): IntervalPattern => ({
    kind: 'full',
    items: parsePattern(best(skeleton)),
  })

  if ('GyMd'.includes(field)) {
    if (time && !date) return field === 'G' ? full(time) : full(`yMd${time}`)
    if (time) {
      // Add the fields that tell the two days apart.
      const has = { d: /d/.test(date), M: /[ML]/.test(date), y: /y/.test(date) }
      if (closestSkeleton(data, normalTime)) {
        if (field === 'd' && !has.d) return full(`d${whole}`)
        if (field === 'M' && !has.M) return full(`M${has.d ? '' : 'd'}${whole}`)
        if (field === 'y' && !has.y) {
          return full(`y${has.M ? '' : 'M'}${has.d ? '' : 'd'}${whole}`)
        }
      }
      return full(whole)
    }
  }
  const text = intervalText(data, time ? normalTime : normalDate, field)
  if (text)
    return splitParts(
      time && date ? combine(data.join[2], text, best(date)) : text,
    )

  const letters = parsePattern(pattern).flatMap((item) =>
    typeof item === 'string' ? [] : [item.letter],
  )
  if (hidesField(letters, field)) return { kind: 'single' }
  if (date && time) {
    return {
      kind: 'times',
      items: parsePattern(best(normalTime)),
      join: data.join[2],
      date: parsePattern(best(normalDate)),
    }
  }
  return full(whole)
}
