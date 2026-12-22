// ---------------------------------------------------------------------------
// Minimal Headers implementation for the Godot JavaScript Runtime
// ---------------------------------------------------------------------------

import { trimCodes } from './trim.js'

export type GodotHeadersInit =
  | Record<string, string>
  | Iterable<readonly [string, string]>
  | GodotHeaders

const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9a-z]+$/

function normalizeName(name: string): string {
  const normalized = String(name).toLowerCase()
  if (!HEADER_NAME.test(normalized)) {
    throw new TypeError(`Invalid header name: ${JSON.stringify(name)}`)
  }
  return normalized
}

function isHttpWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d
}

function normalizeValue(value: string): string {
  const normalized = trimCodes(String(value), isHttpWhitespace)
  // A line break would let a value add its own headers to the request.
  if (/[\0\n\r]/.test(normalized)) {
    throw new TypeError('Invalid header value.')
  }
  return normalized
}

function isIterable(
  value: unknown,
): value is Iterable<readonly [string, string]> {
  return typeof (value as Iterable<unknown>)[Symbol.iterator] === 'function'
}

/**
 * `Headers` class compatible with the Fetch API surface.
 */
export class GodotHeaders {
  private _map: Map<string, string[]> = new Map()

  constructor(init?: GodotHeadersInit | null) {
    if (init === undefined || init === null) return
    if (init instanceof GodotHeaders) {
      init._map.forEach((values, key) => this._map.set(key, values.slice()))
    } else if (isIterable(init)) {
      for (const [name, value] of init) this.append(name, value)
    } else {
      for (const name of Object.keys(init)) this.append(name, init[name])
    }
  }

  append(name: string, value: string): void {
    const key = normalizeName(name)
    const existing = this._map.get(key)
    if (existing) {
      existing.push(normalizeValue(value))
    } else {
      this._map.set(key, [normalizeValue(value)])
    }
  }

  delete(name: string): void {
    this._map.delete(normalizeName(name))
  }

  get(name: string): string | null {
    const values = this._map.get(normalizeName(name))
    return values ? values.join(', ') : null
  }

  has(name: string): boolean {
    return this._map.has(normalizeName(name))
  }

  set(name: string, value: string): void {
    this._map.set(normalizeName(name), [normalizeValue(value)])
  }

  /** Every `Set-Cookie` value; they must not be joined with a comma. */
  getSetCookie(): string[] {
    return [...(this._map.get('set-cookie') ?? [])]
  }

  forEach(
    callback: (value: string, key: string, parent: GodotHeaders) => void,
  ): void {
    for (const [key, value] of this) callback(value, key, this)
  }

  *entries(): IterableIterator<[string, string]> {
    for (const key of [...this._map.keys()].sort()) {
      const values = this._map.get(key) ?? []
      if (key === 'set-cookie') {
        for (const value of values) yield [key, value]
      } else {
        yield [key, values.join(', ')]
      }
    }
  }

  *keys(): IterableIterator<string> {
    for (const [key] of this.entries()) yield key
  }

  *values(): IterableIterator<string> {
    for (const [, value] of this.entries()) yield value
  }

  [Symbol.iterator](): IterableIterator<[string, string]> {
    return this.entries()
  }

  get [Symbol.toStringTag](): string {
    return 'Headers'
  }

  /**
   * Serialize to the `["Key: Value", ...]` format that Godot's
   * HTTPClient.request() expects.
   */
  toGodotArray(): string[] {
    const result: string[] = []
    this._map.forEach((values, key) => {
      for (const v of values) {
        result.push(`${key}: ${v}`)
      }
    })
    return result
  }

  /**
   * Parse Godot's `PackedStringArray` header format (`"Key: Value"` lines).
   */
  static fromGodotArray(headers: string[]): GodotHeaders {
    const h = new GodotHeaders()
    for (const line of headers) {
      const colonIdx = line.indexOf(':')
      if (colonIdx === -1) continue
      const key = line.slice(0, colonIdx).trim()
      const value = line.slice(colonIdx + 1).trim()
      try {
        h.append(key, value)
      } catch {
        // Skip a malformed response header instead of failing the response.
      }
    }
    return h
  }
}
