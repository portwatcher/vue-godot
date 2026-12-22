/// <reference lib="es2022.intl" preserve="true" />
import type { LocalesArgument } from './locales.js'
import { resolveLocale, supportedLocales } from './locales.js'
import { getOption, toOptions } from './options.js'

type Granularity = 'grapheme' | 'word' | 'sentence'

export interface SegmentData {
  segment: string
  index: number
  input: string
  isWordLike?: boolean
}

const EXTENDERS = '\\p{M}\\p{Emoji_Modifier}\\u200c\\u200d\\uff9e\\uff9f'
const EXTEND = `[${EXTENDERS}]*`
/** Consonants and the signs that join them, in the scripts of UAX #29 rule GB9c. */
const CONSONANT =
  '[\\u0915-\\u0939\\u0958-\\u095f\\u0978-\\u097f\\u0995-\\u09b9\\u09dc-\\u09df\\u0a95-\\u0ab9\\u0b15-\\u0b39\\u0c15-\\u0c39\\u0d15-\\u0d3a]'
const JOINER = '[\\u094d\\u09cd\\u0acd\\u0b4d\\u0c4d\\u0d4d]'
const CONJUNCT = `(?:${CONSONANT}(?=${EXTEND}${JOINER})${EXTEND}(?=${CONSONANT}))*`

const LEADING = '[\\u1100-\\u115f\\ua960-\\ua97c]'
const VOWEL = '[\\u1160-\\u11a7\\ud7b0-\\ud7c6]'
const TRAILING = '[\\u11a8-\\u11ff\\ud7cb-\\ud7fb]'
/** Syllables without a final consonant, which a vowel may follow. */
const OPEN_SYLLABLE = `[${Array.from({ length: 399 }, (_, index) =>
  String.fromCharCode(0xac00 + index * 28),
).join('')}]`
const HANGUL =
  `${LEADING}*(?:${OPEN_SYLLABLE}${VOWEL}*|[\\uac00-\\ud7a3]|${VOWEL}+)${TRAILING}*` +
  `|${LEADING}+|${TRAILING}+`
const EMOJI = `\\p{Extended_Pictographic}(?:[\\p{M}\\p{Emoji_Modifier}\\u200c]*\\u200d\\p{Extended_Pictographic})*`
const GRAPHEME = `\\r\\n|\\p{Cc}|(?:\\p{RI}\\p{RI}|${EMOJI}|${HANGUL}|${CONJUNCT}[^\\p{Cc}])${EXTEND}`

const LETTER =
  '(?:(?![\\p{Script=Hangul}\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}])[\\p{Alphabetic}])'
const JOIN = '[\\p{M}\\p{Cf}]*'
const WORD = [
  '\\r\\n',
  `(?:\\p{Script=Hangul}${JOIN})+`,
  // Letters and digits, with an apostrophe, point or comma between them.
  `(?:${LETTER}${JOIN}(?:['’.:·‧․﹒＇．]${JOIN}(?=${LETTER}))?|\\p{Nd}${JOIN}(?:[.,;'’٫٬]${JOIN}(?=\\p{Nd}))?|\\p{Pc}${JOIN})+`,
  `[\\p{Script=Katakana}ー]${JOIN}(?:[\\p{Script=Katakana}ー]${JOIN})*`,
  `\\p{Script=Hiragana}${JOIN}`,
  `\\p{Script=Han}${JOIN}`,
  ' +',
  `(?:\\p{RI}\\p{RI}|${EMOJI}|[^])${EXTEND}`,
].join('|')

const SENTENCE =
  '[^]*?(?:[!?。！？．…؟।]+[\'"’”)\\]»」』）]*\\s*|\\.+[\'"’”)\\]»]*(?:\\s+(?!\\p{Ll})|$)|\\r\\n|[\\n\\r\\u2028\\u2029])|[^]+$'

const PATTERNS: Record<Granularity, string> = {
  grapheme: GRAPHEME,
  word: WORD,
  sentence: SENTENCE,
}
const expressions: Partial<Record<Granularity, RegExp>> = {}

/** A copy for each iteration, because a sticky expression keeps its position. */
function expression(granularity: Granularity): RegExp {
  const compiled = (expressions[granularity] ??= new RegExp(
    PATTERNS[granularity],
    'uy',
  ))
  compiled.lastIndex = 0
  return compiled
}

export class Segments {
  constructor(
    private readonly input: string,
    private readonly granularity: Granularity,
  ) {}

  *[Symbol.iterator](): IterableIterator<SegmentData> {
    const matcher = expression(this.granularity)
    let index = 0
    while (index < this.input.length) {
      matcher.lastIndex = index
      const segment = matcher.exec(this.input)?.[0] || this.input[index]
      yield this.describe(segment, index)
      index += segment.length
    }
  }

  containing(position = 0): SegmentData | undefined {
    const at = Math.trunc(Number(position)) || 0
    if (at < 0 || at >= this.input.length) return undefined
    for (const data of this) {
      if (at < data.index + data.segment.length) return data
    }
    return undefined
  }

  private describe(segment: string, index: number): SegmentData {
    const data: SegmentData = { segment, index, input: this.input }
    if (this.granularity === 'word')
      data.isWordLike = /[\p{Alphabetic}\p{N}]/u.test(segment)
    return data
  }
}

export class Segmenter {
  private readonly locale: string
  private readonly granularity: Granularity

  constructor(locales?: LocalesArgument, options?: Intl.SegmenterOptions) {
    this.locale = resolveLocale(locales).locale
    this.granularity = getOption(
      toOptions(options),
      'granularity',
      ['grapheme', 'word', 'sentence'],
      'grapheme',
    )
  }

  static supportedLocalesOf(locales?: LocalesArgument): string[] {
    return supportedLocales(locales)
  }

  segment(input: string): Segments {
    return new Segments(String(input), this.granularity)
  }

  resolvedOptions(): Intl.ResolvedSegmenterOptions {
    return { locale: this.locale, granularity: this.granularity }
  }

  get [Symbol.toStringTag](): string {
    return 'Intl.Segmenter'
  }
}
