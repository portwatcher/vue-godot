// Cases without network or engine state. Node runs them through
// web-apis.test.mjs, the Godot JavaScript runtime through core.suite.ts.

export function check(condition, message = 'check failed') {
  if (!condition) throw new Error(message)
}

export function equal(actual, expected, message = '') {
  const a = JSON.stringify(actual)
  const b = JSON.stringify(expected)
  if (a !== b) throw new Error(`${message} got ${a}, expected ${b}`)
}

export function thrown(run) {
  try {
    run()
  } catch (error) {
    return error
  }
  throw new Error('expected an exception')
}

export async function rejection(promise) {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('expected a rejection')
}

const delay = (ms, api) => new Promise((resolve) => api.setTimeout(resolve, ms))

const URL_KEYS = [
  'href',
  'origin',
  'protocol',
  'username',
  'password',
  'host',
  'hostname',
  'port',
  'pathname',
  'search',
  'hash',
]

/** web-platform-tests URL data; returns the pass count for the report. */
function runUrlData(api, data) {
  const failures = []
  let passed = 0
  const report = (ok, detail) => {
    if (ok) passed++
    else failures.push(detail())
  }

  for (const entry of data.parse) {
    if (typeof entry === 'string') continue
    const base = entry.base ?? undefined
    const url = api.GodotURL.parse(entry.input, base)
    const wrong = entry.failure
      ? url && 'href'
      : url
        ? URL_KEYS.find((key) => key in entry && url[key] !== entry[key])
        : 'parse'
    report(!wrong, () => ['parse', entry.input, base, wrong])
  }
  for (const [property, entries] of Object.entries(data.setters)) {
    if (property === 'comment') continue
    for (const entry of entries) {
      const url = new api.GodotURL(entry.href)
      try {
        url[property] = entry.new_value
      } catch {
        // Only `href` throws, and then the URL must not change.
      }
      const wrong = Object.keys(entry.expected).find(
        (key) => url[key] !== entry.expected[key],
      )
      report(!wrong, () => [property, entry.href, entry.new_value, wrong])
    }
  }
  for (const entry of data.toAscii) {
    if (typeof entry === 'string') continue
    const url = api.GodotURL.parse(`https://${entry.input}/x`)
    report((url?.host ?? null) === entry.output, () => [
      'toascii',
      entry.input,
      url?.host,
      entry.output,
    ])
  }

  check(failures.length === 0, JSON.stringify(failures.slice(0, 10)))
  return `${passed} of ${passed + failures.length} URL data entries`
}

