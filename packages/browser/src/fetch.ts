// ---------------------------------------------------------------------------
// fetch() polyfill for the Godot JavaScript Runtime
// ---------------------------------------------------------------------------
// A thread of the runtime does the work (http-worker.ts), or else Godot's
// HTTPClient on the main thread (http-client.ts). The response resolves when
// its headers arrive. Its body is a stream when more of it is still to come.
// ---------------------------------------------------------------------------

import type { GodotAbortSignal } from './abort.js'
import { ByteSource } from './body.js'
import { GodotHeaders } from './headers.js'
import { ClientExchange } from './http-client.js'
import {
  abortable,
  networkError,
  type HttpExchange,
  type ResponseHead,
} from './http-exchange.js'
import { getHttpWorker, WorkerExchange } from './http-worker.js'
import {
  GodotRequest,
  type GodotRequestInit,
  type GodotRequestInput,
} from './request.js'
import {
  GodotResponse,
  isNullBodyStatus,
  isRedirectStatus,
} from './response.js'
import type { ReadableStream } from './streams.js'
import { GodotURL, resolveObjectURL } from './url.js'
import { decodeUtf8, percentDecodeToBytes } from './utf8.js'
import { base64ToBytes } from './base64.js'

export type GodotFetchInit = GodotRequestInit

// HTTPClient.Method enum values
const METHOD_MAP: Record<string, number> = {
  GET: 0,
  HEAD: 1,
  POST: 2,
  PUT: 3,
  DELETE: 4,
  OPTIONS: 5,
  TRACE: 6,
  CONNECT: 7,
  PATCH: 8,
}

// HTTPClient does not expose the reason phrase of the response.
const STATUS_TEXT: Record<number, string> = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted',
  204: 'No Content',
  206: 'Partial Content',
  301: 'Moved Permanently',
  302: 'Found',
  303: 'See Other',
  304: 'Not Modified',
  307: 'Temporary Redirect',
  308: 'Permanent Redirect',
  400: 'Bad Request',
  401: 'Unauthorized',
  402: 'Payment Required',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  408: 'Request Timeout',
  409: 'Conflict',
  410: 'Gone',
  413: 'Payload Too Large',
  415: 'Unsupported Media Type',
  422: 'Unprocessable Entity',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  501: 'Not Implemented',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
}

const MAX_REDIRECTS = 20

// ---------------------------------------------------------------------------
// Local schemes
// ---------------------------------------------------------------------------

