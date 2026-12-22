import type { GodotAbortSignal } from './abort.js'
import { type GodotBodyInit, GodotBody } from './body.js'
import { GodotHeaders, type GodotHeadersInit } from './headers.js'
import { GodotURL } from './url.js'

export type { GodotHeadersInit } from './headers.js'

export type GodotRequestRedirect = 'follow' | 'manual' | 'error'

export type GodotRequestInput = string | GodotURL | GodotRequest

export interface GodotRequestInit {
  method?: string
  headers?: GodotHeadersInit
  body?: GodotBodyInit | null
  signal?: GodotAbortSignal | null
  redirect?: GodotRequestRedirect
  /**
   * Accepted for compatibility. A request here never depends on a page, so
   * every request already continues after navigation.
   */
  keepalive?: boolean
  /** Required by browsers for a `ReadableStream` body; optional here. */
  duplex?: 'half'
  /** These have no effect: there is no origin, cookie jar, or HTTP cache. */
  cache?: string
  credentials?: string
  mode?: string
}

const NORMALIZED_METHODS = /^(?:delete|get|head|options|post|put)$/i

/** Resolve against `location`, like a relative `fetch()` in a page. */
function resolveRequestUrl(input: string): string {
  const g: Record<string, unknown> = globalThis
  const location = g['location']
  const base =
    typeof location === 'object' && location !== null
      ? String((location as { href?: unknown }).href)
      : undefined
  const url = GodotURL.parse(input) ?? GodotURL.parse(input, base)
  if (!url) throw new TypeError(`Failed to parse URL from ${input}`)
  return url.href
}

export class GodotRequest extends GodotBody {
  readonly method: string
  readonly url: string
  readonly signal?: GodotAbortSignal
  readonly redirect: GodotRequestRedirect
  readonly keepalive: boolean
  readonly cache: string
  readonly credentials: string
  readonly mode: string

  private readonly _hasBody: boolean

  constructor(input: GodotRequestInput, init: GodotRequestInit = {}) {
    const source = input instanceof GodotRequest ? input : null
    const rawMethod = String(init.method ?? source?.method ?? 'GET')
    const method = NORMALIZED_METHODS.test(rawMethod)
      ? rawMethod.toUpperCase()
      : rawMethod
    const hasBody =
      init.body !== undefined ? init.body !== null : !!source?.hasBody
    if ((method === 'GET' || method === 'HEAD') && hasBody) {
      throw new TypeError('Request with GET/HEAD method cannot have a body.')
    }
    const body =
      init.body !== undefined ? init.body : (source?._takeBody() ?? null)

    super(new GodotHeaders(init.headers ?? source?.headers), body)
    this._hasBody = hasBody
    this.method = method
    this.url = source?.url ?? resolveRequestUrl(String(input))
    this.signal =
      (init.signal === undefined ? source?.signal : init.signal) ?? undefined
    this.redirect = init.redirect ?? source?.redirect ?? 'follow'
    this.keepalive = init.keepalive ?? source?.keepalive ?? false
    this.cache = init.cache ?? source?.cache ?? 'default'
    this.credentials = init.credentials ?? source?.credentials ?? 'same-origin'
    this.mode = init.mode ?? source?.mode ?? 'cors'
  }

  get hasBody(): boolean {
    return this._hasBody
  }

  clone(): GodotRequest {
    return new GodotRequest(this, { body: this._teeBody() })
  }
}
