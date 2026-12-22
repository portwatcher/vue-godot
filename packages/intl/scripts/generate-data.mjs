// Generates `data/` from the CLDR JSON packages and the system time zone files.
//   CLDR_DIR=<node_modules with cldr-*-full@48> node scripts/generate-data.mjs [locale...]
// Collation order comes from the ICU in this Node, which must use the same CLDR
// release. The result is committed, so a normal build needs none of this.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const packageDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
)
const dataDir = path.join(packageDir, 'data')
const cldrDir = process.env.CLDR_DIR
if (!cldrDir) throw new Error('Set CLDR_DIR to a node_modules with cldr-*-full')

const DEFAULT_LOCALES = ['de', 'en', 'ja', 'ko', 'zh']
const locales =
  process.argv.length > 2 ? process.argv.slice(2) : DEFAULT_LOCALES

const read = (file) =>
  JSON.parse(fs.readFileSync(path.join(cldrDir, file), 'utf-8'))
const supplemental = (name) =>
  read(`cldr-core/supplemental/${name}.json`).supplemental

// The simple units of ECMA-402. The compound units are those with their own names.
const UNITS =
  'acre bit byte celsius centimeter day degree fahrenheit fluid-ounce foot gallon gigabit gigabyte gram hectare hour inch kilobit kilobyte kilogram kilometer liter megabit megabyte meter microsecond mile mile-scandinavian milliliter millimeter millisecond minute month nanosecond ounce percent petabyte pound second stone terabit terabyte week yard year kilometer-per-hour meter-per-second mile-per-gallon mile-per-hour liter-per-kilometer'.split(
    ' ',
  )
const PLURALS = ['zero', 'one', 'two', 'few', 'many', 'other']
const WIDTHS = ['long', 'short', 'narrow']

/** `{ one, other }`, or only the text when every category has the same one. */
function plurals(source, prefix) {
  const result = {}
  for (const category of PLURALS) {
    const value = source[`${prefix}-count-${category}`]
    if (value !== undefined) result[category] = value
  }
  const values = Object.values(result)
  if (values.length === 0) return undefined
  return values.every((value) => value === values[0]) ? values[0] : result
}

// ---- Numbers ----

function compactPatterns(source) {
  if (!source) return undefined
  const patterns = []
  for (let zeros = '000'; `1${zeros}-count-other` in source; zeros += '0') {
    patterns.push(plurals(source, `1${zeros}`) ?? '0')
  }
  return patterns
}

function numberData(locale) {
  const { numbers } = read(`cldr-numbers-full/main/${locale}/numbers.json`)
    .main[locale]
  const symbols = numbers['symbols-numberSystem-latn']
  const decimal = numbers['decimalFormats-numberSystem-latn']
  const currency = numbers['currencyFormats-numberSystem-latn']
  const names = read(`cldr-numbers-full/main/${locale}/currencies.json`).main[
    locale
  ].numbers.currencies
  const units = read(`cldr-units-full/main/${locale}/units.json`).main[locale]
    .units

  const currencies = {}
  for (const [code, value] of Object.entries(names)) {
    const symbol = value.symbol ?? code
    const narrow = value['symbol-alt-narrow'] ?? symbol
    const entry = [
      value.displayName ?? code,
      plurals(value, 'displayName') ?? 0,
      symbol === code ? 0 : symbol,
      narrow === symbol ? 0 : narrow,
    ]
    while (entry[entry.length - 1] === 0) entry.pop()
    if (entry.length > 1 || entry[0] !== code) currencies[code] = entry
  }

  const unitData = {}
  for (const unit of UNITS) {
    unitData[unit] = WIDTHS.map((width) => {
      const key = Object.keys(units[width]).find(
        (name) => name.slice(name.indexOf('-') + 1) === unit,
      )
      if (!key) throw new Error(`${locale}: no unit ${unit}`)
      const per = units[width][key].perUnitPattern
      const pattern = plurals(units[width][key], 'unitPattern')
      return per ? [pattern, per] : [pattern]
    })
  }

  return {
    symbols: [
      symbols.decimal,
      symbols.group,
      symbols.percentSign,
      symbols.plusSign,
      symbols.minusSign,
      symbols.exponential,
      symbols.infinity,
      symbols.nan,
      numbers['miscPatterns-numberSystem-latn'].approximately
        .replace('{0}', '')
        .trim(),
      numbers['miscPatterns-numberSystem-latn'].range,
    ],
    minimumGrouping: Number(numbers.minimumGroupingDigits),
    decimal: decimal.standard,
    percent: numbers['percentFormats-numberSystem-latn'].standard,
    currency: currency.standard,
    accounting: currency.accounting,
    currencyName: plurals(currency, 'unitPattern'),
    compactShort: compactPatterns(decimal.short.decimalFormat),
    compactLong: compactPatterns(decimal.long.decimalFormat),
    compactCurrency: compactPatterns(currency.short?.standard),
    currencies,
    units: unitData,
    per: WIDTHS.map((width) => units[width].per.compoundUnitPattern),
  }
}