export function createSharedCases(api, urlData) {
  const {
    GodotAbortController,
    GodotAbortSignal,
    GodotBlob,
    GodotBroadcastChannel,
    GodotDOMException,
    GodotEvent,
    GodotEventTarget,
    GodotFile,
    GodotFormData,
    GodotHeaders,
    GodotMediaStream,
    GodotMediaStreamTrack,
    GodotMessageChannel,
    GodotMessageEvent,
    GodotRequest,
    GodotResponse,
    GodotTextDecoder,
    GodotTextDecoderStream,
    GodotTextEncoder,
    GodotTextEncoderStream,
    GodotURL,
    GodotURLSearchParams,
    ReadableStream,
    structuredClone,
  } = api

  const tick = () => new Promise((resolve) => api.setTimeout(resolve, 20))
  const until = async (done) => {
    for (let round = 0; round < 100 && !done(); round++) await tick()
    check(done(), 'nothing arrived within two seconds')
  }

  return [
    ['URL: web-platform-tests data', () => runUrlData(api, urlData)],
    [
      'URL: URL objects, live searchParams, canParse',
      () => {
        const base = new GodotURL('https://a.test/x/y?q=1#h')
        equal(new GodotURL('../z', base).href, 'https://a.test/z')
        equal(new GodotURL('?p=2', base).href, 'https://a.test/x/y?p=2')
        equal(new GodotURL('#k', base).href, 'https://a.test/x/y?q=1#k')
        equal(new GodotURL(base).href, base.href)
        base.searchParams.append('ö', 'a b')
        equal(base.href, 'https://a.test/x/y?q=1&%C3%B6=a+b#h')
        base.search = '?r=%zz&s=%ff'
        equal(base.searchParams.get('r'), '%zz')
        equal(base.searchParams.get('s'), '\ufffd')
        base.searchParams.delete('r')
        base.searchParams.delete('s')
        equal(base.href, 'https://a.test/x/y#h')
        check(!GodotURL.canParse('/x'))
        check(GodotURL.canParse('/x', 'https://a.test'))
        equal(thrown(() => new GodotURL('nope')).name, 'TypeError')
        equal(JSON.stringify({ u: base }), '{"u":"https://a.test/x/y#h"}')
      },
    ],
    [
      'URLSearchParams: form encoding and order',
      () => {
        const params = new GodotURLSearchParams({ a: "!'()*~ -._", ü: '&=+' })
        equal(params.toString(), 'a=%21%27%28%29*%7E+-._&%C3%BC=%26%3D%2B')
        const sorted = new GodotURLSearchParams('z=1&A=2&a=3&z=0')
        sorted.sort()
        equal(sorted.toString(), 'A=2&a=3&z=1&z=0')
      },
    ],
    [
      'AbortSignal: reason, throwIfAborted, onabort',
      () => {
        const controller = new GodotAbortController()
        const events = []
        controller.signal.onabort = (event) => events.push(event.type)
        controller.signal.addEventListener('abort', (event) =>
          events.push(event.target === controller.signal),
        )
        controller.signal.throwIfAborted()
        controller.abort()
        controller.abort('second')
        equal(events, ['abort', true])
        equal(controller.signal.reason.name, 'AbortError')
        equal(thrown(() => controller.signal.throwIfAborted()).code, 20)
        equal(GodotAbortSignal.abort('why').reason, 'why')
        equal(GodotAbortSignal.abort(null).reason, null)
      },
    ],
    [
      'AbortSignal: timeout',
      async () => {
        const signal = GodotAbortSignal.timeout(30)
        check(!signal.aborted)
        await delay(80, api)
        check(signal.aborted)
        equal(signal.reason.name, 'TimeoutError')
        equal(thrown(() => GodotAbortSignal.timeout(-1)).name, 'TypeError')
      },
    ],
    [
      'AbortSignal: any',
      () => {
        const a = new GodotAbortController()
        const b = new GodotAbortController()
        const any = GodotAbortSignal.any([a.signal, b.signal])
        check(!any.aborted)
        b.abort('b')
        a.abort('a')
        equal(any.reason, 'b')
        equal(GodotAbortSignal.any([a.signal]).reason, 'a')
        check(!GodotAbortSignal.any([]).aborted)
      },
    ],
    [
      'EventTarget: once, signal, handleEvent, stopImmediatePropagation',
      () => {
        const target = new GodotEventTarget()
        const calls = []
        const controller = new GodotAbortController()
        target.addEventListener('x', () => calls.push('once'), { once: true })
        target.addEventListener('x', () => calls.push('signal'), {
          signal: controller.signal,
        })
        target.addEventListener('x', {
          handleEvent: () => calls.push('object'),
        })
        target.dispatchEvent(new GodotEvent('x'))
        controller.abort()
        target.addEventListener('x', (event) =>
          event.stopImmediatePropagation(),
        )
        target.addEventListener('x', () => calls.push('never'))
        target.dispatchEvent(new GodotEvent('x'))
        equal(calls, ['once', 'signal', 'object', 'object'])
      },
    ],
    [
      'DOMException',
      () => {
        const error = new GodotDOMException('m', 'TimeoutError')
        equal(
          [error.name, error.message, error.code],
          ['TimeoutError', 'm', 23],
        )
        check(error instanceof Error)
      },
    ],
    [
      'TextDecoder: invalid input, stream, BOM, views',
      () => {
        const decode = (bytes, options) =>
          new GodotTextDecoder('utf-8', options).decode(new Uint8Array(bytes))
        equal(decode([0x61, 0xff, 0x62]), 'a\ufffdb')
        equal(decode([0xf0, 0x9f, 0x98]), '\ufffd')
        equal(decode([0xc0, 0x80, 0xed, 0xa0, 0x80]), '\ufffd'.repeat(5))
        equal(decode([0xef, 0xbb, 0xbf, 0x61]), 'a')
        equal(decode([0xef, 0xbb, 0xbf], { ignoreBOM: true }), '\ufeff')
        equal(thrown(() => decode([0xff], { fatal: true })).name, 'TypeError')
        const text = 'aé漢😀'.repeat(3000)
        const bytes = new GodotTextEncoder().encode(text)
        check(decode(bytes) === text, 'long text')
        const decoder = new GodotTextDecoder()
        let streamed = ''
        for (let i = 0; i < 100; i++) {
          streamed += decoder.decode(bytes.subarray(i, i + 1), { stream: true })
        }
        streamed += decoder.decode(bytes.subarray(100))
        check(streamed === text, 'byte by byte')
        const view = new DataView(bytes.buffer, 1, 2)
        equal(new GodotTextDecoder().decode(view), 'é')
        equal(thrown(() => new GodotTextDecoder('latin1')).name, 'RangeError')
      },
    ],
    [
      'TextEncoder: lone surrogates, encodeInto',
      () => {
        const encoder = new GodotTextEncoder()
        equal([...encoder.encode('\ud800x')], [0xef, 0xbf, 0xbd, 0x78])
        const target = new Uint8Array(4)
        equal(encoder.encodeInto('a漢é', target), { read: 2, written: 4 })
      },
    ],
    [
      'Text streams through pipeThrough',
      async () => {
        const text = 'x漢😀y'
        const bytes = new GodotTextEncoder().encode(text)
        const source = new ReadableStream({
          start(controller) {
            for (const byte of bytes) controller.enqueue(new Uint8Array([byte]))
            controller.close()
          },
        })
        let output = ''
        const decoded = source.pipeThrough(new GodotTextDecoderStream())
        for await (const chunk of decoded) output += chunk
        equal(output, text)

        const units = new ReadableStream({
          start(controller) {
            for (const unit of text.split('')) controller.enqueue(unit)
            controller.close()
          },
        }).pipeThrough(new GodotTextEncoderStream())
        equal(await new GodotResponse(units).text(), text)
      },
    ],
    [
      'Headers: iteration, joining, validation',
      () => {
        const headers = new GodotHeaders([
          ['X-B', ' 2 '],
          ['a', '1'],
          ['x-b', '3'],
          ['Set-Cookie', 'c=1'],
          ['set-cookie', 'd=2'],
        ])
        equal(
          [...headers],
          [
            ['a', '1'],
            ['set-cookie', 'c=1'],
            ['set-cookie', 'd=2'],
            ['x-b', '2, 3'],
          ],
        )
        equal(headers.getSetCookie(), ['c=1', 'd=2'])
        equal(new GodotHeaders(new Map([['k', 'v']])).get('K'), 'v')
        equal(thrown(() => headers.set('a', 'x\r\ny: z')).name, 'TypeError')
        equal(thrown(() => headers.set('a b', 'x')).name, 'TypeError')
      },
    ],
    [
      'Response: body, bodyUsed, null bodies',
      async () => {
        const response = new GodotResponse('hello')
        check(response.body instanceof ReadableStream)
        check(!response.bodyUsed)
        equal(response.headers.get('content-type'), 'text/plain;charset=UTF-8')
        equal(await response.text(), 'hello')
        check(response.bodyUsed)
        equal((await rejection(response.text())).name, 'TypeError')
        equal(new GodotResponse(null, { status: 204 }).body, null)
        equal(new GodotResponse().body, null)
        equal(await new GodotResponse(null).text(), '')
        equal(
          thrown(() => new GodotResponse('x', { status: 204 })).name,
          'TypeError',
        )
        equal(await GodotResponse.json({ a: 1 }).json(), { a: 1 })
        equal(GodotResponse.error().type, 'error')
      },
    ],
    [
      'Response: reader marks the body as used, clone splits it',
      async () => {
        const read = new GodotResponse('abc')
        const reader = read.body.getReader()
        const { value } = await reader.read()
        equal([...value], [97, 98, 99])
        check(read.bodyUsed)

        const stream = new ReadableStream({
          pull(controller) {
            controller.enqueue(new Uint8Array([111, 107]))
            controller.close()
          },
        })
        const original = new GodotResponse(stream)
        const copy = original.clone()
        equal(await copy.text(), 'ok')
        check(!original.bodyUsed)
        equal(await original.text(), 'ok')
      },
    ],
    [
      'Request: bodies, content types, clone',
      async () => {
        const init = { method: 'post', keepalive: true }
        const params = new GodotRequest('https://a.test/', {
          ...init,
          body: new GodotURLSearchParams({ a: 'b c' }),
        })
        equal(params.method, 'POST')
        check(params.keepalive)
        check(
          params.headers
            .get('content-type')
            .startsWith('application/x-www-form-urlencoded'),
        )
        equal(await params.clone().text(), 'a=b+c')
        const view = new Uint8Array([1, 2, 3, 4]).subarray(1, 3)
        const bytes = new GodotRequest('https://a.test/', {
          ...init,
          body: view,
        })
        view[0] = 9
        equal([...(await bytes.bytes())], [2, 3])
        equal(bytes.headers.get('content-type'), null)
        const url = new GodotURL('https://a.test/a/../b')
        equal(new GodotRequest(url).url, 'https://a.test/b')
      },
    ],
    [
      'Blob, File, FormData',
      async () => {
        const blob = new GodotBlob(['a', new DataView(new ArrayBuffer(1))])
        equal(blob.size, 2)
        equal(Object.prototype.toString.call(blob), '[object Blob]')
        equal(await new GodotResponse(blob.stream()).arrayBuffer(), {})
        const form = new GodotFormData()
        form.append('n', 5)
        form.append('f', new GodotFile(['漢'], 'a"b.txt', { type: 'text/x' }))
        const text = await new GodotResponse(form).text()
        check(text.includes('name="n"\r\n\r\n5\r\n'), text)
        check(text.includes('filename="a%22b.txt"'), text)
        check(text.includes('Content-Type: text/x\r\n\r\n漢\r\n'), text)
      },
    ],
    [
      'structuredClone',
      () => {
        const source = {
          date: new Date(5),
          map: new Map([[{ k: 1 }, new Set([1])]]),
          re: /a/gi,
          view: new Uint16Array([1, 2, 3]).subarray(1),
          error: new RangeError('r', { cause: 'c' }),
          list: [1, , 3],
          none: undefined,
        }
        source.self = source
        const copy = structuredClone(source)
        check(copy !== source && copy.self === copy)
        check(copy.date instanceof Date && copy.date.getTime() === 5)
        check([...copy.map.values()][0].has(1))
        equal(String(copy.re), '/a/gi')
        equal([...copy.view], [2, 3])
        check(copy.view.buffer !== source.view.buffer)
        check(copy.error instanceof RangeError && copy.error.cause === 'c')
        check(!(1 in copy.list) && copy.list.length === 3)
        check('none' in copy)
        equal(thrown(() => structuredClone(() => 1)).name, 'DataCloneError')
        equal(thrown(() => structuredClone({ s: Symbol('s') })).code, 25)
        const buffer = new ArrayBuffer(4)
        const moved = structuredClone(buffer, { transfer: [buffer] })
        equal([buffer.byteLength, moved.byteLength], [0, 4])
      },
    ],
    [
      'structuredClone: DOMException, __proto__, transfer',
      () => {
        const error = structuredClone(new DOMException('m', 'AbortError'))
        equal([error.name, error.message, error.code], ['AbortError', 'm', 20])

        const data = JSON.parse('{"__proto__":{"admin":true},"b":1}')
        const copy = structuredClone(data)
        equal(Object.keys(copy), ['__proto__', 'b'])
        check(copy.admin === undefined, 'the prototype is unchanged')

        const buffer = new ArrayBuffer(4)
        const clone = (value, transfer) =>
          thrown(() => structuredClone(value, { transfer })).name
        equal(clone([buffer, () => 1], [buffer]), 'DataCloneError')
        equal(clone(1, [buffer, buffer]), 'DataCloneError')
        equal(clone(1, [new Uint8Array(1)]), 'DataCloneError')
        equal(buffer.byteLength, 4, 'a failed clone keeps the buffer')
        structuredClone(1, { transfer: [buffer] })
        equal(buffer.byteLength, 0, 'a listed buffer is always detached')
      },
    ],
    [
      'MediaStream: a set of tracks, and changes by the platform',
      () => {
        const make = (kind) =>
          new GodotMediaStreamTrack({ id: `t-${kind}`, kind, stop() {} })
        const [audio, video] = [make('audio'), make('video')]
        const stream = new GodotMediaStream([audio, audio])
        equal(stream.getTracks().length, 1)
        stream.addTrack(video)
        stream.addTrack(video)
        equal([stream.getAudioTracks()[0], stream.getVideoTracks()[0]], [audio, video])
        const copy = new GodotMediaStream(stream)
        check(copy.id !== stream.id && copy.getTracks()[1] === video)
        stream.removeTrack(video)
        equal([stream.getTracks().length, copy.getTracks().length], [1, 2])
        equal(new GodotMediaStream().active, false)

        const events = []
        const note = (event) => events.push([event.type, event.track === video])
        stream.onaddtrack = note
        stream.addEventListener('removetrack', note)
        stream.addTrack(video)
        stream.removeTrack(video)
        equal(events.length, 0, 'the app knows what it did itself')
        stream._changeTrack('addtrack', video)
        stream._changeTrack('addtrack', video)
        stream._changeTrack('removetrack', video)
        equal(JSON.stringify(events), '[["addtrack",true],["removetrack",true]]')

        const mutes = []
        video.onmute = () => mutes.push(video.muted)
        video.addEventListener('unmute', () => mutes.push(video.muted))
        video._setMuted(true)
        video._setMuted(true)
        video._setMuted(false)
        equal(JSON.stringify(mutes), '[true,false]')
        equal(String(stream), '[object MediaStream]')
      },
    ],
    [
      'MessageChannel: order, start, clone, close',
      async () => {
        const { port1, port2 } = new GodotMessageChannel()
        const got = []
        const next = (count) => until(() => got.length === count)
        const sent = { list: [1] }
        port1.postMessage(sent)
        sent.list.push(2)
        port1.postMessage('b')
        port2.addEventListener('message', (event) => got.push(event.data))
        await tick()
        equal(got.length, 0, 'a listener does not start the port')
        port2.start()
        equal(got.length, 0, 'a message arrives in a later task')
        await next(2)
        equal(JSON.stringify(got), '[{"list":[1]},"b"]')

        let event
        port1.onmessage = (message) => {
          event = message
          got.push(message.data)
        }
        const buffer = new Uint8Array([7]).buffer
        port2.postMessage(buffer, [buffer])
        equal(buffer.byteLength, 0, 'the buffer moved')
        await next(3)
        equal([...new Uint8Array(got[2])], [7])
        check(event instanceof GodotMessageEvent && event.target === port1)
        equal(thrown(() => port1.postMessage(() => 1)).name, 'DataCloneError')

        port1.postMessage('sent before the close')
        port1.close()
        port1.postMessage('lost')
        port2.postMessage('lost')
        await next(4)
        await tick()
        equal(got.slice(3), ['sent before the close'])
      },
    ],
    [
      'BroadcastChannel: same name, not itself, closed',
      async () => {
        const [a, b, c, other] = ['x', 'x', 'x', 'y'].map(
          (name) => new GodotBroadcastChannel(name),
        )
        const got = []
        const listen = (channel, label) => {
          channel.onmessage = ({ data }) => got.push([label, data])
        }
        listen(a, 'a')
        listen(b, 'b')
        listen(c, 'c')
        listen(other, 'other')
        a.postMessage({ n: 1 })
        c.close()
        b.postMessage(2)
        await until(() => got.length === 2)
        await tick()
        equal(JSON.stringify(got), '[["b",{"n":1}],["a",2]]')
        equal(
          thrown(() => c.postMessage(1)).name,
          'InvalidStateError',
          'a closed channel cannot send',
        )
        check(thrown(() => new GodotBroadcastChannel()) instanceof TypeError)
        equal(thrown(() => a.postMessage(Symbol('s'))).name, 'DataCloneError')
        for (const channel of [a, b, other]) channel.close()
      },
    ],
    [
      'Long runs of spaces do not block',
      () => {
        const spaces = ' '.repeat(100_000)
        const start = Date.now()
        const headers = GodotHeaders.fromGodotArray([`x:  a${spaces}b `])
        equal(headers.get('x').length, 100_002)
        const url = new GodotURL(` data:text/plain,a${spaces}b `)
        check(url.href.endsWith(' b'))
        const elapsed = Date.now() - start
        check(elapsed < 1000, `${elapsed} ms`)
      },
    ],
    [
      'URL: a query that starts with a question mark',
      () => {
        const url = new GodotURL('https://g.test/??a.js,b.js')
        equal([...url.searchParams.keys()], ['?a.js,b.js'])
        url.searchParams.append('t', '1')
        equal(url.href, 'https://g.test/?%3Fa.js%2Cb.js=&t=1')
        url.search = '??x'
        equal([...url.searchParams.keys()], ['?x'])
      },
    ],
    [
      'EventTarget: a signal removes only its own registration',
      () => {
        const target = new api.GodotEventTarget()
        const controller = new api.GodotAbortController()
        const { signal } = controller
        let calls = 0
        const listener = () => calls++
        target.addEventListener('x', listener, { signal })
        target.removeEventListener('x', listener)
        target.addEventListener('x', listener)
        controller.abort()
        target.dispatchEvent(new api.GodotEvent('x'))
        equal(calls, 1)
      },
    ],
    [
      'AbortSignal.any: listens only while it is observed',
      () => {
        const added = []
        const source = new api.GodotAbortController()
        const add = source.signal.addEventListener.bind(source.signal)
        const remove = source.signal.removeEventListener.bind(source.signal)
        source.signal.addEventListener = (type, listener) => {
          added.push(listener)
          add(type, listener)
        }
        source.signal.removeEventListener = (type, listener) => {
          added.splice(added.indexOf(listener), 1)
          remove(type, listener)
        }
        const other = new api.GodotAbortController()
        const any = api.GodotAbortSignal.any([source.signal, other.signal])
        equal(added.length, 0)
        const events = []
        const listener = () => events.push(any.reason)
        any.addEventListener('abort', listener)
        equal(added.length, 1)
        any.removeEventListener('abort', listener)
        equal(added.length, 0)

        const nested = api.GodotAbortSignal.any([any])
        nested.onabort = listener
        other.abort('first')
        source.abort('second')
        equal([any.aborted, any.reason], [true, 'first'])
        equal(
          [nested.aborted, nested.reason, events],
          [true, 'first', ['first']],
        )
        equal(added.length, 0)
      },
    ],
    [
      'Request: body keeps its source, a stream moves',
      async () => {
        const init = { method: 'POST', body: 'data' }
        const request = new GodotRequest('https://a.test/', init)
        check(request.body instanceof ReadableStream)
        check(!request._isStreamBody(), 'still a body with a length')
        equal(await new GodotRequest(request).text(), 'data')

        const body = new GodotResponse('x').body
        const first = new GodotRequest('https://a.test/', { ...init, body })
        const copy = first.clone()
        const second = new GodotRequest(first)
        check(first.bodyUsed && !second.bodyUsed)
        equal([await second.text(), await copy.text()], ['x', 'x'])

        const wrong = new ReadableStream({
          start(controller) {
            controller.enqueue(new ArrayBuffer(2))
            controller.close()
          },
        })
        equal(
          (await rejection(new GodotResponse(wrong).text())).name,
          'TypeError',
        )
      },
    ],
    [
      'Blob types and FileReader labels',
      async () => {
        equal(new GodotBlob([], { type: 'text/plain\r\nX: 1' }).type, '')
        const reader = new api.GodotFileReader()
        const loaded = new Promise((resolve) => (reader.onloadend = resolve))
        reader.readAsText(new GodotBlob(['hi']), 'ascii')
        await loaded
        equal(reader.result, 'hi')
      },
    ],
    [
      'Locale names become language tags',
      () => {
        const cases = {
          en_US: 'en-US',
          'en_US.UTF-8': 'en-US',
          ja: 'ja',
          'zh_CN_#Hans': 'zh-Hans-CN',
          'zh_TW_#Hant': 'zh-Hant-TW',
          zh_Hans_CN: 'zh-Hans-CN',
          'de_DE@euro': 'de-DE',
          es_419: 'es-419',
          C: 'en-US',
          '': 'en-US',
        }
        for (const [locale, tag] of Object.entries(cases)) {
          equal(api.localeToLanguageTag(locale), tag, locale)
        }
        const { languages, language, userAgent } = api.navigator
        equal(languages[0], language)
        check(/Godot\/4/.test(userAgent), userAgent)
        api.setNavigatorLanguages(['ko-KR', 'en'])
        equal(api.navigator.language, 'ko-KR')
        api.setNavigatorLanguages(null)
        equal(api.navigator.languages, languages)
      },
    ],
  ]
}
