interface Cookie {
  value: string
  /** Milliseconds, or null for a cookie that ends with the app. */
  expires: number | null
}

/** `localStorage`, or anything that keeps a text under a name. */
export interface CookieStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/** `Max-Age` counts before `Expires`, as in browsers. */
function expiryOf(attributes: string[]): number | null {
  let expires: number | null = null
  for (const attribute of attributes) {
    const [name, value = ''] = attribute.split('=').map((part) => part.trim())
    if (/^max-age$/i.test(name) && /^-?\d+$/.test(value)) return Date.now() + Number(value) * 1000
    if (/^expires$/i.test(name)) expires = Date.parse(value)
  }
  return Number.isNaN(expires) ? null : expires
}

/** The cookies of a document. Their domain, path and flags have no effect: there is one page and no server. */
export class CookieJar {
  private readonly cookies = new Map<string, Cookie>()
  private storage: CookieStorage | null = null
  private key = ''

  get text(): string {
    this.dropOld()
    return [...this.cookies].map(([name, { value }]) => `${name}=${value}`).join('; ')
  }
  write(text: string): void {
    const [pair, ...attributes] = text.split(';')
    const at = pair.indexOf('=')
    const name = pair.slice(0, at).trim()
    if (at < 1 || !name) return
    const wasKept = this.cookies.get(name)?.expires != null
    const expires = expiryOf(attributes)
    this.cookies.set(name, { value: pair.slice(at + 1).trim(), expires })
    if (wasKept || expires !== null) this.save()
  }
  /** Takes the cookies that `storage` has, and keeps each cookie with an end there from now on. */
  keep(storage: CookieStorage, key: string): void {
    this.storage = storage
    this.key = key
    for (const [name, value, expires] of read(storage.getItem(key))) {
      // The app can have written the same cookie before this call.
      if (!this.cookies.has(name)) this.cookies.set(name, { value, expires })
    }
    this.save()
  }

  private dropOld(): void {
    for (const [name, { expires }] of this.cookies) {
      if (expires !== null && expires <= Date.now()) this.cookies.delete(name)
    }
  }
  private save(): void {
    this.dropOld()
    const kept = [...this.cookies].flatMap(([name, { value, expires }]) => (expires === null ? [] : [[name, value, expires]]))
    this.storage?.setItem(this.key, JSON.stringify(kept))
  }
}

/** Data that is not ours gives no cookie. */
function read(text: string | null): [string, string, number][] {
  try {
    const list: unknown = JSON.parse(text ?? '[]')
    return Array.isArray(list) ? list.filter(isKept) : []
  } catch {
    return []
  }
}
function isKept(entry: unknown): entry is [string, string, number] {
  return Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string' && typeof entry[2] === 'number'
}
