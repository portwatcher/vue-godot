import core from './core-data.js'
import type { CollationData } from './locale-data.js'
import type { LocalesArgument } from './locales.js'
import { resolveLocale, supportedLocales } from './locales.js'
import { getBooleanOption, getOption, toOptions } from './options.js'

/** Letters that sort as two letters. */
const EXPANSIONS: Record<string, string> = {
  ß: 'ss',
  ẞ: 'SS',
  æ: 'ae',
  Æ: 'AE',
  œ: 'oe',
  Œ: 'OE',
}

const SCRIPT_RANGES: [string, number, number][] = [
  ['Latn', 0x41, 0x24f],
  ['Latn', 0x1e00, 0x1eff],
  ['Grek', 0x370, 0x3ff],
  ['Cyrl', 0x400, 0x52f],
  ['Kana', 0x3040, 0x30ff],
  ['Hang', 0xac00, 0xd7a3],
  ['Hani', 0x3400, 0x9fff],
  ['Hani', 0xf900, 0xfaff],
  ['Hani', 0x20000, 0x3ffff],
]

/** Primary weights: common characters, the ordered scripts, then other scripts. */
const SCRIPT_BASE = 0x1000000
const SCRIPT_SIZE = 0x1000000
const DIGIT_BASE = 0x800000
/** Full-width and other compatible forms sort after the plain character. */
const VARIANT_TERTIARY = 0x100

interface Weight {
  primary: number
  tertiary: number
}

let rootWeights: Map<string, Weight> | undefined
let digitWeight = 0

function loadRoot(): Map<string, Weight> {
  if (!rootWeights) {
    rootWeights = new Map()
    let primary = 0
    for (const line of core.collation.split('\n')) {
      primary++
      let tertiary = 0
      for (const char of line)
        rootWeights.set(char, { primary, tertiary: tertiary++ })
      if (line[0] === '0') digitWeight = primary
    }
  }
  return rootWeights
}

const hanWeights = new WeakMap<CollationData, Map<string, number>>()

function loadHan(data: CollationData): Map<string, number> {
  let weights = hanWeights.get(data)
  if (!weights) {
    weights = new Map()
    let index = 0
    for (const char of data.han) weights.set(char, index++)
    hanWeights.set(data, weights)
  }
  return weights
}

interface SortKey {
  primary: number[]
  secondary: number[]
  tertiary: number[]
}

export class Collator {
  private readonly locale: string
  private readonly data: CollationData
  private readonly usage: 'sort' | 'search'
  private readonly sensitivity: 'base' | 'accent' | 'case' | 'variant'
  private readonly ignorePunctuation: boolean
  private readonly numeric: boolean
  private readonly caseFirst: 'upper' | 'lower' | 'false'
  private bound?: (first: string, second: string) => number
  /** Sorting reads every text many times. */
  private keys = new Map<string, SortKey>()

  constructor(locales?: LocalesArgument, options?: Intl.CollatorOptions) {
    const { locale, keywords, resources } = resolveLocale(locales)
    const source = toOptions(options)
    this.locale = locale
    this.data = resources.get('collation')
    this.usage = getOption(source, 'usage', ['sort', 'search'], 'sort')
    this.sensitivity = getOption(
      source,
      'sensitivity',
      ['base', 'accent', 'case', 'variant'],
      'variant',
    )
    this.ignorePunctuation =
      getBooleanOption(source, 'ignorePunctuation') ?? false
    this.numeric =
      getBooleanOption(source, 'numeric') ??
      (keywords.kn !== undefined && keywords.kn !== 'false')
    this.caseFirst = getOption(
      source,
      'caseFirst',
      ['upper', 'lower', 'false'],
      'false',
    )
  }

  static supportedLocalesOf(locales?: LocalesArgument): string[] {
    return supportedLocales(locales)
  }

  get compare(): (first: string, second: string) => number {
    return (this.bound ??= (first, second) =>
      this.compareTexts(String(first), String(second)))
  }

  private compareTexts(first: string, second: string): number {
    if (first === second) return 0
    const a = this.key(first)
    const b = this.key(second)
    const primary = compareLists(a.primary, b.primary)
    if (primary || this.sensitivity === 'base') return primary
    if (this.sensitivity !== 'case') {
      const secondary = compareLists(a.secondary, b.secondary)
      if (secondary || this.sensitivity === 'accent') return secondary
    }
    return compareLists(a.tertiary, b.tertiary)
  }

  private key(text: string): SortKey {
    let key = this.keys.get(text)
    if (!key) {
      if (this.keys.size >= 5000) this.keys.clear()
      this.keys.set(text, (key = this.buildKey(text)))
    }
    return key
  }

