// First, because `ofetch` reads the globals when it loads.
import '@vue-godot/browser/register'
import * as api from '@vue-godot/browser'
import { Callable, ClassDB, OS, PackedByteArray } from 'godot'
import { ofetch } from 'ofetch'
import { check, equal, rejection } from './shared-cases.mjs'
import { createSuite } from './suite-runner'

const HTTP = OS.get_environment('VG_TEST_HTTP')
const OTHER = OS.get_environment('VG_TEST_OTHER')
const HTTPS = OS.get_environment('VG_TEST_HTTPS')
const UNTRUSTED = OS.get_environment('VG_TEST_UNTRUSTED')
const CLOSED = OS.get_environment('VG_TEST_CLOSED')

interface Echo {
  method: string
  url: string
  headers: Record<string, string>
  body: string | null
  length: number
  crc: number
}

const delay = (ms: number) =>
  new Promise<void>((resolve) => api.setTimeout(resolve, ms))

async function echo(init: api.GodotFetchInit, path = '/echo'): Promise<Echo> {
  const response = await api.fetch(HTTP + path, { method: 'POST', ...init })
  return (await response.json()) as Echo
}

async function pendingRequests(): Promise<number> {
  const response = await api.fetch(`${HTTP}/pending`)
  return ((await response.json()) as { pending: number }).pending
}

async function waitForNoPending(): Promise<void> {
  for (let i = 0; i < 40; i++) {
    if ((await pendingRequests()) === 0) return
    await delay(25)
  }
  throw new Error('the server still sees an open connection')
}

/** Whether the runtime has the class behind http-worker.ts. */
const hasWorker = ClassDB.class_exists('GodotJavaScriptHttp')

/** The number of the connection that the request went over, and its age in ms. */
async function usedConnection(
  origin: string,
): Promise<{ connection: number; age: number }> {
  return (await (await api.fetch(`${origin}/connection`)).json()) as {
    connection: number
    age: number
  }
}

const connection = async (origin = HTTP): Promise<number> =>
  (await usedConnection(origin)).connection

/** Connects ahead of a request, and sends the request `wait` ms later. */
async function afterPreconnect(
  origin: string,
  wait: number,
): Promise<{ stage: number; connections: number }> {
  const http = ClassDB.instantiate('GodotJavaScriptHttp') as unknown as {
    preconnect(host: string, port: number, tls: boolean): void
    send(...request: unknown[]): number
    get_connection_count(): number
    connect(signal: string, listener: Callable): void
  }
  const { hostname, port, protocol } = new api.GodotURL(origin)
  const server = [hostname, Number(port), protocol === 'https:'] as const
  const stage = new Promise<number>((resolve) => {
    const onChanged = (_id: unknown, stage: unknown) => {
      if (Number(stage) !== 1) resolve(Number(stage))
    }
    http.connect('changed', new Callable(onChanged))
  })
  http.preconnect(...server)
  if (wait > 0) await delay(wait)
  const host = `host: ${hostname}:${port}`
  http.send(...server, 0, '/json', [host], new PackedByteArray())
  return { stage: await stage, connections: http.get_connection_count() }
}

function crc32(bytes: Uint8Array): number {
  let crc = -1
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i]
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
    }
  }
  return ~crc >>> 0
}

function patternBytes(size: number): Uint8Array {
  const bytes = new Uint8Array(size)
  for (let i = 0; i < size; i++) bytes[i] = (i * 31) & 255
  return bytes
}

