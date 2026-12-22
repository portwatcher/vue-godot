import { clearFormatters } from './formatter-cache.js'
import { canonicalTimeZone, guessTimeZone, isTimeZone } from './time-zone.js'
import { systemTimeZone } from './host.js'

let configured: string | undefined
let detected: string | undefined

/** Zones to prefer when the device tells only its offsets. */
const COMMON_ZONES = [
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Phoenix',
  'America/Sao_Paulo',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Athens',
  'Europe/Moscow',
  'Africa/Lagos',
  'Africa/Johannesburg',
  'Asia/Dubai',
  'Asia/Karachi',
  'Asia/Kolkata',
  'Asia/Bangkok',
  'Asia/Shanghai',
  'Asia/Tokyo',
  'Australia/Sydney',
  'Pacific/Auckland',
]

export function setDefaultTimeZone(name: string | undefined): void {
  configured = name === undefined ? undefined : canonicalTimeZone(name)
  clearFormatters()
}

/** The app's choice, the system's zone, or the one with the same offsets. */
export function defaultTimeZone(): string {
  if (configured) return configured
  if (!detected) {
    const system = systemTimeZone()
    detected =
      system && isTimeZone(system)
        ? canonicalTimeZone(system)
        : guessTimeZone(COMMON_ZONES)
  }
  return detected
}