  private buildKey(text: string): SortKey {
    const key: SortKey = { primary: [], secondary: [], tertiary: [] }
    // Canonically equal texts have one key.
    const composed = text.normalize('NFC')
    const expanded = composed.replace(/[ßẞæÆœŒ]/g, (char) => EXPANSIONS[char])
    const isExpanded = expanded !== composed
    const list: string[] = []
    /** Characters that stand for others, such as full-width letters. */
    const variants = new Set<number>()
    for (const char of expanded) {
      // Hangul syllables are already in their order, so they stay composed.
      if (/[\uac00-\ud7a3]/.test(char)) {
        list.push(char)
        continue
      }
      const canonical = char.normalize('NFD')
      const plain = loadRoot().has(char) ? canonical : foldCompatible(char)
      for (const part of plain) {
        if (plain !== canonical) variants.add(list.length)
        list.push(part)
      }
    }
    for (let index = 0; index < list.length; index++) {
      const char = list[index]
      if (this.numeric && /[0-9]/.test(char)) {
        let end = index
        while (end < list.length && /[0-9]/.test(list[end])) end++
        const digits = list
          .slice(index, end)
          .join('')
          .replace(/^0+(?=\d)/, '')
        // A longer number is larger; then its digits decide.
        key.primary.push(
          DIGIT_BASE + digits.length,
          ...Array.from(digits, Number),
        )
        key.secondary.push(0)
        key.tertiary.push(0)
        index = end - 1
        continue
      }
      if (/\p{M}/u.test(char)) {
        const last = key.secondary.length - 1
        const code = char.codePointAt(0) ?? 0
        if (last >= 0)
          key.secondary[last] = key.secondary[last] * 0x400 + (code % 0x400) + 1
        continue
      }
      if (/[\p{Cc}\p{Cf}]/u.test(char) && !/\s/.test(char)) continue
      if (this.ignorePunctuation && /[\p{P}\s]/u.test(char)) continue
      const { primary, tertiary } = this.weigh(char)
      key.primary.push(primary)
      key.secondary.push(0)
      key.tertiary.push(
        (this.caseFirst === 'upper' && isUpper(char) ? -1 : tertiary) +
          (variants.has(index) ? VARIANT_TERTIARY : 0),
      )
    }
    if (isExpanded) key.tertiary.push(1)
    return key
  }

  private weigh(char: string): Weight {
    const code = char.codePointAt(0) ?? 0
    const known = loadRoot().get(char)
    const script = scriptOf(char, code)
    if (!script) {
      if (known) return known
      // Symbols such as emoji come before the digits, other letters after all.
      const base = /\p{S}/u.test(char)
        ? digitWeight - 1 + 0.5
        : SCRIPT_BASE * 0x20
      return {
        primary: /\p{S}/u.test(char) ? base + code / 0x400000 : base + code,
        tertiary: 0,
      }
    }
    const rank = this.data.order.indexOf(script)
    const base =
      SCRIPT_BASE + (rank < 0 ? this.data.order.length : rank) * SCRIPT_SIZE
    if (known)
      return { primary: base + known.primary, tertiary: known.tertiary }
    if (script === 'Hani') {
      const index = this.data.han ? loadHan(this.data).get(char) : undefined
      return { primary: base + (index ?? 0x40000 + code), tertiary: 0 }
    }
    return { primary: base + 0x10000 + code, tertiary: 0 }
  }

  resolvedOptions(): Intl.ResolvedCollatorOptions {
    return {
      locale: this.locale,
      usage: this.usage,
      sensitivity: this.sensitivity,
      ignorePunctuation: this.ignorePunctuation,
      collation: 'default',
      numeric: this.numeric,
      caseFirst: this.caseFirst,
    }
  }

  get [Symbol.toStringTag](): string {
    return 'Intl.Collator'
  }
}

/** `Ａ` → `A`, `ｱ` → `ア`; the parts of a Hangul syllable stay together. */
function foldCompatible(char: string): string {
  return Array.from(char.normalize('NFKC'), (part) =>
    /[\uac00-\ud7a3]/.test(part) ? part : part.normalize('NFD'),
  ).join('')
}

function isUpper(char: string): boolean {
  return char !== char.toLowerCase()
}

function scriptOf(char: string, code: number): string | undefined {
  if (!/\p{L}/u.test(char)) return undefined
  return SCRIPT_RANGES.find(
    ([, first, last]) => code >= first && code <= last,
  )?.[0]
}

function compareLists(first: number[], second: number[]): number {
  const length = Math.min(first.length, second.length)
  for (let index = 0; index < length; index++) {
    if (first[index] !== second[index])
      return first[index] < second[index] ? -1 : 1
  }
  return first.length === second.length
    ? 0
    : first.length < second.length
      ? -1
      : 1
}
