/** Shapes of the generated files in `data/`. See `scripts/generate-data.mjs`. */

export type PluralCategory = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other'

/** One text for each plural category, or one text for all of them. */
export type PluralText = string | Partial<Record<PluralCategory, string>>

export type PluralRuleSet = Partial<Record<PluralCategory, string>>

export interface PluralData {
  cardinal: PluralRuleSet
  ordinal: PluralRuleSet
  ranges: Record<string, PluralCategory>
}

/** Texts for the `long`, `short` and `narrow` width. */
export type ByWidth<T> = [T, T, T]
/** Texts for the `full`, `long`, `medium` and `short` style. */
export type ByStyle<T> = [T, T, T, T]

export interface NumberData {
  /** decimal, group, percent, plus, minus, exponent, infinity, NaN, approximately, range */
  symbols: string[]
  minimumGrouping: number
  decimal: string
  percent: string
  currency: string
  accounting: string
  currencyName: PluralText
  /** Patterns for 10^3 and each next power of ten. */
  compactShort: PluralText[]
  compactLong: PluralText[]
  compactCurrency?: PluralText[]
  /** name, name by plural, symbol, narrow symbol. `0` means "same as before it". */
  currencies: Record<
    string,
    [string, (PluralText | 0)?, (string | 0)?, string?]
  >
  units: Record<string, ByWidth<[PluralText, string?]>>
  per: ByWidth<string>
}

export interface NameWidths {
  format: ByWidth<string[]>
  alone?: ByWidth<string[]>
}

export interface DateData {
  hour: string
  months: NameWidths
  days: NameWidths
  eras: ByWidth<[string, string]>
  periods: Record<string, string[]>
  periodRules: Record<string, number[]>
  date: ByStyle<string>
  time: ByStyle<string>
  join: ByStyle<string>
  joinAt: ByStyle<string>
  available: Record<string, string>
  append: Record<string, string>
  fieldNames: Record<string, string>
  intervals: Record<string, Record<string, string>>
  intervalFallback: string
}

/** long standard, daylight, generic; short standard, daylight, generic. */
export type ZoneNames = (string | 0)[]

export interface ZoneNameData {
  gmt: string
  metazones: Record<string, ZoneNames>
  zones: Record<string, ZoneNames>
}

export type RelativeData = Record<
  string,
  ByWidth<[PluralText, PluralText, Record<string, string>]>
>

/** start, middle, end, pair */
export type ListPatterns = [string, string, string, string]

export interface ListData {
  conjunction: ByWidth<ListPatterns>
  disjunction: ByWidth<ListPatterns>
  unit: ByWidth<ListPatterns>
}

export interface NameData {
  region: Record<string, string>
  language: Record<string, string>
  script: Record<string, string>
  pattern: string
  separator: string
}

export interface CollationData {
  /** Script codes in the order of the locale. */
  order: string[]
  /** Han characters in the order of the locale. */
  han: string
}

export interface LocaleSections {
  plural: PluralData
  number: NumberData
  date: DateData
  zoneNames: ZoneNameData
  relative: RelativeData
  list: ListData
  names: NameData
  collation: CollationData
}

/** What `@vue-godot/intl/locales/<locale>` exports: each section is JSON text. */
export type LocaleData = { locale: string } & Record<
  keyof LocaleSections,
  string
>
