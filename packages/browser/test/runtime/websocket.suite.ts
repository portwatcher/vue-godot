// First, because the clients read the globals when they load.
import '@vue-godot/browser/register'
import * as api from '@vue-godot/browser'
import { Fetch, WebSocket as WebSocketTransport } from 'engine.io-client'
import { Engine, OS, Performance } from 'godot'
import { io, type Socket } from 'socket.io-client'
import { check, equal } from './shared-cases.mjs'
import { createSuite } from './suite-runner'

const HTTPS = OS.get_environment('VG_TEST_HTTPS')
const UNTRUSTED = OS.get_environment('VG_TEST_UNTRUSTED')
const CLOSED = OS.get_environment('VG_TEST_CLOSED')
const WSS = `${HTTPS.replace('https:', 'wss:')}/ws`
/** The same server, 100 ms away. */
const SLOW_WSS = `${OS.get_environment('VG_TEST_SLOW').replace('https:', 'wss:')}/ws`

const delay = (ms: number) =>
  new Promise<void>((resolve) => api.setTimeout(resolve, ms))

function within<T>(name: string, promise: Promise<T>, ms = 8000): Promise<T> {
  return Promise.race([
    promise,
    delay(ms).then(() => {
      throw new Error(`timed out: ${name}`)
    }),
  ])
}

type SocketEvent = 'open' | 'message' | 'error' | 'close'

function next<T extends api.GodotEvent>(
  socket: api.GodotWebSocket,
  type: SocketEvent,
): Promise<T> {
  return within(
    type,
    new Promise((resolve) =>
      socket.addEventListener(type, (event) => resolve(event as T), {
        once: true,
      }),
    ),
  )
}

async function open(
  url = WSS,
  protocols?: string[],
): Promise<api.GodotWebSocket> {
  const socket = new api.GodotWebSocket(url, protocols)
  socket.binaryType = 'arraybuffer'
  await next(socket, 'open')
  return socket
}

async function reply(
  socket: api.GodotWebSocket,
  data: api.GodotWebSocketData,
): Promise<string | ArrayBuffer | api.GodotBlob> {
  const message = next<api.GodotMessageEvent>(socket, 'message')
  socket.send(data)
  return (await message).data
}

const engineMegabytes = () =>
  Number(Performance.get_monitor(Performance.Monitor.MEMORY_STATIC)) / 2 ** 20

const describe = ({ code, reason, wasClean }: api.GodotCloseEvent) =>
  `${code} ${reason} ${wasClean}`

/** The events of a connection that never opens. */
async function failure(url: string): Promise<string> {
  const socket = new api.GodotWebSocket(url)
  const events: string[] = []
  socket.onopen = () => events.push('open')
  socket.onerror = () => events.push('error')
  const { code } = await next<api.GodotCloseEvent>(socket, 'close')
  return `${events.join(' ')} ${code}`
}

async function withClient(
  options: Parameters<typeof io>[1],
  run: (socket: Socket) => Promise<string | void>,
): Promise<string | void> {
  const socket = io(HTTPS, {
    forceNew: true,
    reconnectionDelay: 50,
    reconnectionDelayMax: 200,
    ...options,
  })
  try {
    await connected(socket)
    return await run(socket)
  } finally {
    socket.disconnect()
  }
}

function connected(socket: Socket): Promise<void> {
  return within(
    'socket.io connect',
    new Promise((resolve) => socket.once('connect', () => resolve())),
  )
}

function disconnected(socket: Socket): Promise<string> {
  return within(
    'socket.io disconnect',
    new Promise((resolve) => socket.once('disconnect', resolve)),
  )
}

async function echo(socket: Socket, value: unknown): Promise<unknown> {
  return socket.timeout(5000).emitWithAck('echo', value)
}

/** Break the connection, then prove that the client comes back and works. */
async function survives(socket: Socket, breakIt: () => void): Promise<string> {
  const before = socket.id
  const lost = disconnected(socket)
  const back = lost.then(() => connected(socket))
  const start = Date.now()
  breakIt()
  const reason = await lost
  await back
  check(socket.id !== before, 'a new session')
  equal(await echo(socket, 'again'), 'again')
  return `${reason}, back after ${Date.now() - start} ms`
}