// ---- Dates ----

const MONTHS = Array.from({ length: 12 }, (_, index) => String(index + 1))
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

/** Without the ASCII and count variants, and without the week patterns. */
function skeletons(source) {
  return Object.fromEntries(
    Object.entries(source).filter(
      ([key]) => !key.includes('-') && !/[wWQ]/.test(key),
    ),
  )
}

function styles(source) {
  return ['full', 'long', 'medium', 'short'].map((style) => source[style])
}

function dateData(locale) {
  const calendar = read(`cldr-dates-full/main/${locale}/ca-gregorian.json`)
    .main[locale].dates.calendars.gregorian
  const { fields } = read(`cldr-dates-full/main/${locale}/dateFields.json`)
    .main[locale].dates
  const widths = (source, keys) => {
    const result = {}
    for (const context of ['format', 'stand-alone']) {
      result[context === 'format' ? 'format' : 'alone'] = [
        'wide',
        'abbreviated',
        'narrow',
      ].map((width) => keys.map((key) => source[context][width][key]))
    }
    if (JSON.stringify(result.alone) === JSON.stringify(result.format))
      delete result.alone
    return result
  }
  const periods = {}
  for (const key of Object.keys(calendar.dayPeriods.format.wide)) {
    if (key.includes('-alt-')) continue
    const texts = ['wide', 'abbreviated', 'narrow'].map(
      (width) => calendar.dayPeriods.format[width][key],
    )
    periods[key] = texts.every((text) => text === texts[0]) ? [texts[0]] : texts
  }
  const { intervalFormatFallback, ...intervals } =
    calendar.dateTimeFormats.intervalFormats
  const intervalFormats = {}
  for (const [key, value] of Object.entries(intervals)) {
    if (/B/.test(key)) continue
    intervalFormats[key] = Object.fromEntries(
      Object.entries(value).filter(([field]) => !field.includes('-')),
    )
  }
  const rules = supplemental('dayPeriods').dayPeriodRuleSet[locale] ?? {}
  const hours = supplemental('timeData').timeData
  const region = supplemental('likelySubtags')
    .likelySubtags[locale]?.split('-')
    .pop()
  const clock =
    hours[`${locale}_${region}`] ??
    hours[locale] ??
    hours[region] ??
    hours['001']

  return {
    hour: clock._preferred,
    months: widths(calendar.months, MONTHS),
    days: widths(calendar.days, DAYS),
    eras: [
      calendar.eras.eraNames,
      calendar.eras.eraAbbr,
      calendar.eras.eraNarrow,
    ].map((era) => [era[0], era[1]]),
    periods,
    periodRules: Object.fromEntries(
      Object.entries(rules).map(([name, rule]) => [
        name,
        rule._at !== undefined
          ? [parseInt(rule._at)]
          : [parseInt(rule._from), parseInt(rule._before)],
      ]),
    ),
    date: styles(calendar.dateFormats),
    time: styles(calendar.timeFormats),
    join: styles(calendar.dateTimeFormats),
    joinAt: styles(calendar['dateTimeFormats-atTime'].standard),
    available: skeletons(calendar.dateTimeFormats.availableFormats),
    append: Object.fromEntries(
      Object.entries({
        G: 'Era',
        y: 'Year',
        M: 'Month',
        E: 'Day-Of-Week',
        d: 'Day',
        H: 'Hour',
        m: 'Minute',
        s: 'Second',
        z: 'Timezone',
      }).map(([field, name]) => [
        field,
        calendar.dateTimeFormats.appendItems[name],
      ]),
    ),
    fieldNames: Object.fromEntries(
      Object.entries({
        G: 'era',
        y: 'year',
        M: 'month',
        E: 'weekday',
        d: 'day',
        a: 'dayperiod',
        H: 'hour',
        m: 'minute',
        s: 'second',
        z: 'zone',
      }).map(([field, name]) => [field, fields[name].displayName]),
    ),
    intervals: intervalFormats,
    intervalFallback: intervalFormatFallback,
  }
}

