// ---------------------------------------------------------------------------
// URLSearchParams polyfill for the Godot JavaScript Runtime
// ---------------------------------------------------------------------------

import {
  decodeUtf8,
  encodeUtf8,
  percentDecodeToBytes,
  percentEncodeByte,
} from './utf8.js'

export type GodotURLSearchParamsInit =
  | string
  | GodotURLSearchParams
  | Iterable<readonly [string, string]>
  | Record<string, string>

type SearchParamEntry = [string, string]

const NEEDS_DECODING = /[%\u{80}-\u{10ffff}]/u
const NEEDS_ENCODING = /[^A-Za-z0-9*\-._]/

function decodeParam(value: string): string {
  const spaced = value.replace(/\+/g, ' ')
  // Malformed escapes and invalid UTF-8 must not throw, unlike
  // decodeURIComponent().
  return NEEDS_DECODING.test(spaced)
    ? decodeUtf8(percentDecodeToBytes(spaced))
    : spaced
}

function encodeParam(value: string): string {
  if (!NEEDS_ENCODING.test(value)) return value
  return value.replace(/[^A-Za-z0-9*\-._]+/g, (run) => {
    const bytes = encodeUtf8(run)
    let output = ''
    for (let i = 0; i < bytes.length; i++) {
      output += bytes[i] === 0x20 ? '+' : percentEncodeByte(bytes[i])
    }
    return output
  })
}

function hasIterator(
  value: unknown,
): value is Iterable<readonly [string, string]> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { [Symbol.iterator]?: unknown })[Symbol.iterator] ===
      'function'
  )
}

/**
 * Web-compatible `URLSearchParams` subset.
 *
 * Stores duplicate keys in insertion order and serializes spaces as `+`, like
 * browser `URLSearchParams`. When owned by `GodotURL`, mutations update the
 * URL's `.search` and `.href` immediately.
 */
export class GodotURLSearchParams implements Iterable<SearchParamEntry> {
  private _entries: SearchParamEntry[] = []
  private _onChange: ((query: string) => void) | null = null

  constructor(init?: GodotURLSearchParamsInit) {
    if (init !== undefined) {
      this._appendInit(init)
    }
  }

  get size(): number {
    return this._entries.length
  }

  append(name: string, value: string): void {
    this._entries.push([String(name), String(value)])
    this._notifyChange()
  }

  delete(name: string, value?: string): void {
    const key = String(name)
    const expectedValue = value === undefined ? undefined : String(value)
    this._entries = this._entries.filter(([entryKey, entryValue]) => {
      if (entryKey !== key) return true
      return expectedValue !== undefined && entryValue !== expectedValue
    })
    this._notifyChange()
  }

  get(name: string): string | null {
    const key = String(name)
    const match = this._entries.find(([entryKey]) => entryKey === key)
    return match ? match[1] : null
  }

  getAll(name: string): string[] {
    const key = String(name)
    return this._entries
      .filter(([entryKey]) => entryKey === key)
      .map(([, value]) => value)
  }

  has(name: string, value?: string): boolean {
    const key = String(name)
    const expectedValue = value === undefined ? undefined : String(value)
    return this._entries.some(([entryKey, entryValue]) => {
      if (entryKey !== key) return false
      return expectedValue === undefined || entryValue === expectedValue
    })
  }

  set(name: string, value: string): void {
    const key = String(name)
    const nextValue = String(value)
    const nextEntries: SearchParamEntry[] = []
    let replaced = false

    for (const [entryKey, entryValue] of this._entries) {
      if (entryKey !== key) {
        nextEntries.push([entryKey, entryValue])
      } else if (!replaced) {
        nextEntries.push([key, nextValue])
        replaced = true
      }
    }

    if (!replaced) {
      nextEntries.push([key, nextValue])
    }

    this._entries = nextEntries
    this._notifyChange()
  }

  sort(): void {
    // The specification orders by UTF-16 code unit, not by locale.
    this._entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    this._notifyChange()
  }

  forEach(
    callback: (
      value: string,
      name: string,
      params: GodotURLSearchParams,
    ) => void,
  ): void {
    for (const [name, value] of this) callback(value, name, this)
  }

  *keys(): IterableIterator<string> {
    for (const [name] of this) yield name
  }

  *values(): IterableIterator<string> {
    for (const [, value] of this) yield value
  }

  *entries(): IterableIterator<SearchParamEntry> {
    // The loop sees what it changes itself. `core-js` looks at that, and
    // replaces `URL` and this class when it does not.
    for (let index = 0; index < this._entries.length; index++) {
      const [name, value] = this._entries[index]
      yield [name, value]
    }
  }

  get [Symbol.toStringTag](): string {
    return 'URLSearchParams'
  }

  toString(): string {
    return this._entries
      .map(([key, value]) => `${encodeParam(key)}=${encodeParam(value)}`)
      .join('&')
  }

  [Symbol.iterator](): IterableIterator<SearchParamEntry> {
    return this.entries()
  }

  /** @internal */
  _setChangeCallback(callback: ((query: string) => void) | null): void {
    this._onChange = callback
  }

  /** @internal */
  _replaceFromString(search: string): void {
    this._entries = []
    this._appendQueryString(search)
  }

  private _appendInit(init: GodotURLSearchParamsInit): void {
    if (typeof init === 'string') {
      this._appendQueryString(init)
      return
    }

    if (init instanceof GodotURLSearchParams) {
      for (const [key, value] of init) {
        this._entries.push([key, value])
      }
      return
    }

    if (hasIterator(init)) {
      for (const tuple of init) {
        const [key, value] = tuple
        this._entries.push([String(key), String(value)])
      }
      return
    }

    for (const key of Object.keys(init)) {
      this._entries.push([key, String(init[key])])
    }
  }

  private _appendQueryString(search: string): void {
    const query = search.startsWith('?') ? search.slice(1) : search
    if (!query) return

    for (const pair of query.split('&')) {
      if (pair === '') continue
      const equalsIndex = pair.indexOf('=')
      const key = equalsIndex === -1 ? pair : pair.slice(0, equalsIndex)
      const value = equalsIndex === -1 ? '' : pair.slice(equalsIndex + 1)
      this._entries.push([decodeParam(key), decodeParam(value)])
    }
  }

  private _notifyChange(): void {
    if (this._onChange) {
      this._onChange(this.toString())
    }
  }
}