export default createSuite(() => [
  [
    'WebSocket over TLS sends text and binary',
    async () => {
      const socket = await open(WSS, ['other', 'chat'])
      equal(socket.protocol, 'chat')
      equal(socket.readyState, socket.OPEN)
      equal(await reply(socket, 'héllo 漢字 😀'), 'héllo 漢字 😀')
      const bytes = new Uint8Array([9, 0, 255, 3, 9]).subarray(1, 4)
      const echoed = (await reply(socket, bytes)) as ArrayBuffer
      equal([...new Uint8Array(echoed)].join(), '0,255,3')
      const blob = (await reply(
        socket,
        new api.GodotBlob(['blob']),
      )) as ArrayBuffer
      equal(new api.GodotTextDecoder().decode(blob), 'blob')
      socket.close(1000, 'done')
      equal(
        describe(await next<api.GodotCloseEvent>(socket, 'close')),
        '1000 done true',
      )
    },
  ],
  [
    'WebSocket passes large messages',
    async () => {
      const socket = await open()
      const start = Date.now()
      const big = (await reply(socket, 'big 5000000')) as ArrayBuffer
      equal(big.byteLength, 5_000_000)
      const sent = new Uint8Array(3_000_000).fill(5)
      equal(((await reply(socket, sent)) as ArrayBuffer).byteLength, 3_000_000)
      socket.close()
      return `5 MB in, 3 MB both ways: ${Date.now() - start} ms`
    },
  ],
  [
    'WebSocket receives one byte less than 16 MiB',
    async () => {
      const socket = await open()
      const size = 16 * 1024 * 1024
      const data = (await reply(socket, `big ${size - 1}`)) as ArrayBuffer
      equal(data.byteLength, size - 1)
      check(
        new Uint8Array(data).every((byte) => byte === 7),
        'the content',
      )
      const close = next<api.GodotCloseEvent>(socket, 'close')
      let messages = 0
      socket.onmessage = () => messages++
      socket.send(`big ${size}`)
      const { code, reason } = await close
      equal(messages, 0)
      return `16 MiB: ${code} ${reason}`
    },
  ],
  [
    'WebSocket gets the last message and the close code',
    async () => {
      const socket = await open()
      const close = next<api.GodotCloseEvent>(socket, 'close')
      equal(await reply(socket, 'close'), 'last message')
      equal(describe(await close), '4001 server says 再見 true')

      const plain = await open()
      const end = next<api.GodotCloseEvent>(plain, 'close')
      plain.send('close-without-code')
      equal((await end).code, 1005)

      const dropped = await open()
      const drop = next<api.GodotCloseEvent>(dropped, 'close')
      dropped.send('terminate')
      equal(describe(await drop), '1006  false')
    },
  ],
  [
    'WebSocket loses nothing when the server closes at once',
    async () => {
      for (let length = 0; length < 12; length++) {
        const socket = await open()
        const messages: string[] = []
        socket.onmessage = (event) => messages.push(event.data as string)
        const close = next<api.GodotCloseEvent>(socket, 'close')
        socket.send(`burst ${length}`)
        const tail = '.'.repeat(length)
        equal(describe(await close), `4002 ${tail}再見😀 true`)
        equal(messages.length, 20)
        messages.forEach((message, i) =>
          equal(message, '漢é😀x'.repeat(i) + tail),
        )
      }
    },
  ],
  [
    'WebSocket reads for a limited time in each frame',
    async () => {
      const ends = {
        'burst 0': '4002 再見😀 true',
        'burst-drop': '1006  false',
      }
      let most = 0
      for (const [command, expected] of Object.entries(ends)) {
        const socket = await open()
        const frames = new Map<number, number>()
        socket.onmessage = () => {
          OS.delay_msec(3)
          const frame = Engine.get_process_frames()
          frames.set(frame, (frames.get(frame) ?? 0) + 1)
        }
        const close = next<api.GodotCloseEvent>(socket, 'close')
        socket.send(command)
        equal(describe(await close), expected)
        const counts = [...frames.values()]
        equal(
          counts.reduce((sum, count) => sum + count),
          20,
          command,
        )
        most = Math.max(most, ...counts)
      }
      check(most <= 2, `${most} messages of 3 ms in one frame`)
    },
  ],
  [
    'WebSocket loses nothing when the app sends while messages wait',
    async () => {
      const results: string[] = []
      for (const inHandler of [false, true]) {
        for (const [command, expected] of [
          ['burst-numbers', '4004 bye true'],
          ['burst-drop', '1006  false'],
        ]) {
          const socket = await open()
          const messages: string[] = []
          let isSending = false
          let nested = 0
          socket.onmessage = (event) => {
            if (isSending) nested++
            messages.push(event.data as string)
            OS.delay_msec(3)
            if (inHandler) send()
          }
          const send = () => {
            isSending = true
            socket.send('hello')
            isSending = false
          }
          const close = next<api.GodotCloseEvent>(socket, 'close')
          socket.send(command)
          const timer = inHandler ? null : api.setInterval(send, 16)
          const end = describe(await close)
          if (timer !== null) api.clearInterval(timer)
          results.push(`${messages.length}`)
          equal(messages.join(), Array.from({ length: 20 }, (_, i) => i).join())
          equal(end, expected)
          equal(nested, 0, 'events inside send()')
        }
      }
      return results.join()
    },
  ],
  [
    'WebSocket loses nothing when the answer to a ping fails',
    async () => {
      for (const milliseconds of [0, 3, 20]) {
        const socket = await open(SLOW_WSS)
        const messages: string[] = []
        socket.onmessage = (event) => {
          messages.push(event.data as string)
          OS.delay_msec(milliseconds)
        }
        const close = next<api.GodotCloseEvent>(socket, 'close')
        socket.send('burst-ping')
        equal(describe(await close), '1006  false')
        equal(
          messages.join(),
          Array.from({ length: 20 }, (_, i) => i).join(),
          `${milliseconds} ms per handler`,
        )
      }
    },
  ],
  [
    'WebSocket reads what waits when the app closes it',
    async () => {
      const socket = await open()
      let messages = 0
      socket.onmessage = () => {
        messages++
        OS.delay_msec(3)
      }
      const first = next(socket, 'message')
      const close = next<api.GodotCloseEvent>(socket, 'close')
      socket.send('burst-open')
      await first
      await delay(0)
      const before = messages
      socket.close(1000, 'done')
      equal(describe(await close), '1000 done true')
      equal(messages, 20)
      return `${before} of ${messages} before close()`
    },
  ],
  [
    'WebSocket reports failed connections',
    async () => {
      equal(await failure(`${CLOSED.replace('http:', 'ws:')}/`), 'error 1006')
      equal(await failure(`${HTTPS}/refuse`), 'error 1006')
      equal(
        await failure(`${UNTRUSTED}/ws`),
        'error 1006',
        'an unknown certificate',
      )
      const socket = new api.GodotWebSocket(WSS)
      socket.close()
      equal(socket.readyState, socket.CLOSING)
      equal((await next<api.GodotCloseEvent>(socket, 'close')).code, 1006)
    },
  ],
  [
    'WebSocket sends everything before it closes',
    async () => {
      const report = await open()
      const socket = await open()
      // The server reads nothing for longer than the closing timeout.
      socket.send('pause 4000')
      await delay(100)
      const size = 8_000_000
      socket.send(new Uint8Array(size))
      socket.send(new Uint8Array(size))
      socket.send('end')
      const start = Date.now()
      socket.close(1000, 'done')
      equal(
        describe(await next<api.GodotCloseEvent>(socket, 'close')),
        '1000 done true',
      )
      equal(await reply(report, 'last-received'), `${2 * size + 3}`)
      report.close()
      return `${Date.now() - start} ms`
    },
  ],
  [
    'WebSocket closes once when a handler ends it',
    async () => {
      const socket = await open()
      let closes = 0
      socket.onclose = () => closes++
      socket.onmessage = () => socket.send(new Uint8Array(20_000_000))
      const close = next<api.GodotCloseEvent>(socket, 'close')
      socket.send('hello')
      equal((await close).code, 1006)
      await delay(100)
      equal(closes, 1)
    },
  ],
  [
    'WebSocket closes when the server does not answer',
    async () => {
      const socket = await open()
      socket.send('freeze')
      await delay(100)
      const start = Date.now()
      socket.close()
      equal(
        describe(await next<api.GodotCloseEvent>(socket, 'close')),
        '1006  false',
      )
      return `${Date.now() - start} ms`
    },
  ],
  [
    'WebSocket frees its buffers when it closes',
    async () => {
      const kept: api.GodotWebSocket[] = []
      const start = engineMegabytes()
      const ends: [string, (socket: api.GodotWebSocket) => void][] = [
        ['1000  true', (socket) => socket.close()],
        ['4001 server says 再見 true', (socket) => socket.send('close')],
        ['1006  false', (socket) => socket.send('terminate')],
      ]
      let whileOpen = 0
      for (const [expected, end] of ends) {
        const socket = await open(WSS, ['chat'])
        kept.push(socket)
        whileOpen = Math.max(whileOpen, engineMegabytes() - start)
        let closes = 0
        socket.onclose = () => closes++
        const close = next<api.GodotCloseEvent>(socket, 'close')
        end(socket)
        equal(describe(await close), expected)
        await delay(100)
        equal(closes, 1)
        equal(socket.readyState, socket.CLOSED)
        equal(socket.protocol, 'chat')
        equal(socket.bufferedAmount, 0)
      }
      check(whileOpen < 40, `${whileOpen.toFixed(1)} MB for an open socket`)
      const left = engineMegabytes() - start
      check(left < 8, `${left.toFixed(1)} MB left after ${kept.length} sockets`)
      return `${whileOpen.toFixed(0)} MB while open, ${left.toFixed(1)} MB after`
    },
  ],
  [
    'WebSocket takes a smaller maxPayload',
    async () => {
      const maxPayload = 64 * 1024 - 1
      const start = engineMegabytes()
      const socket = new api.GodotWebSocket(WSS, [], { maxPayload })
      socket.binaryType = 'arraybuffer'
      await next(socket, 'open')
      const used = engineMegabytes() - start
      check(used < 2, `${used.toFixed(1)} MB for an open socket`)

      // Together far more than fits in the buffer.
      const sizes: number[] = []
      const all = new Promise<void>((resolve) => {
        socket.onmessage = (event) => {
          sizes.push((event.data as ArrayBuffer).byteLength)
          if (sizes.length === 20) resolve()
        }
      })
      for (let i = 0; i < 20; i++) socket.send(`big ${maxPayload - i}`)
      await within('20 messages', all)
      sizes.forEach((size, i) => equal(size, maxPayload - i))
      // It is no limit for sending.
      socket.send(new Uint8Array(1_000_000))
      const { code } = await next<api.GodotCloseEvent>(socket, 'close')
      equal(sizes.length, 20)
      equal(code, 1009)

      // The longest close frame passes the smallest limit.
      const least = new api.GodotWebSocket(WSS, [], { maxPayload: 125 })
      await next(least, 'open')
      const close = next<api.GodotCloseEvent>(least, 'close')
      least.send('close-long')
      equal(describe(await close), `4003 ${'x'.repeat(123)} true`)
      return `${used.toFixed(1)} MB while open`
    },
  ],
  [
    'socket.io works with a smaller maxPayload',
    () => {
      let sockets = 0
      class SmallWebSocket extends WebSocketTransport {
        createSocket(uri: string, protocols?: string | string[]) {
          sockets++
          return new api.GodotWebSocket(uri, protocols, { maxPayload: 65535 })
        }
      }
      return withClient({ transports: [SmallWebSocket] }, async (socket) => {
        const text = '漢'.repeat(20_000)
        equal(await echo(socket, text), text)
        equal(sockets, 1)
      })
    },
  ],
  [
    'socket.io works over TLS',
    () =>
      withClient({ transports: ['websocket'] }, async (socket) => {
        equal(await echo(socket, { text: '漢字', list: [1, null] }), {
          text: '漢字',
          list: [1, null],
        })
        const binary = (await echo(socket, new Uint8Array([1, 2, 250]))) as
          | ArrayBuffer
          | Uint8Array
        equal([...new Uint8Array(binary as ArrayBuffer)].join(), '1,2,250')
      }),
  ],
  [
    'socket.io upgrades from fetch polling',
    () =>
      withClient(
        { transports: [Fetch, WebSocketTransport] },
        async (socket) => {
          const { engine } = socket.io
          const first = engine.transport.name
          if (first !== 'websocket') {
            await within(
              'upgrade',
              new Promise((resolve) => engine.once('upgrade', resolve)),
            )
          }
          equal(engine.transport.name, 'websocket')
          equal(await echo(socket, 'upgraded'), 'upgraded')
          return `${first} to websocket`
        },
      ),
  ],
  [
    'socket.io reconnects after the server drops the connection',
    () =>
      withClient({ transports: ['websocket'] }, (socket) =>
        survives(socket, () => socket.emit('drop')),
      ),
  ],
  [
    'socket.io reconnects after the link dies silently',
    () =>
      withClient({ transports: ['websocket'] }, (socket) =>
        survives(socket, () => socket.emit('freeze')),
      ),
  ],
  [
    'socket.io reconnects after the process slept',
    () =>
      withClient({ transports: ['websocket'] }, (socket) =>
        survives(socket, () =>
          socket.emit('suspend', OS.get_process_id(), 2500),
        ),
      ),
  ],
])