function zoneNameData(locale) {
  const names = read(`cldr-dates-full/main/${locale}/timeZoneNames.json`).main[
    locale
  ].dates.timeZoneNames
  const forms = (entry) => {
    const list = [
      entry.long?.standard,
      entry.long?.daylight,
      entry.long?.generic,
      entry.short?.standard,
      entry.short?.daylight,
      entry.short?.generic,
    ].map((value) => (value === undefined || value === '∅∅∅' ? 0 : value))
    while (list[list.length - 1] === 0) list.pop()
    return list.length ? list : undefined
  }
  const metazones = {}
  for (const [id, entry] of Object.entries(names.metazone)) {
    const value = forms(entry)
    if (value) metazones[id] = value
  }
  const zones = {}
  const walk = (node, prefix) => {
    for (const [key, value] of Object.entries(node)) {
      const id = prefix ? `${prefix}/${key}` : key
      if (value._type !== 'zone') walk(value, id)
      else if (forms(value)) zones[id === 'Etc/UTC' ? 'UTC' : id] = forms(value)
    }
  }
  walk(names.zone, '')
  return { gmt: names.gmtFormat, metazones, zones }
}

// ---- Relative time, lists, names, plurals ----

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

function relativeData(locale) {
  const { fields } = read(`cldr-dates-full/main/${locale}/dateFields.json`)
    .main[locale].dates
  return Object.fromEntries(
    RELATIVE_UNITS.map((unit) => [
      unit,
      ['', '-short', '-narrow'].map((suffix) => {
        const field = fields[unit + suffix]
        const named = {}
        for (const [key, value] of Object.entries(field)) {
          if (key.startsWith('relative-type-')) named[key.slice(14)] = value
        }
        return [
          plurals(field['relativeTime-type-past'], 'relativeTimePattern'),
          plurals(field['relativeTime-type-future'], 'relativeTimePattern'),
          named,
        ]
      }),
    ]),
  )
}

function listData(locale) {
  const { listPatterns } = read(
    `cldr-misc-full/main/${locale}/listPatterns.json`,
  ).main[locale]
  const forms = (type) =>
    ['', '-short', '-narrow'].map((suffix) => {
      const pattern = listPatterns[`listPattern-type-${type}${suffix}`]
      return [pattern.start, pattern.middle, pattern.end, pattern['2']]
    })
  return {
    conjunction: forms('standard'),
    disjunction: forms('or'),
    unit: forms('unit'),
  }
}

function nameData(locale) {
  const main = (file, key = file) =>
    read(`cldr-localenames-full/main/${locale}/${file}.json`).main[locale]
      .localeDisplayNames[key]
  const pick = (source) => {
    const result = {}
    for (const [key, value] of Object.entries(source)) {
      if (!key.includes('-alt-') && value !== key) result[key] = value
    }
    return result
  }
  const pattern = main('localeDisplayNames', 'localeDisplayPattern')
  const territories = main('territories')
  const region = pick(territories)
  // Chrome uses the short names of these two.
  for (const code of ['HK', 'MO'])
    region[code] = territories[`${code}-alt-short`] ?? region[code]
  return {
    region,
    language: pick(main('languages')),
    script: pick(main('scripts')),
    pattern: pattern.localePattern,
    separator: pattern.localeSeparator,
  }
}

function pluralData(locale) {
  const rules = (source) =>
    Object.fromEntries(
      Object.entries(source[locale])
        .map(([key, rule]) => [key.slice(17), rule.split('@')[0].trim()])
        .filter(([category]) => category !== 'other'),
    )
  const ranges = supplemental('pluralRanges').plurals[locale] ?? {}
  return {
    cardinal: rules(supplemental('plurals')['plurals-type-cardinal']),
    ordinal: rules(supplemental('ordinals')['plurals-type-ordinal']),
    ranges: Object.fromEntries(
      Object.entries(ranges).map(([key, value]) => {
        const [, start, end] = /start-(\w+)-end-(\w+)/.exec(key)
        return [`${start} ${end}`, value]
      }),
    ),
  }
}

// ---- Collation ----

const COLLATION_RANGES = [
  [0x20, 0x7e],
  [0xa0, 0x24f],
  [0x370, 0x3ff],
  [0x400, 0x4ff],
  [0x2010, 0x2027],
  [0x2030, 0x205e],
  [0x20a0, 0x20c0],
  [0x2100, 0x214f],
  [0x2190, 0x21ff],
  [0x2200, 0x22ff],
  [0x2460, 0x24ff],
  [0x2500, 0x26ff],
  [0x3001, 0x30ff],
  [0xff01, 0xffee],
]

