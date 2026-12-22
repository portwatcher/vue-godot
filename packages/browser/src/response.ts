// ---------------------------------------------------------------------------
// Response implementation for the Godot JavaScript Runtime
// ---------------------------------------------------------------------------

import { type GodotBodyInit, GodotBody } from './body.js'
import { GodotHeaders, type GodotHeadersInit } from './headers.js'
import { GodotURL } from './url.js'

export interface GodotResponseInit {
  status?: number
  statusText?: string
  headers?: GodotHeadersInit
  /** Set by `fetch()`; not part of the web constructor. */
  url?: string
  redirected?: boolean
}

export type GodotResponseType = 'default' | 'basic' | 'error'

const NULL_BODY_STATUSES = [101, 103, 204, 205, 304]
const REDIRECT_STATUSES = [301, 302, 303, 307, 308]

export function isNullBodyStatus(status: number): boolean {
  return NULL_BODY_STATUSES.includes(status)
}

export function isRedirectStatus(status: number): boolean {
  return REDIRECT_STATUSES.includes(status)
}

/** Fetch API `Response` with a streaming `body`. */
export class GodotResponse extends GodotBody {
  readonly ok: boolean
  readonly status: number
  readonly statusText: string
  readonly url: string
  readonly redirected: boolean
  readonly type: GodotResponseType = 'default'

  constructor(body?: GodotBodyInit | null, init: GodotResponseInit = {}) {
    const status = init.status ?? 200
    if (body !== null && body !== undefined && isNullBodyStatus(status)) {
      throw new TypeError(`Response with status ${status} cannot have a body.`)
    }
    super(new GodotHeaders(init.headers), body)
    this.status = status
    this.statusText = init.statusText ?? ''
    this.url = init.url ?? ''
    this.redirected = init.redirected ?? false
    this.ok = status >= 200 && status < 300
  }

  static json(data: unknown, init: GodotResponseInit = {}): GodotResponse {
    const text = JSON.stringify(data)
    if (text === undefined) {
      throw new TypeError('The data is not JSON serializable.')
    }
    const headers = new GodotHeaders(init.headers)
    if (!headers.has('content-type')) {
      headers.set('content-type', 'application/json')
    }
    return new GodotResponse(text, { ...init, headers })
  }

  static redirect(url: string | GodotURL, status = 302): GodotResponse {
    if (!isRedirectStatus(status)) {
      throw new RangeError(`Invalid redirect status ${status}.`)
    }
    return new GodotResponse(null, {
      status,
      headers: { location: new GodotURL(url).href },
    })
  }

  static error(): GodotResponse {
    return new GodotResponse(null, { status: 0 })._withType('error')
  }

  clone(): GodotResponse {
    return new GodotResponse(this._teeBody(), {
      status: this.status,
      statusText: this.statusText,
      headers: this.headers,
      url: this.url,
      redirected: this.redirected,
    })._withType(this.type)
  }

  /** @internal */
  _withType(type: GodotResponseType): this {
    ;(this as { type: GodotResponseType }).type = type
    return this
  }
}
