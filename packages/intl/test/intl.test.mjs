import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { register } from 'node:module'
import test from 'node:test'
import {
  compareIntlResults,
  runIntlCases,
  TEST_LOCALES,
} from './intl-cases.mjs'

register('./godot-loader.mjs', import.meta.url)
const {
  GodotIntl,
  defaultTimeZone,
  installIntl,
  registerLocales,
  setDefaultTimeZone,
} = await import('../dist/index.js')
const locales = await Promise.all(
  TEST_LOCALES.map(
    async (locale) => (await import(`../dist/locales/${locale}.js`)).default,
  ),
)
const NativeIntl = globalThis.Intl
installIntl({ locales, defaultLocale: 'en', timeZone: 'UTC' })

/** Values that differ on purpose; see "Differences from Chrome" in the README. */
const KNOWN_DIFFERENCES = {
  DateTimeFormat: 14,
  DateTimeFormatRange: 2,
  Collator: 16,
}

const reference = JSON.parse(
  readFileSync(
    new URL('./fixtures/chrome-reference.json', import.meta.url),
    'utf-8',
  ),
)
const { summary, differences } = compareIntlResults(
  runIntlCases(GodotIntl),
  reference.results,
)
for (const [kind, { passed, total }] of Object.entries(summary)) {
  test(`${kind} matches ${reference.source}`, () => {
    const found = differences.filter(([key]) => key.startsWith(`${kind}|`))
    assert.equal(
      total - passed,
      KNOWN_DIFFERENCES[kind] ?? 0,
      JSON.stringify(found.slice(0, 5)),
    )
  })
}

test('installs Intl and the toLocale methods', () => {
  assert.equal(globalThis.Intl, GodotIntl)
  assert.equal((1234.5).toLocaleString(), '1,234.5')
  assert.equal(
    (1234.5).toLocaleString('de', { style: 'currency', currency: 'EUR' }),
    '1.234,50\u00a0€',
  )
  assert.equal(
    12345678901234567890n.toLocaleString('en'),
    '12,345,678,901,234,567,890',
  )
  const date = new Date(Date.UTC(2026, 0, 5, 15, 7, 9))
  assert.equal(date.toLocaleString(), '1/5/2026, 3:07:09 PM')
  assert.equal(date.toLocaleDateString('ja'), '2026/1/5')
  assert.equal(date.toLocaleTimeString('de'), '15:07:09')
  assert.equal(
    date.toLocaleDateString('en', { hour: 'numeric' }),
    '1/5/2026, 3 PM',
  )
  assert.equal(new Date(NaN).toLocaleString(), 'Invalid Date')
  assert.throws(() => new Intl.DateTimeFormat('en').format(NaN), RangeError)
  assert.deepEqual(
    ['b', 'a', 'Ä'].sort((a, b) => a.localeCompare(b, 'de')),
    ['a', 'Ä', 'b'],
  )
  assert.equal(Intl.NumberFormat('en').format(1), '1')
  const { format } = new Intl.NumberFormat('en')
  assert.equal(format(1000), '1,000')
})

test('chooses a locale by its parents and falls back to the default', () => {
  const locale = (tag) => new Intl.NumberFormat(tag).resolvedOptions().locale
  assert.equal(locale('de-AT'), 'de-AT')
  assert.equal(locale(['xx', 'ja-JP']), 'ja-JP')
  assert.equal(locale('xx'), 'en')
  assert.deepEqual(
    Intl.DateTimeFormat.supportedLocalesOf(['fr', 'de-CH', 'zh']),
    ['de-CH', 'zh'],
  )
  assert.deepEqual(Intl.getCanonicalLocales('EN-us'), ['en-US'])
  assert.throws(() => new Intl.NumberFormat('en_US'), RangeError)
  assert.equal(new Intl.Locale('zh-hant-tw-u-hc-h12').region, 'TW')
})

test('rejects the options that browsers reject', () => {
  assert.throws(
    () => new Intl.NumberFormat('en', { style: 'currency' }),
    TypeError,
  )
  assert.throws(
    () => new Intl.NumberFormat('en', { style: 'unit', unit: 'parsec' }),
    RangeError,
  )
  assert.throws(
    () => new Intl.NumberFormat('en', { maximumFractionDigits: 101 }),
    RangeError,
  )
  assert.throws(
    () => new Intl.DateTimeFormat('en', { timeZone: 'Mars/Base' }),
    RangeError,
  )
  assert.throws(
    () =>
      new Intl.DateTimeFormat('en', { dateStyle: 'short', year: 'numeric' }),
    TypeError,
  )
  assert.throws(() => new Intl.DisplayNames('en', {}), TypeError)
})