function charsIn(ranges, accept) {
  const chars = []
  for (const [first, last] of ranges) {
    for (let code = first; code <= last; code++) {
      const char = String.fromCodePoint(code)
      if (accept(char)) chars.push(char)
    }
  }
  return chars
}

/** Groups of characters with one primary weight, in order. */
function rootCollation() {
  const collator = new Intl.Collator('en')
  const base = new Intl.Collator('en', { sensitivity: 'base' })
  const chars = charsIn(
    COLLATION_RANGES,
    (char) =>
      /[^\p{Cn}\p{M}\p{Cc}]/u.test(char) &&
      char.normalize('NFKD') === char &&
      !'ßæœÆŒẞ'.includes(char),
  ).sort((a, b) => collator.compare(a, b) || (a < b ? -1 : 1))
  const groups = []
  for (const char of chars) {
    const last = groups[groups.length - 1]
    if (last && base.compare(last[0], char) === 0) last.push(char)
    else groups.push([char])
  }
  return groups.map((group) => group.join('')).join('\n')
}

/** The Han order of a locale, and which scripts come before Latin letters. */
function localeCollation(locale) {
  const collator = new Intl.Collator(locale)
  const samples = {
    Latn: 'a',
    Grek: 'α',
    Cyrl: 'а',
    Hang: '가',
    Kana: 'あ',
    Hani: '一',
  }
  const order = Object.keys(samples).sort((a, b) =>
    collator.compare(samples[a], samples[b]),
  )
  const root = new Intl.Collator('en')
  const han = charsIn([[0x4e00, 0x9fff]], () => true)
  const tailored = [...han].sort((a, b) => collator.compare(a, b))
  const plain = [...han].sort((a, b) => root.compare(a, b))
  const changed = tailored.join('') !== plain.join('')
  return { order, han: changed ? trimTail(tailored).join('') : '' }
}

/** Characters at the end that are in code point order need no data. */
function trimTail(chars) {
  let end = chars.length
  while (end > 1 && chars[end - 2] < chars[end - 1]) end--
  return chars.slice(0, end - 1)
}

// ---- Time zones ----

function parseTzif(file) {
  const data = fs.readFileSync(file)
  const header = (offset) => {
    const at = (index) => data.readUInt32BE(offset + 20 + index * 4)
    return {
      isut: at(0),
      isstd: at(1),
      leap: at(2),
      time: at(3),
      type: at(4),
      char: at(5),
    }
  }
  const first = header(0)
  const start =
    44 +
    first.time * 5 +
    first.type * 6 +
    first.char +
    first.leap * 8 +
    first.isstd +
    first.isut
  const head = header(start)
  let offset = start + 44
  const times = Array.from({ length: head.time }, (_, index) =>
    Number(data.readBigInt64BE(offset + index * 8)),
  )
  offset += head.time * 8
  const indexes = [...data.subarray(offset, offset + head.time)]
  offset += head.time
  const types = Array.from({ length: head.type }, (_, index) => {
    const at = offset + index * 6
    return [data.readInt32BE(at), data[at + 4]]
  })
  offset += head.type * 6 + head.char + head.leap * 12 + head.isstd + head.isut
  const footer = data.subarray(offset).toString('ascii').trim()
  return { times, indexes, types, footer }
}

/** `offset[*dst]` list, then the transitions since 1970, then the POSIX rule. */
function encodeZone({ times, indexes, types, footer }) {
  const used = []
  const typeIndex = ([seconds, dst]) => {
    const text = `${seconds / 60}${dst ? '*' : ''}`
    if (!used.includes(text)) used.push(text)
    return used.indexOf(text).toString(36)
  }
  let initial = types[0]
  const transitions = []
  let previous = 0
  times.forEach((time, index) => {
    const type = types[indexes[index]]
    if (time <= 0) {
      initial = type
      return
    }
    transitions.push([time, type])
  })
  let text = ''
  const sequence = [typeIndex(initial)]
  for (const [time, type] of transitions) {
    sequence.push(typeIndex(type))
    text += `${text ? ' ' : ''}${((time - previous) / 60).toString(36)}`
    previous = time
  }
  // The names of the rule are not needed.
  const rule = footer
    .replace(/<[^>]*>|^[A-Za-z]+/, '')
    .replace(/^([-+\d:]+)(<[^>]*>|[A-Za-z]+)/, '$1/')
  return `${used.join(',')};${sequence.join('')};${text};${rule}`
}