export default createSuite(() => [
  [
    'the project setting connects before the first request',
    async () => {
      if (!hasWorker) return 'not in this runtime'
      await delay(300)
      const { age } = await usedConnection(HTTPS)
      check(age > 100, `${age} ms`)
      return `connected ${age} ms before the first request`
    },
  ],
  [
    'a request takes the connection that is open or opens already',
    async () => {
      if (!hasWorker) return 'not in this runtime'
      const done = { stage: 2, connections: 1 }
      for (const origin of [HTTP, HTTPS]) {
        for (const wait of [0, 200]) {
          equal(await afterPreconnect(origin, wait), done, `${origin} after ${wait} ms`)
        }
      }
      // The request tries it once more on its own.
      equal(await afterPreconnect(CLOSED, 0), { stage: 3, connections: 2 })
    },
  ],
  [
    'json response with a body stream',
    async () => {
      const response = await api.fetch(`${HTTP}/json`)
      check(response.body instanceof api.ReadableStream, 'body is a stream')
      check(!response.bodyUsed)
      equal(response.headers.get('content-type'), 'application/json')
      equal(await response.json(), { ok: true, text: 'héllo 漢字 😀' })
      check(response.bodyUsed)
      equal(
        [response.status, response.statusText, response.type],
        [200, 'OK', 'basic'],
      )
    },
  ],
  [
    'ofetch: data, errors, query, retry',
    async () => {
      equal(await ofetch(`${HTTP}/json`), { ok: true, text: 'héllo 漢字 😀' })
      const posted = await ofetch<Echo>('/echo', {
        baseURL: HTTP,
        method: 'POST',
        query: { a: 'x y' },
        body: { n: 1 },
      })
      equal([posted.url, posted.body], ['/echo?a=x+y', '{"n":1}'])
      const failure = await rejection(ofetch(`${HTTP}/error`))
      equal((failure as Error & { data: unknown }).data, {
        message: 'no such thing',
      })
      equal(await ofetch(`${HTTP}/flaky?key=a`, { retry: 3 }), { attempts: 3 })
      const offline = await rejection(ofetch(CLOSED, { retry: 0 }))
      check(offline.message.includes('Failed to fetch'), offline.message)
      const blob = await ofetch(`${HTTP}/bytes?size=10`, {
        responseType: 'blob',
      })
      equal(blob.size, 10)
    },
  ],
  [
    'body arrives in parts',
    async () => {
      const start = Date.now()
      const response = await api.fetch(`${HTTP}/stream?count=5&delay=80`)
      const headTime = Date.now() - start
      check(headTime < 200, `headers after ${headTime} ms`)
      const times: number[] = []
      let text = ''
      const decoder = new api.GodotTextDecoderStream()
      for await (const part of response.body!.pipeThrough(decoder)) {
        times.push(Date.now() - start)
        text += part
      }
      check(times.length >= 4, `${times.length} parts`)
      check(times[times.length - 1] - times[0] > 200, times.join())
      equal(text, [0, 1, 2, 3, 4].map((i) => `data: ${i} 漢\n\n`).join(''))
      return `parts at ${times.join(', ')} ms`
    },
  ],
  [
    'large download',
    async () => {
      const start = Date.now()
      const response = await api.fetch(`${HTTP}/bytes?size=8000000`)
      const buffer = await response.arrayBuffer()
      equal(buffer.byteLength, 8000000)
      equal(new Uint8Array(buffer)[7999999], 'j'.charCodeAt(0))
      return `8 MB in ${Date.now() - start} ms`
    },
  ],
  [
    'end of body: close-delimited, truncated',
    async () => {
      const closed = await api.fetch(`${HTTP}/close-delimited`)
      equal(await closed.text(), 'until close')
      for (const path of ['/truncated', '/truncated-chunked']) {
        const response = await api.fetch(HTTP + path)
        const error = await rejection(response.text())
        equal([error.name, error.message], ['TypeError', 'Failed to fetch'])
      }
    },
  ],
  [
    'no body: 204, 304, HEAD',
    async () => {
      for (const code of [204, 304]) {
        const response = await api.fetch(`${HTTP}/status?code=${code}`)
        equal([response.status, response.body], [code, null])
        equal(await response.text(), '')
      }
      const head = await api.fetch(`${HTTP}/json`, { method: 'HEAD' })
      equal([head.status, head.body], [200, null])
    },
  ],
  [
    'network errors read like a browser',
    async () => {
      for (const url of [CLOSED, 'http://no-such-host.invalid/', 'foo://x/']) {
        const error = await rejection(api.fetch(url))
        equal([error.name, error.message], ['TypeError', 'Failed to fetch'])
        check((error as Error & { cause: unknown }).cause instanceof Error)
      }
    },
  ],
  [
    'request bodies',
    async () => {
      const text = await echo({ body: 'héllo' })
      equal([text.body, text.headers['content-length']], ['héllo', '6'])
      const query = await echo({ body: new api.GodotURLSearchParams('a=1 2') })
      equal(query.body, 'a=1+2')
      const empty = await echo({ body: '' })
      equal(empty.length, 0)
      const blob = await echo({
        body: new api.GodotBlob(['{}'], { type: 'application/json' }),
      })
      equal(blob.headers['content-type'], 'application/json')
    },
  ],
  [
    'upload: 5 MB of bytes',
    async () => {
      const bytes = patternBytes(5_000_000)
      const start = Date.now()
      const result = await echo({ body: bytes })
      const elapsed = Date.now() - start
      equal([result.length, result.crc], [bytes.length, crc32(bytes)])
      return `${elapsed} ms`
    },
  ],
  [
    'upload: FormData with a file',
    async () => {
      const form = new api.GodotFormData()
      form.append('title', '漢字')
      form.append('file', new api.GodotFile([patternBytes(300_000)], 'a.bin'))
      const expected = await new api.GodotResponse(form).bytes()
      const result = await echo({ body: form })
      check(
        /^multipart\/form-data; boundary=/.test(result.headers['content-type']),
      )
      equal(result.length, expected.length)
    },
  ],
  [
    'upload: ReadableStream',
    async () => {
      let index = 0
      const body = new api.ReadableStream<Uint8Array>({
        async pull(controller) {
          await delay(5)
          controller.enqueue(patternBytes(50_000))
          if (++index === 4) controller.close()
        },
      })
      const result = await echo({ body, duplex: 'half' })
      equal(result.length, 200_000)
      equal(result.headers['transfer-encoding'], 'chunked')
    },
  ],
  [
    'answer before the whole upload is sent',
    async () => {
      const response = await api.fetch(`${HTTP}/too-large`, {
        method: 'POST',
        body: patternBytes(20_000_000),
      })
      equal(response.status, 413)
    },
  ],
  [
    'early answer to a Request with a stream',
    async () => {
      let cancelled = false
      const body = new api.ReadableStream<Uint8Array>({
        async pull(controller) {
          await delay(5)
          controller.enqueue(patternBytes(100_000))
        },
        cancel() {
          cancelled = true
          throw new Error('cancel failed')
        },
      })
      const request = new api.GodotRequest(`${HTTP}/too-large`, {
        method: 'POST',
        body,
      })
      const response = await Promise.race([api.fetch(request), delay(5000)])
      check(response instanceof api.GodotResponse, 'fetch() settles')
      equal([response.status, cancelled], [413, true])
      await response.body?.cancel()
    },
  ],
  [
    'uploads: lower-case patch, wrong chunks',
    async () => {
      equal((await echo({ method: 'patch', body: 'x' })).method, 'PATCH')
      const body = new api.ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new ArrayBuffer(5) as unknown as Uint8Array)
          controller.close()
        },
      })
      equal((await rejection(echo({ body }))).name, 'TypeError')
    },
  ],
  [
    'abort: before, while waiting, while reading, by timeout',
    async () => {
      const before = await rejection(
        api.fetch(`${HTTP}/json`, { signal: api.GodotAbortSignal.abort() }),
      )
      equal(before.name, 'AbortError')

      const waiting = new api.GodotAbortController()
      const request = api.fetch(`${HTTP}/never`, { signal: waiting.signal })
      await delay(100)
      equal(await pendingRequests(), 1)
      const reason = new Error('stop')
      waiting.abort(reason)
      check((await rejection(request)) === reason, 'same reason object')
      await waitForNoPending()

      const reading = new api.GodotAbortController()
      const response = await api.fetch(`${HTTP}/stream?count=50`, {
        signal: reading.signal,
      })
      const reader = response.body!.getReader()
      await reader.read()
      const next = reader.read()
      reading.abort()
      equal((await rejection(next)).name, 'AbortError')

      const start = Date.now()
      const timeout = await rejection(
        api.fetch(`${HTTP}/never`, {
          signal: api.GodotAbortSignal.timeout(150),
        }),
      )
      equal(timeout.name, 'TimeoutError')
      const elapsed = Date.now() - start
      check(elapsed >= 149 && elapsed < 300, `${elapsed} ms`)
      await waitForNoPending()
    },
  ],
  [
    'abort while uploading, cancel of a body',
    async () => {
      const controller = new api.GodotAbortController()
      const body = new api.ReadableStream<Uint8Array>({
        async pull(stream) {
          await delay(20)
          stream.enqueue(new Uint8Array(10))
        },
      })
      const upload = api.fetch(`${HTTP}/echo`, {
        method: 'POST',
        body,
        signal: controller.signal,
      })
      await delay(80)
      controller.abort()
      equal((await rejection(upload)).name, 'AbortError')

      const response = await api.fetch(`${HTTP}/stream?count=50`)
      await response.body!.cancel()
      check(response.bodyUsed)
    },
  ],
  [
    'redirects',
    async () => {
      const init = {
        method: 'POST',
        body: 'data',
        headers: { authorization: 'Bearer secret' },
      }
      const to = (target: string, code: number) =>
        `${HTTP}/redirect?code=${code}&to=${encodeURIComponent(target)}`

      const found = await api.fetch(to('/echo?x=1', 302), init)
      const get = (await found.json()) as Echo
      equal([found.redirected, found.url], [true, `${HTTP}/echo?x=1`])
      equal(
        [get.method, get.length, get.headers['content-type'] ?? null],
        ['GET', 0, null],
      )
      equal(get.headers.authorization, 'Bearer secret')

      const moved = await api.fetch(to(`${OTHER}/echo`, 307), init)
      const post = (await moved.json()) as Echo
      equal([post.method, post.body], ['POST', 'data'])
      equal(post.headers.authorization ?? null, null, 'cross-origin')

      for (const target of [
        'data:text/html,x',
        api.createObjectURL(new api.GodotBlob(['x'])),
      ]) {
        const error = await rejection(api.fetch(to(target, 302)))
        equal(error.message, 'Failed to fetch', target)
      }
      const stream = await api.fetch(to(to('/echo', 302), 303), {
        method: 'POST',
        body: new api.GodotBlob(['data']).stream(),
      })
      equal(((await stream.json()) as Echo).method, 'GET')
      const looked = new api.GodotRequest(to('/echo', 307), init)
      check(looked.body !== null)
      const kept = (await (await api.fetch(looked)).json()) as Echo
      equal([kept.body, kept.headers['content-length']], ['data', '4'])

      const manual = await api.fetch(to('/json', 302), { redirect: 'manual' })
      equal(manual.status, 302)
      const refused = api.fetch(to('/json', 302), { redirect: 'error' })
      equal((await rejection(refused)).message, 'Failed to fetch')
    },
  ],
  [
    'https: a trusted server, and one that is not',
    async () => {
      const response = await api.fetch(`${HTTPS}/json`)
      equal(await response.json(), { ok: true, text: 'héllo 漢字 😀' })
      for (const size of [4, 1_000_000]) {
        const body = new api.GodotBlob([patternBytes(size)])
        for (const sent of [body, body.stream()]) {
          const init = { method: 'POST', body: sent }
          const posted = await api.fetch(`${HTTPS}/echo`, init)
          equal(((await posted.json()) as Echo).length, size)
        }
      }
      const error = await rejection(api.fetch(`${UNTRUSTED}/json`))
      equal(error.message, 'Failed to fetch')
      const { cause } = error as Error & { cause: Error }
      check(/TLS handshake failed/.test(cause.message), cause.message)
    },
  ],
  [
    'many requests share a few connections',
    async () => {
      if (!hasWorker) return 'not in this runtime'
      for (const origin of [HTTP, HTTPS]) {
        const first = await connection(origin)
        equal(await connection(origin), first)
        const all = await Promise.all(
          Array.from({ length: 40 }, () => connection(origin)),
        )
        const count = new Set(all).size
        check(count <= 6, `${count} connections`)
        check(all.includes(first))
      }
      // The server closes this one just when the next request comes.
      const used = await connection()
      await (await api.fetch(`${HTTP}/last-answer`)).text()
      const posted = await echo({ body: 'again' })
      equal(posted.body, 'again')
      check((await connection()) !== used)
    },
  ],
  [
    'gzip, but not for a range',
    async () => {
      if (!hasWorker) return 'not in this runtime'
      for (const count of [1, 1_000_000]) {
        const response = await api.fetch(`${HTTP}/packed?count=${count}`)
        const { accepts, text } = (await response.json()) as Record<
          string,
          string
        >
        equal([accepts, text.length], ['gzip', count * 2])
      }
      const headers = { range: 'bytes=0-' }
      const range = await api.fetch(`${HTTP}/packed?count=1`, { headers })
      equal(((await range.json()) as { accepts: string }).accepts, '')
    },
  ],
  [
    'a body that nobody can read any more',
    async () => {
      if (!hasWorker) return 'not in this runtime'
      await waitForNoPending()
      await (async () => {
        const response = await api.fetch(`${HTTP}/endless`)
        equal(response.status, 200)
      })()
      equal(await pendingRequests(), 1)
      const runtime = ClassDB.instantiate('GodotJavaScriptRuntimeInfo')
      for (let i = 0; i < 3; i++) {
        runtime.call('collect_garbage')
        await delay(20)
      }
      await waitForNoPending()
    },
  ],
  [
    'blob: and data: URLs, relative URLs',
    async () => {
      const url = api.createObjectURL(
        new api.GodotBlob(['x'], { type: 'text/x' }),
      )
      const blob = await (await api.fetch(url)).blob()
      equal([blob.type, await blob.text()], ['text/x', 'x'])
      const data = await api.fetch('data:text/plain;base64,aMOp')
      equal(await data.text(), 'hé')
      equal(await (await api.fetch('data:,a%20b')).text(), 'a b')
      equal(new Request('/x').url, 'http://localhost/x')
    },
  ],
  [
    'globals',
    () => {
      const g = globalThis as unknown as Record<string, unknown>
      check(g.window === globalThis && g.self === globalThis)
      for (const name of [
        'DOMException',
        'Event',
        'EventTarget',
        'ReadableStream',
        'TransformStream',
        'WritableStream',
        'TextDecoderStream',
        'TextEncoderStream',
        'structuredClone',
        'queueMicrotask',
      ]) {
        equal(typeof g[name], 'function', name)
      }
      check(navigator.languages.length > 0)
      return `${navigator.languages.join()} | ${navigator.userAgent}`
    },
  ],
])
