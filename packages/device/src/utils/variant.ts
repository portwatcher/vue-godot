// Readers for values that come back from Godot calls. A Dictionary arrives as
// a wrapper with get(); the fallbacks keep fakes in tests simple.

export function readField(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  const getter = record['get']
  if (typeof getter === 'function') {
    const read = getter.call(value, key)
    if (read !== undefined && read !== null) return read
  }
  return record[key]
}

export function readString(value: unknown, key: string, fallback = ''): string {
  const read = readField(value, key)
  return read === undefined || read === null ? fallback : String(read)
}

export function readBoolean(value: unknown, key: string): boolean {
  return readField(value, key) === true
}

export function readNumber(value: unknown, key: string, fallback = 0): number {
  const read = Number(readField(value, key))
  return Number.isFinite(read) ? read : fallback
}