function timeZoneData() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vg-tz-'))
  try {
    const source = process.env.TZDATA_ZI ?? '/usr/share/zoneinfo/tzdata.zi'
    const compiled = spawnSync(
      '/usr/sbin/zic',
      ['-b', 'slim', '-d', work, source],
      {
        encoding: 'utf-8',
      },
    )
    if (compiled.status !== 0) throw new Error(compiled.stderr)
    const version = /# version (\w+)/.exec(fs.readFileSync(source, 'utf-8'))[1]
    const names = []
    const walk = (directory) => {
      for (const entry of fs.readdirSync(path.join(work, directory), {
        withFileTypes: true,
      })) {
        const id = directory ? `${directory}/${entry.name}` : entry.name
        if (entry.isDirectory()) walk(id)
        else if (id !== 'Factory') names.push(id)
      }
    }
    walk('')
    const byRule = new Map()
    for (const id of names.sort()) {
      const rule = encodeZone(parseTzif(path.join(work, id)))
      byRule.set(rule, [...(byRule.get(rule) ?? []), id])
    }
    const { metazoneInfo } = supplemental('metaZones').metaZones
    const metazones = {}
    const history = []
    const walkZones = (node, prefix) => {
      for (const [key, value] of Object.entries(node)) {
        const id = prefix ? `${prefix}/${key}` : key
        if (!Array.isArray(value)) walkZones(value, id)
        else {
          const uses = value.map((entry) => entry.usesMetazone)
          const last = uses[uses.length - 1]
          const name = last._to ? '' : last._mzone
          ;(metazones[name] ??= []).push(id)
          // Hours since 1970 at the end of each name before the last one.
          const older = uses
            .filter((use) => use._to && use._to >= '1970')
            .map(
              (use) =>
                `${use._mzone} ${Date.parse(`${use._to.replace(' ', 'T')}Z`) / 3600000}`,
            )
          if (older.length) history.push(`${id} ${older.join(' ')}`)
        }
      }
    }
    walkZones(metazoneInfo.timezone, '')
    // CLDR lists only its own name of each zone, so the old names are needed too.
    const aliases = {}
    const zoneTypes = read('cldr-bcp47/bcp47/timezone.json').keyword.u.tz
    for (const entry of Object.values(zoneTypes)) {
      if (!entry?._alias) continue
      const [canonical, ...others] = entry._alias.split(' ')
      for (const other of others) aliases[other] = canonical
    }
    return {
      version,
      zones: [...byRule]
        .map(([rule, ids]) => `${ids.join(' ')};${rule}`)
        .join('\n'),
      metazones: Object.entries(metazones)
        .map(([name, ids]) => `${name} ${ids.join(' ')}`)
        .join('\n'),
      metazoneHistory: history.join('\n'),
      aliases: Object.entries(aliases)
        .map((pair) => pair.join(' '))
        .join('\n'),
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}

// ---- Output ----

/** Chrome writes a normal space where CLDR has a narrow or thin one in dates. */
function plainSpaces(value) {
  return JSON.parse(JSON.stringify(value).replace(/[\u2009\u202f]/g, ' '))
}

function write(file, value) {
  const target = path.join(dataDir, file)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, `${JSON.stringify(value, null, 1)}\n`)
  console.log(file, `${Math.round(JSON.stringify(value).length / 1024)}k chars`)
}

const fractions = supplemental('currencyData').currencyData.fractions
const digits = {}
for (const [code, entry] of Object.entries(fractions)) {
  if (code !== 'DEFAULT' && entry._digits !== '2') {
    ;(digits[entry._digits] ??= []).push(code)
  }
}
write('core.json', {
  cldr: JSON.parse(
    fs.readFileSync(path.join(cldrDir, 'cldr-core/package.json'), 'utf-8'),
  ).version,
  currencyDigits: Object.fromEntries(
    Object.entries(digits).map(([count, codes]) => [count, codes.join(' ')]),
  ),
  collation: rootCollation(),
})
write('time-zones.json', timeZoneData())
for (const locale of locales) {
  write(`locales/${locale}.json`, {
    locale,
    plural: pluralData(locale),
    number: numberData(locale),
    date: plainSpaces(dateData(locale)),
    zoneNames: zoneNameData(locale),
    relative: relativeData(locale),
    list: listData(locale),
    names: nameData(locale),
    collation: localeCollation(locale),
  })
}
