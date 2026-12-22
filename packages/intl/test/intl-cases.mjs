// Every formatting case that the Intl tests compare with Chrome.
// `runIntlCases` has no imports, so it runs unchanged in Chrome, in Node, and in
// the Godot JavaScript runtime.

export const TEST_LOCALES = ['en', 'zh', 'ja', 'ko', 'de']

const NUMBERS = [
  0,
  -0,
  1,
  -1,
  2,
  12,
  0.5,
  1.005,
  2.5,
  -0.25,
  99.995,
  1234.5,
  9999,
  10000,
  123456,
  -9876543.21,
  1500000,
  999999,
  0.000123,
  123456789012,
  1e21,
  NaN,
  Infinity,
]

const NUMBER_OPTIONS = [
  {},
  { maximumFractionDigits: 0 },
  { maximumFractionDigits: 2 },
  { minimumFractionDigits: 2, maximumFractionDigits: 4 },
  { maximumSignificantDigits: 3 },
  { minimumSignificantDigits: 3 },
  { useGrouping: false },
  { useGrouping: 'min2' },
  { minimumIntegerDigits: 3 },
  { style: 'percent' },
  { style: 'percent', maximumFractionDigits: 1 },
  ...['USD', 'EUR', 'JPY', 'CNY', 'KRW', 'GBP', 'TWD', 'BRL'].map(
    (currency) => ({ style: 'currency', currency }),
  ),
  { style: 'currency', currency: 'USD', minimumFractionDigits: 0 },
  { style: 'currency', currency: 'USD', maximumFractionDigits: 0 },
  { style: 'currency', currency: 'USD', maximumFractionDigits: 6 },
  { style: 'currency', currency: 'USD', currencyDisplay: 'code' },
  { style: 'currency', currency: 'USD', currencyDisplay: 'name' },
  { style: 'currency', currency: 'JPY', currencyDisplay: 'name' },
  { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol' },
  { style: 'currency', currency: 'USD', currencySign: 'accounting' },
  { style: 'currency', currency: 'USD', notation: 'compact' },
  { style: 'currency', currency: 'EUR', signDisplay: 'always' },
  { notation: 'compact' },
  { notation: 'compact', compactDisplay: 'long' },
  { notation: 'compact', maximumFractionDigits: 1 },
  { notation: 'compact', maximumSignificantDigits: 3 },
  { notation: 'scientific' },
  { notation: 'engineering' },
  { signDisplay: 'always' },
  { signDisplay: 'never' },
  { signDisplay: 'exceptZero' },
  { signDisplay: 'negative' },
  { roundingMode: 'floor', maximumFractionDigits: 1 },
  { roundingMode: 'ceil', maximumFractionDigits: 0 },
  { roundingMode: 'halfEven', maximumFractionDigits: 0 },
  { roundingMode: 'trunc', maximumFractionDigits: 1 },
  { trailingZeroDisplay: 'stripIfInteger', minimumFractionDigits: 2 },
]

const UNITS = [
  'byte',
  'kilobyte',
  'megabyte',
  'gigabyte',
  'second',
  'minute',
  'hour',
  'day',
  'week',
  'month',
  'year',
  'millisecond',
  'percent',
  'celsius',
  'kilometer',
  'meter',
  'kilogram',
  'liter',
  'kilometer-per-hour',
  'megabyte-per-second',
]

const DATES = [
  '1999-12-31T23:59:59.999Z',
  '2024-02-29T12:00:00Z',
  '2026-01-05T00:07:09.050Z',
  '2026-03-08T07:30:00Z',
  '2026-07-04T16:45:30Z',
  '2026-11-01T06:15:00Z',
  '2031-10-15T09:00:00Z',
].map((text) => Date.parse(text))

const STYLES = ['full', 'long', 'medium', 'short']

const DATE_OPTIONS = [
  {},
  ...STYLES.map((dateStyle) => ({ dateStyle })),
  ...STYLES.map((timeStyle) => ({ timeStyle })),
  { dateStyle: 'full', timeStyle: 'short' },
  { dateStyle: 'long', timeStyle: 'long' },
  { dateStyle: 'medium', timeStyle: 'short' },
  { dateStyle: 'medium', timeStyle: 'medium' },
  { dateStyle: 'short', timeStyle: 'short' },
  { dateStyle: 'short', timeStyle: 'short', hour12: true },
  { dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' },
  { year: 'numeric' },
  { month: 'long' },
  { month: 'short' },
  { month: 'narrow' },
  { month: 'numeric' },
  { day: 'numeric' },
  { weekday: 'long' },
  { weekday: 'short' },
  { weekday: 'narrow' },
  { year: 'numeric', month: 'long' },
  { year: 'numeric', month: 'short' },
  { year: 'numeric', month: 'numeric' },
  { year: 'numeric', month: '2-digit' },
  { month: 'long', day: 'numeric' },
  { month: 'short', day: 'numeric' },
  { month: 'numeric', day: 'numeric' },
  { month: '2-digit', day: '2-digit' },
  { year: 'numeric', month: 'long', day: 'numeric' },
  { year: 'numeric', month: 'short', day: 'numeric' },
  { year: 'numeric', month: 'numeric', day: 'numeric' },
  { year: 'numeric', month: '2-digit', day: '2-digit' },
  { year: '2-digit', month: 'numeric', day: 'numeric' },
  { weekday: 'short', month: 'short', day: 'numeric' },
  { weekday: 'long', month: 'long', day: 'numeric' },
  { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' },
  { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' },
  { hour: 'numeric' },
  { hour: 'numeric', minute: '2-digit' },
  { hour: '2-digit', minute: '2-digit' },
  { hour: '2-digit', minute: '2-digit', hour12: false },
  { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
  { hour: 'numeric', minute: 'numeric', second: 'numeric' },
  { hour: 'numeric', minute: '2-digit', hour12: true },
  { minute: '2-digit', second: '2-digit' },
  { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' },
  { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' },
  {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  },
  {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  },
  {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  },
  { timeZoneName: 'short' },
  { timeZoneName: 'long' },
  { hour: 'numeric', timeZoneName: 'shortOffset' },
  { hour: 'numeric', timeZoneName: 'longOffset' },
  {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    fractionalSecondDigits: 3,
  },
]

const TIME_ZONES = [
  'UTC',
  'America/New_York',
  'America/Los_Angeles',
  'Europe/Berlin',
  'Europe/London',
  'Asia/Tokyo',
  'Asia/Shanghai',
  'Asia/Seoul',
  'Asia/Kolkata',
  'Australia/Sydney',
  'America/Sao_Paulo',
  'Pacific/Auckland',
]

const RELATIVE_UNITS = [
  'second',
  'minute',
  'hour',
  'day',
  'week',
  'month',
  'quarter',
  'year',
]

const SORT_WORDS = [
  'zebra',
  'Äpfel',
  'apfel',
  'Apfel',
  'Zoo',
  'ähnlich',
  'item 10',
  'item 2',
  'é',
  'e',
  'f',
  'ß',
  'ss',
  'st',
  '中文',
  '阿',
  '北京',
  '上海',
  '東京',
  '大阪',
  'あ',
  'ア',
  'い',
  'カ',
  'が',
  'か',
  '가',
  '나',
  '다',
  '각',
  '1',
  '10',
  '2',
  '_x',
  '-y',
  '',
  ' a',
  '😀',
]

/** Full-width, half-width, and decomposed forms. */
const VARIANT_WORDS = [
  '東京',
  'カメラ',
  'Ｂ社',
  'Ａ社',
  'A社',
  'C社',
  'ｱｲｽ',
  'アイス',
  'ｶﾞｽ',
  'ガス',
  'い',
  '１０',
  '9',
  '한국',
  '한국'.normalize('NFD'),
  '학교',
  '①',
]

const SEGMENT_TEXTS = [
  'a👩‍👩‍👧‍👦b🇯🇵🇩🇪e\u0301x\r\ny한국어नमस्ते👍🏽',
  'Hello, world! It’s 3.14 o’clock. Is it? Yes.',
]

/** Returns `{ [case]: output }`. `only` limits the run to one constructor. */
export function runIntlCases(Intl, locales = TEST_LOCALES, only) {
  const results = {}
  const add = (kind, locale, detail, run) => {
    if (only && only !== kind) return
    let output
    try {
      output = run()
    } catch (error) {
      output = `!${error && error.name}`
    }
    results[`${kind}|${locale}|${JSON.stringify(detail)}`] = output
  }
  const parts = (list) =>
    list.map((part) => `${part.type}:${part.value}`).join('|')

  for (const locale of locales) {
    for (const options of NUMBER_OPTIONS) {
      add('NumberFormat', locale, options, () => {
        const format = new Intl.NumberFormat(locale, options)
        return NUMBERS.map((value) => format.format(value)).join('¦')
      })
      add('NumberFormat', locale, ['parts', options], () => {
        const format = new Intl.NumberFormat(locale, options)
        return [-1234567.891, 0]
          .map((value) => parts(format.formatToParts(value)))
          .join('¦')
      })
    }
    for (const unit of UNITS) {
      for (const unitDisplay of ['short', 'long', 'narrow']) {
        add('NumberFormat', locale, [unit, unitDisplay], () => {
          const format = new Intl.NumberFormat(locale, {
            style: 'unit',
            unit,
            unitDisplay,
          })
          return [0, 1, 1.5, 2, 1234]
            .map((value) => format.format(value))
            .join('¦')
        })
      }
    }

    for (const options of [
      { style: 'unit', unit: 'kilometer', unitDisplay: 'long' },
      { style: 'unit', unit: 'second', unitDisplay: 'long' },
      { style: 'currency', currency: 'USD', currencyDisplay: 'name' },
    ]) {
      for (const notation of ['compact', 'scientific', 'engineering']) {
        for (const compactDisplay of ['short', 'long']) {
          const all = { ...options, notation, compactDisplay }
          add('NumberFormat', locale, ['scaled', all], () => {
            const format = new Intl.NumberFormat(locale, all)
            return [0.01, 1, 10, 1000, 1200, 1e6, 2e6]
              .map((value) => format.format(value))
              .join('¦')
          })
        }
      }
    }

    for (const dayPeriod of ['long', 'short', 'narrow']) {
      for (const minute of [undefined, '2-digit']) {
        add('DateTimeFormat', locale, ['period', dayPeriod, minute], () => {
          const format = new Intl.DateTimeFormat(locale, {
            hour: 'numeric',
            minute,
            hour12: true,
            dayPeriod,
            timeZone: 'UTC',
          })
          return Array.from({ length: 48 }, (_, half) =>
            format.format(half * 1800000),
          ).join('¦')
        })
      }
    }

    for (const options of DATE_OPTIONS) {
      add('DateTimeFormat', locale, options, () => {
        const format = new Intl.DateTimeFormat(locale, {
          ...options,
          timeZone: 'UTC',
        })
        return DATES.map((date) => format.format(date)).join('¦')
      })
      add('DateTimeFormat', locale, ['parts', options], () =>
        parts(
          new Intl.DateTimeFormat(locale, {
            ...options,
            timeZone: 'UTC',
          }).formatToParts(DATES[2]),
        ),
      )
    }
    for (const timeZone of TIME_ZONES) {
      for (const timeZoneName of ['short', 'long']) {
        add('DateTimeFormat', locale, [timeZone, timeZoneName], () => {
          const format = new Intl.DateTimeFormat(locale, {
            timeZone,
            dateStyle: undefined,
            year: 'numeric',
            month: 'numeric',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
            timeZoneName,
          })
          return DATES.map((date) => format.format(date)).join('¦')
        })
      }
    }
    for (const options of [
      { dateStyle: 'medium' },
      { dateStyle: 'long' },
      { year: 'numeric', month: 'short', day: 'numeric' },
      { hour: 'numeric', minute: '2-digit' },
      { month: 'long' },
      { month: 'short' },
    ]) {
      add('DateTimeFormatRange', locale, options, () => {
        const format = new Intl.DateTimeFormat(locale, {
          ...options,
          timeZone: 'UTC',
        })
        const start = Date.parse('2026-01-05T09:00:00Z')
        const hour = 3600000
        return [2 * hour, 5 * hour, 72 * hour, 960 * hour, 9600 * hour]
          .map((length) => format.formatRange(start, start + length))
          .join('¦')
      })
    }

    for (const style of ['long', 'short', 'narrow']) {
      for (const numeric of ['always', 'auto']) {
        for (const unit of RELATIVE_UNITS) {
          add('RelativeTimeFormat', locale, [style, numeric, unit], () => {
            const format = new Intl.RelativeTimeFormat(locale, {
              style,
              numeric,
            })
            return [-1234, -2, -1, -0, 0, 1, 1.5, 2, 5]
              .map((value) => format.format(value, unit))
              .join('¦')
          })
        }
      }
      for (const type of ['conjunction', 'disjunction', 'unit']) {
        add('ListFormat', locale, [style, type], () => {
          const format = new Intl.ListFormat(locale, { style, type })
          return ['', 'a', 'ab', 'abc', 'abcd']
            .map((text) => format.format(text.split('')))
            .join('¦')
        })
      }
    }

    for (const type of ['cardinal', 'ordinal']) {
      add('PluralRules', locale, type, () => {
        const rules = new Intl.PluralRules(locale, { type })
        return [0, 1, 1.5, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 1000000]
          .map((value) => rules.select(value))
          .join('¦')
      })
    }

    const names = {
      region: [
        'US',
        'DE',
        'JP',
        'KR',
        'CN',
        'TW',
        'HK',
        'GB',
        'BR',
        'IN',
        'CI',
        '419',
        'ZZ',
        'QX',
      ],
      language: [
        'en',
        'de',
        'ja',
        'ko',
        'zh',
        'zh-Hans',
        'zh-Hant',
        'en-GB',
        'pt-BR',
        'fr',
        'xx',
      ],
      currency: ['USD', 'EUR', 'JPY', 'KRW', 'CNY', 'TWD', 'XXX', 'ABC'],
      script: ['Latn', 'Hans', 'Hant', 'Jpan', 'Kore'],
    }
    for (const [type, codes] of Object.entries(names)) {
      add('DisplayNames', locale, type, () => {
        const display = new Intl.DisplayNames([locale], { type })
        return codes.map((code) => display.of(code)).join('¦')
      })
    }

    for (const options of [{}, { numeric: true }, { sensitivity: 'base' }]) {
      add('Collator', locale, options, () =>
        [...SORT_WORDS]
          .sort(new Intl.Collator(locale, options).compare)
          .join('¦'),
      )
    }
    add('Collator', locale, 'variants', () =>
      [...VARIANT_WORDS].sort(new Intl.Collator(locale).compare).join('¦'),
    )
    for (const granularity of ['grapheme', 'word', 'sentence']) {
      add('Segmenter', locale, granularity, () => {
        const segmenter = new Intl.Segmenter(locale, { granularity })
        return SEGMENT_TEXTS.map((text) =>
          [...segmenter.segment(text)].map((entry) => entry.segment).join('‖'),
        ).join('¦')
      })
    }
  }
  return results
}

/** Compare with the reference; ICU's various spaces must match exactly. */
export function compareIntlResults(actual, expected) {
  const summary = {}
  const differences = []
  for (const key of Object.keys(expected)) {
    if (!(key in actual)) continue
    const kind = key.slice(0, key.indexOf('|'))
    const counts = (summary[kind] ??= { passed: 0, total: 0 })
    const want = String(expected[key]).split('¦')
    const got = String(actual[key]).split('¦')
    want.forEach((value, index) => {
      counts.total++
      if (got[index] === value) counts.passed++
      else differences.push([key, index, got[index], value])
    })
  }
  return { summary, differences }
}