test('has the same offsets as ICU in every zone', () => {
  const read = (Type, timeZone, time) =>
    new Type('en', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(time)
  const wrong = []
  for (const timeZone of NativeIntl.supportedValuesOf('timeZone')) {
    // Later years depend on the time zone release of this Node.
    for (let month = 0; month < 12 * 28; month += 5) {
      const time = Date.UTC(1995, month, 1 + (month % 28), month % 24)
      if (
        read(Intl.DateTimeFormat, timeZone, time) !==
        read(NativeIntl.DateTimeFormat, timeZone, time)
      ) {
        wrong.push(`${timeZone} ${new Date(time).toISOString()}`)
      }
    }
  }
  assert.deepEqual(wrong, [])
})

test('uses the rules of a zone for later years', () => {
  const offset = (timeZone, date) =>
    new Intl.DateTimeFormat('en', { timeZone, timeZoneName: 'longOffset' })
      .format(new Date(date))
      .split(', ')[1]
  assert.equal(offset('America/New_York', '2040-03-11T06:59:59Z'), 'GMT-05:00')
  assert.equal(offset('America/New_York', '2040-03-11T07:00:00Z'), 'GMT-04:00')
  assert.equal(offset('Europe/Berlin', '2040-10-28T00:59:59Z'), 'GMT+02:00')
  assert.equal(offset('Europe/Berlin', '2040-10-28T01:00:00Z'), 'GMT+01:00')
  assert.equal(offset('Australia/Sydney', '2040-01-01T00:00:00Z'), 'GMT+11:00')
  assert.equal(offset('Australia/Sydney', '2040-07-01T00:00:00Z'), 'GMT+10:00')
  assert.equal(offset('+05:30', '2040-07-01T00:00:00Z'), 'GMT+05:30')
})

test('finds the time zone of the device', () => {
  assert.equal(defaultTimeZone(), 'UTC')
  setDefaultTimeZone(undefined)
  globalThis.__godotHost = {
    name: 'macOS',
    link: '/var/db/timezone/zoneinfo/Asia/Tokyo',
  }
  assert.equal(defaultTimeZone(), 'Asia/Tokyo')
  setDefaultTimeZone('europe/berlin')
  assert.equal(defaultTimeZone(), 'Europe/Berlin')
  setDefaultTimeZone('UTC')
})

test('toLocale methods follow a later zone or locale', async () => {
  const date = new Date(Date.UTC(2026, 0, 5, 15))
  assert.equal(date.toLocaleString('en'), '1/5/2026, 3:00:00 PM')
  setDefaultTimeZone('Asia/Tokyo')
  assert.equal(date.toLocaleString('en'), '1/6/2026, 12:00:00 AM')
  setDefaultTimeZone('UTC')

  const de = locales.find(({ locale }) => locale === 'de')
  assert.equal((1234.5).toLocaleString('xx'), '1,234.5')
  registerLocales([{ ...de, locale: 'xx' }])
  assert.equal((1234.5).toLocaleString('xx'), '1.234,5')
})

test('guesses a zone with the clock changes of Date', () => {
  const module = JSON.stringify(
    new URL('../dist/time-zone.js', import.meta.url).href,
  )
  for (const zone of ['Asia/Jerusalem', 'Asia/Beirut', 'Pacific/Chatham']) {
    const result = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        `import { guessTimeZone, zoneOffset } from ${module}
        const zone = guessTimeZone(['Europe/Athens', 'America/New_York'])
        let wrong = 0
        for (let hour = 0; hour < 2 * 365 * 24; hour++) {
          const time = Date.now() - hour * 3600000
          if (zoneOffset(zone, time).offset !== -new Date(time).getTimezoneOffset()) wrong++
        }
        console.log(wrong)`,
      ],
      { env: { ...process.env, TZ: zone }, encoding: 'utf-8' },
    )
    assert.equal(result.stdout.trim(), '0', `${zone} ${result.stderr}`)
  }
})

test('formats ranges and keeps the source of each part', () => {
  const format = new Intl.DateTimeFormat('en', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })
  const parts = format.formatRangeToParts(
    Date.UTC(2026, 0, 5),
    Date.UTC(2026, 0, 8),
  )
  assert.deepEqual(
    parts.map((part) => `${part.source}:${part.value}`),
    ['shared:Jan', 'shared: ', 'startRange:5', 'shared: – ', 'endRange:8'],
  )
  const euro = new Intl.NumberFormat('en', {
    style: 'currency',
    currency: 'EUR',
  })
  assert.equal(euro.formatRange(3, 5), '€3.00 – €5.00')
  assert.equal(euro.formatRange(3, 3), '~€3.00')
})
