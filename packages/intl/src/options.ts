/** Reads one option as the ECMA-402 GetOption operation does. */
export function getOption<T extends string, D extends T | undefined>(
  options: object,
  name: string,
  allowed: readonly T[] | undefined,
  fallback: D,
): T | D {
  const value = (options as Record<string, unknown>)[name]
  if (value === undefined) return fallback
  const text = String(value)
  if (allowed && !allowed.includes(text as T)) {
    throw new RangeError(
      `Value ${text} out of range for Intl options property ${name}`,
    )
  }
  return text as T
}

export function getBooleanOption(
  options: object,
  name: string,
): boolean | undefined {
  const value = (options as Record<string, unknown>)[name]
  return value === undefined ? undefined : Boolean(value)
}

export function getNumberOption(
  options: object,
  name: string,
  minimum: number,
  maximum: number,
): number | undefined {
  const value = (options as Record<string, unknown>)[name]
  if (value === undefined) return undefined
  const number = Number(value)
  if (!(number >= minimum && number <= maximum)) {
    throw new RangeError(`${name} value is out of range.`)
  }
  return Math.floor(number)
}

export function toOptions(options: unknown): object {
  if (options === undefined) return {}
  if (options === null)
    throw new TypeError('Cannot convert undefined or null to object')
  return Object(options) as object
}

export const WIDTHS = ['long', 'short', 'narrow'] as const
export type Width = (typeof WIDTHS)[number]

export interface FormatPart {
  type: string
  value: string
  source?: string
  unit?: string
}

export function joinParts(parts: readonly FormatPart[]): string {
  let text = ''
  for (const part of parts) text += part.value
  return text
}

/** Split `before {0} middle {1}` into texts and placeholder numbers. */
export function splitPlaceholders(pattern: string): (string | number)[] {
  return pattern
    .split(/(\{\d\})/)
    .filter((piece) => piece !== '')
    .map((piece) => (/^\{\d\}$/.test(piece) ? Number(piece[1]) : piece))
}
