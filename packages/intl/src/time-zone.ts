import data from './time-zone-data.js'

const MINUTE = 60_000
const DAY = 86_400_000

export interface ZoneOffset {
  /** Minutes east of UTC. */
  offset: number
  daylight: boolean
}

interface RuleDate {
  month: number
  week: number
  weekday: number
  /** Minutes after midnight, local time. */
  time: number
}

interface Zone {
  offsets: ZoneOffset[]
  sequence: string
  transitions: number[]
  standard: ZoneOffset
  daylight?: ZoneOffset
  start?: RuleDate
  end?: RuleDate
}

const zoneLines = new Map<string, string>()
const namesByLowerCase = new Map<string, string>()
const zones = new Map<string, Zone>()

function loadNames(): void {
  if (zoneLines.size) return
  for (const line of data.zones.split('\n')) {
    for (const name of line.slice(0, line.indexOf(';')).split(' ')) {
      zoneLines.set(name, line)
      namesByLowerCase.set(name.toLowerCase(), name)
    }
  }
}

export function timeZoneNames(): string[] {
  loadNames()
  return [...zoneLines.keys()]
}

/** The name in its normal case, `+09:00` for an offset, or a RangeError. */
export function canonicalTimeZone(name: string): string {
  const offset = /^([-+])([01]\d|2[0-3])(?::?([0-5]\d))?$/.exec(name)
  if (offset) {
    const digits = `${offset[2]}:${offset[3] ?? '00'}`
    return digits === '00:00' ? '+00:00' : offset[1] + digits
  }
  loadNames()
  const found = namesByLowerCase.get(name.toLowerCase())
  if (!found) throw new RangeError(`Invalid time zone specified: ${name}`)
  return /^(Etc\/)?(UTC|GMT|UCT|Zulu|Universal|Greenwich)$/.test(found)
    ? 'UTC'
    : found
}

export function isTimeZone(name: string): boolean {
  loadNames()
  return namesByLowerCase.has(name.toLowerCase())
}

/** `-3:30` of a POSIX rule, in minutes; hours may be more than 24. */
function parseClock(text: string): number {
  const [, sign, hours, minutes] = /^([-+]?)(\d+)(?::(\d+))?/.exec(text) ?? []
  const total = Number(hours) * 60 + Number(minutes ?? 0)
  return sign === '-' ? -total : total
}

function parseRuleDate(text: string): RuleDate {
  const [date, time] = text.split('/')
  const [month, week, weekday] = date.slice(1).split('.').map(Number)
  return { month, week, weekday, time: time ? parseClock(time) : 120 }
}

function loadZone(name: string): Zone {
  let zone = zones.get(name)
  if (zone) return zone
  if (/^[-+]/.test(name)) {
    const minutes = parseClock(name)
    const fixed = { offset: minutes, daylight: false }
    zone = { offsets: [fixed], sequence: '0', transitions: [], standard: fixed }
  } else {
    loadNames()
    const line = zoneLines.get(name === 'UTC' ? 'Etc/UTC' : name)
    if (!line) throw new RangeError(`Invalid time zone specified: ${name}`)
    const [, offsets, sequence, transitions, rule] = line.split(';')
    let time = 0
    const [clock, start, end] = rule.split(',')
    const [standard, daylight] = clock.split('/')
    const base = { offset: -parseClock(standard), daylight: false }
    zone = {
      offsets: offsets.split(',').map((text) => ({
        offset: parseFloat(text),
        daylight: text.endsWith('*'),
      })),
      sequence,
      transitions: transitions
        ? transitions
            .split(' ')
            .map((delta) => (time += parseInt(delta, 36) * MINUTE))
        : [],
      standard: base,
    }
    if (start) {
      zone.daylight = {
        offset: daylight ? -parseClock(daylight) : base.offset + 60,
        daylight: true,
      }
      zone.start = parseRuleDate(start)
      zone.end = parseRuleDate(end)
    }
  }
  zones.set(name, zone)
  return zone
}

/** The local time of a rule in one year, as if it were UTC. */
function ruleTime(
  year: number,
  { month, week, weekday, time }: RuleDate,
): number {
  const first = Date.UTC(year, month - 1, 1)
  let day =
    1 + ((weekday - new Date(first).getUTCDay() + 7) % 7) + (week - 1) * 7
  const length = new Date(Date.UTC(year, month, 0)).getUTCDate()
  while (day > length) day -= 7
  return first + (day - 1) * DAY + time * MINUTE
}