function fetchBlobUrl(url: GodotURL): GodotResponse {
  const blob = resolveObjectURL(url.href.replace(/#.*$/, ''))
  if (!blob) throw networkError('the blob URL does not exist')
  return new GodotResponse(blob, {
    statusText: 'OK',
    headers: {
      'content-length': String(blob.size),
      'content-type': blob.type,
    },
    url: url.href,
  })
}

function fetchDataUrl(url: GodotURL): GodotResponse {
  const match = /^data:([^,]*?)(;\s*base64)?\s*,([^]*)$/i.exec(
    url.href.replace(/#.*$/, ''),
  )
  if (!match) throw networkError('invalid data URL')
  const [, type, base64, data] = match
  const decoded = percentDecodeToBytes(data)
  let bytes: Uint8Array
  try {
    bytes = base64
      ? base64ToBytes(decodeUtf8(decoded).replace(/\s+/g, ''))
      : decoded
  } catch {
    throw networkError('invalid base64 in a data URL')
  }
  return new GodotResponse(bytes, {
    statusText: 'OK',
    headers: {
      'content-type': type.startsWith(';')
        ? `text/plain${type}`
        : type || 'text/plain;charset=US-ASCII',
    },
    url: url.href,
  })
}

// ---------------------------------------------------------------------------
// Core fetch implementation
// ---------------------------------------------------------------------------

/** Header fields that describe a body, dropped when a redirect drops it. */
const BODY_HEADERS = [
  'content-encoding',
  'content-language',
  'content-length',
  'content-location',
  'content-type',
]

/** `patch` stays as written in `Request`, but Godot has only `PATCH`. */
function toGodotMethod(method: string): number {
  const name = method.toUpperCase()
  if (!Object.prototype.hasOwnProperty.call(METHOD_MAP, name)) {
    throw new TypeError(`fetch: unsupported method ${method}`)
  }
  return METHOD_MAP[name]
}

function redirectDropsBody(status: number, method: string): boolean {
  if (status === 303) return method !== 'GET' && method !== 'HEAD'
  return (status === 301 || status === 302) && method === 'POST'
}

function createExchange(
  url: GodotURL,
  signal: GodotAbortSignal | undefined,
  body: Uint8Array | ReadableStream<Uint8Array> | null,
): HttpExchange {
  const isStream = body !== null && !(body instanceof Uint8Array)
  const worker = isStream ? null : getHttpWorker()
  return worker
    ? new WorkerExchange(worker, url, signal)
    : new ClientExchange(url, signal)
}

async function fetchInternal(request: GodotRequest): Promise<GodotResponse> {
  const signal = request.signal
  const headers = new GodotHeaders(request.headers)
  let url = new GodotURL(request.url)
  let method = request.method
  // A redirect must not reach these: a server has no access to local data.
  if (url.protocol === 'blob:') return fetchBlobUrl(url)
  if (url.protocol === 'data:') return fetchDataUrl(url)
  toGodotMethod(method)

  let body: Uint8Array | ReadableStream<Uint8Array> | null = null
  if (request._isStreamBody()) body = request.body
  else if (request.hasBody) body = await request.bytes()

  for (let redirects = 0; ; redirects++) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw networkError(`unsupported scheme ${url.protocol}`)
    }

    const exchange = createExchange(url, signal, body)
    try {
      const sent = new GodotHeaders(headers)
      if (!sent.has('host')) sent.set('host', url.host)
      const head = await exchange.start(toGodotMethod(method), sent, body)
      const location = head.headers.get('location')

      if (
        !isRedirectStatus(head.status) ||
        location === null ||
        request.redirect === 'manual'
      ) {
        return createResponse(exchange, head, {
          method,
          url: url.href.replace(/#.*$/, ''),
          redirected: redirects > 0,
        })
      }

      exchange.close()
      if (request.redirect === 'error') {
        throw networkError('redirect response with redirect mode "error"')
      }
      if (redirects >= MAX_REDIRECTS) throw networkError('too many redirects')

      const next = GodotURL.parse(location, url)
      if (!next) throw networkError(`invalid redirect location ${location}`)
      if (redirectDropsBody(head.status, method)) {
        method = 'GET'
        body = null
        BODY_HEADERS.forEach((name) => headers.delete(name))
      } else if (body !== null && !(body instanceof Uint8Array)) {
        // A stream cannot be read a second time.
        throw networkError('a stream body cannot follow a redirect')
      }
      if (next.origin !== url.origin) {
        // Credentials belong to the origin that the caller named.
        headers.delete('authorization')
        headers.delete('cookie')
        headers.delete('host')
      }
      url = next
    } catch (error) {
      exchange.close()
      throw error
    }
  }
}

function createResponse(
  exchange: HttpExchange,
  head: ResponseHead,
  init: { method: string; url: string; redirected: boolean },
): GodotResponse {
  const hasBody = init.method !== 'HEAD' && !isNullBodyStatus(head.status)
  let response: GodotResponse | null = null
  const body = hasBody ? exchange.takeBody(() => response?._markUsed()) : null
  if (!hasBody) exchange.close()

  response = new GodotResponse(
    body instanceof Uint8Array ? new ByteSource(body) : body,
    {
      status: head.status,
      statusText: STATUS_TEXT[head.status] ?? '',
      headers: head.headers,
      url: init.url,
      redirected: init.redirected,
    },
  )._withType('basic')
  return response
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * `fetch()` implementation for the Godot JavaScript Runtime.
 *
 * It works without adding nodes to the scene tree. It resolves when the
 * response headers arrive; `response.body` streams the rest.
 *
 * Usage:
 *   import { fetch } from '@vue-godot/browser'
 *   const res = await fetch('https://api.example.com/data')
 *   const json = await res.json()
 */
export async function fetch(
  input: GodotRequestInput,
  init?: GodotFetchInit,
): Promise<GodotResponse> {
  const request = new GodotRequest(input, init)
  request.signal?.throwIfAborted()
  return abortable(request.signal, fetchInternal(request))
}
