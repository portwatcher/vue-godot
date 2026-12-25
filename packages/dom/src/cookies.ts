import { delay, warn } from './env.js'

/** Where the cookies with an end stay between two starts of the app. */
export interface CookieStore {
  /** The text of the last `write`, or null. */
  read(): string | null
  write(text: string): void
  /** Calls `save` before the app goes to the background or ends. */
  onLeave?(save: () => void): void
}

interface Cookie {
  value: string
  /** Milliseconds, or null for a cookie that ends with the app. */
  expires: number | null
}
type Kept = [name: string, value: string, expires: number]

/** `Max-Age` counts before `Expires`, as in browsers. */
function expiryOf(attributes: string[][]): number | null {
  let expires: number | null = null
  for (const [name, value = ''] of attributes) {
    if (name === 'max-age' && /^-?\d+$/.test(value)) return Date.now() + Number(value) * 1000
    if (name === 'expires') expires = Date.parse(value)
  }
  return Number.isNaN(expires) ? null : expires
}

/** Without `keep` the cookies are in memory only. */
export class CookieJar {
  private readonly cookies = new Map<string, Cookie>()
  private store: CookieStore | null = null
  private cancel: (() => void) | null = null

  get text(): string {
    this.dropOld()
    return [...this.cookies].map(([name, { value }]) => `${name}=${value}`).join('; ')
  }
  /** One cookie in the format of `document.cookie = …`. */
  set(text: string): void {
    const [pair, ...rest] = text.split(';')
    const at = pair.indexOf('=')
    const name = pair.slice(0, at).trim()
    const attributes = rest.map((part) => {
      const [key, ...value] = part.split('=')
      return [key.trim().toLowerCase(), value.join('=').trim()]
    })
    // As in browsers: a script cannot write a cookie that only a server may read.
    if (at < 1 || !name || attributes.some(([key]) => key === 'httponly')) return
    const wasKept = this.cookies.get(name)?.expires != null
    const expires = expiryOf(attributes)
    this.cookies.set(name, { value: pair.slice(at + 1).trim(), expires })
    if (wasKept || expires !== null) this.saveSoon()
  }
  /** Takes the cookies of the last start, and from now on writes each one with an end. */
  keep(store: CookieStore): void {
    this.save()
    this.store = store
    let changed = [...this.cookies.values()].some(({ expires }) => expires !== null)
    for (const [name, value, expires] of read(store)) {
      // The app can have written the same cookie before this call.
      if (this.cookies.has(name) || expires <= Date.now()) changed = true
      else this.cookies.set(name, { value, expires })
    }
    if (changed) this.saveSoon()
    store.onLeave?.(() => this.save())
  }
  /** Writes now what waits. */
  save(): void {
    if (!this.cancel) return
    this.cancel()
    this.cancel = null
    this.dropOld()
    const kept = [...this.cookies].flatMap(([name, { value, expires }]): Kept[] => (expires === null ? [] : [[name, value, expires]]))
    try {
      this.store?.write(JSON.stringify(kept))
    } catch (error) {
      warn(`The cookies were not kept: ${String(error)}`)
    }
  }

  /** Many changes of one frame are one write. */
  private saveSoon(): void {
    if (this.store) this.cancel ??= delay(() => this.save(), 0)
  }
  private dropOld(): void {
    for (const [name, { expires }] of this.cookies) {
      if (expires !== null && expires <= Date.now()) this.cookies.delete(name)
    }
  }
}

/** A broken file gives no cookie and no error. */
function read(store: CookieStore): Kept[] {
  try {
    const list: unknown = JSON.parse(store.read() ?? '[]')
    return Array.isArray(list) ? list.filter(isKept) : []
  } catch {
    return []
  }
}
function isKept(entry: unknown): entry is Kept {
  return Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string' && typeof entry[2] === 'number'
}

/** They belong to the app: all documents have the same ones. */
export const cookies = new CookieJar()

/**
 * Cookies with `Max-Age` or `Expires` then stay for the next start, as in a browser. Call it once, before
 * the app reads a cookie. `createCookieFile()` of `@vue-godot/dom/godot` gives a store.
 */
export function keepCookies(store: CookieStore): void {
  cookies.keep(store)
}