/** The offset of a zone at a time in milliseconds. Before 1970 it is the first one. */
export function zoneOffset(name: string, time: number): ZoneOffset {
  const zone = loadZone(name)
  const { transitions } = zone
  const last = transitions.length - 1
  if (last >= 0 && time < transitions[last]) {
    let low = 0
    let high = last
    while (low < high) {
      const middle = (low + high) >> 1
      if (time < transitions[middle]) high = middle
      else low = middle + 1
    }
    return zone.offsets[parseInt(zone.sequence[low], 36)]
  }
  if (!zone.daylight || !zone.start || !zone.end) return zone.standard
  const year = new Date(time + zone.standard.offset * MINUTE).getUTCFullYear()
  const start = ruleTime(year, zone.start) - zone.standard.offset * MINUTE
  const end = ruleTime(year, zone.end) - zone.daylight.offset * MINUTE
  const inside =
    start < end ? time >= start && time < end : time >= start || time < end
  return inside ? zone.daylight : zone.standard
}

let metazones: Map<string, string> | undefined
let metazoneHistory: Map<string, string[]> | undefined
let aliases: Map<string, string> | undefined

/** The current CLDR name of an old zone name. */
export function cldrZone(name: string): string {
  aliases ??= new Map(
    data.aliases.split('\n').map((line) => line.split(' ') as [string, string]),
  )
  return aliases.get(name) ?? name
}

/** The CLDR group of zones with a common name at a time, such as `America_Eastern`. */
export function metazone(name: string, time: number): string | undefined {
  if (!metazones || !metazoneHistory) {
    metazones = new Map()
    for (const line of data.metazones.split('\n')) {
      const [group, ...members] = line.split(' ')
      for (const member of members) metazones.set(member, group)
    }
    metazoneHistory = new Map(
      data.metazoneHistory.split('\n').map((line) => {
        const [zone, ...entries] = line.split(' ')
        return [zone, entries]
      }),
    )
  }
  const zone = metazones.has(name) ? name : cldrZone(name)
  const older = metazoneHistory.get(zone) ?? []
  for (let index = 0; index < older.length; index += 2) {
    if (time < Number(older[index + 1]) * 3_600_000) return older[index]
  }
  return metazones.get(zone) || undefined
}

const dateOffset = (time: number) => -new Date(time).getTimezoneOffset()

/** The times when `Date` changes its offset between two times, to the minute. */
function dateChanges(from: number, to: number): number[] {
  const changes: number[] = []
  for (let time = from; time < to; time += 7 * DAY) {
    let before = time
    let after = time + 7 * DAY
    if (dateOffset(before) === dateOffset(after)) continue
    while (after - before > MINUTE) {
      const middle = before + Math.floor((after - before) / 2)
      if (dateOffset(middle) === dateOffset(before)) before = middle
      else after = middle
    }
    changes.push(Math.floor(after / MINUTE) * MINUTE)
  }
  return changes
}

/**
 * The zone whose offsets are the same as those of `Date` on this device. Some
 * zones cannot be told apart, so the first match of `preferred` wins.
 */
export function guessTimeZone(preferred: readonly string[]): string {
  const now = Date.now()
  const samples = [now]
  for (let month = 1; month <= 24; month++)
    samples.push(now - month * 30.4 * DAY)
  for (const year of [2005, 2010, 2015, 2018, 2021]) {
    samples.push(Date.UTC(year, 0, 1), Date.UTC(year, 6, 1))
  }
  // Zones with the same offsets can change them on another day or hour.
  for (const change of dateChanges(now - 3 * 365 * DAY, now + 365 * DAY)) {
    samples.push(change - MINUTE, change)
  }
  const expected = samples.map(dateOffset)
  const score = (name: string) =>
    samples.reduce(
      (count, time, index) =>
        count + (zoneOffset(name, time).offset === expected[index] ? 1 : 0),
      0,
    )
  let best = 'UTC'
  let bestScore = -1
  for (const name of [...preferred, ...timeZoneNames()]) {
    if (!name.includes('/') && name !== 'UTC') continue
    const value = score(name)
    if (value > bestScore) {
      best = name
      bestScore = value
    }
    if (value === samples.length) break
  }
  return canonicalTimeZone(best)
}
