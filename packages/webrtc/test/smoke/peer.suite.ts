/** Runs in Godot with the add-on. scripts/smoke.mjs has Chrome, the servers and the way to it. */
import '@vue-godot/browser/register'
import '@vue-godot/webrtc/register'
import * as browser from '@vue-godot/browser'
import type { GodotMediaStreamTrack } from '@vue-godot/browser'
import { OS } from 'godot'
import { check, equal } from '../../../browser/test/runtime/shared-cases.mjs'
import { createSuite } from '../../../browser/test/runtime/suite-runner'
import { GodotRTCPeerConnection } from '@vue-godot/webrtc'
import type {
  GodotRTCConfiguration,
  GodotRTCDataChannel,
  GodotRTCIceCandidateInit,
  GodotRTCSessionDescriptionInit,
} from '@vue-godot/webrtc'

type Kind = 'audio' | 'video'
type ChromeEvent =
  | ['candidate', GodotRTCIceCandidateInit]
  | ['state' | 'open' | 'close' | 'track', string]

const { performance } = browser
const URL = OS.get_environment('VG_CHROME')
const TURN = JSON.parse(OS.get_environment('VG_TURN')) as {
  udp: number
  tcp: number
  tls: number
  username: string
  credential: string
}

const delay = (ms: number) =>
  new Promise<void>((resolve) => browser.setTimeout(resolve, ms))

/** Calls a function of chrome.html. */
async function chrome<T = null>(name: string, ...values: unknown[]): Promise<T> {
  const response = await browser.fetch(URL, {
    method: 'POST',
    body: JSON.stringify([name, ...values]),
  })
  const { value, error } = (await response.json()) as { value: T; error?: string }
  if (error) throw new Error(`Chrome: ${error}`)
  return value
}

async function until(what: string, done: () => unknown, ms = 15_000): Promise<number> {
  const start = performance.now()
  while (!(await done())) {
    if (performance.now() - start > ms) throw new Error(`waited too long for ${what}`)
    await delay(10)
  }
  return Math.round(performance.now() - start)
}

/** Two connections in this app, each with the candidates of the other. */
function withPair(
  run: (a: GodotRTCPeerConnection, b: GodotRTCPeerConnection) => Promise<unknown>,
): () => Promise<unknown> {
  return async () => {
    const [a, b] = [new GodotRTCPeerConnection(), new GodotRTCPeerConnection()]
    try {
      for (const [from, to] of [[a, b], [b, a]] as const) {
        from.onicecandidate = ({ candidate }) => void to.addIceCandidate(candidate)
      }
      return await run(a, b)
    } finally {
      a.close()
      b.close()
    }
  }
}

async function negotiate(a: GodotRTCPeerConnection, b: GodotRTCPeerConnection): Promise<void> {
  await a.setLocalDescription()
  await b.setRemoteDescription(a.localDescription!)
  await b.setLocalDescription()
  await a.setRemoteDescription(b.localDescription!)
}

const nextMessage = (channel: GodotRTCDataChannel) =>
  new Promise<string | ArrayBuffer>((resolve) =>
    channel.addEventListener('message', ({ data }) => resolve(data), { once: true }),
  )

/** A connection here with one in Chrome, and the candidates of both. */
class Session {
  readonly pc: GodotRTCPeerConnection
  readonly events: ChromeEvent[] = []
  readonly tracks: GodotMediaStreamTrack[] = []
  readonly messages: (string | ArrayBuffer)[] = []
  private readonly waiting: GodotRTCIceCandidateInit[] = []
  /** Chrome has not taken the offer that the candidates are for. */
  ignored = false
  private exchanging = false
  private running = true

  constructor(
    configuration: GodotRTCConfiguration = {},
    /** What a browser does to hide the addresses of its computer. */
    private readonly hideNames = false,
    /** Packets come together every so many milliseconds. */
    private readonly batch = 0,
  ) {
    this.pc = new GodotRTCPeerConnection(configuration)
    this.pc.onicecandidate = ({ candidate }) => {
      // Without it Chrome knows only the way through the batches.
      if (candidate && !this.ignored && !this.batch) void chrome('candidate', candidate)
    }
    this.pc.ontrack = ({ track }) => this.tracks.push(track)
  }

  /** Carries the candidates of Chrome, as they come. */
  async carry(): Promise<void> {
    while (this.running) {
      for (const event of await chrome<ChromeEvent[]>('take')) {
        this.events.push(event)
        if (event[0] !== 'candidate') continue
        const words = event[1].candidate?.split(' ') ?? []
        if (this.hideNames) words[4] = '5b0b1f5e-6f8e-4a42-9d6d-0d4b0c1d2e3f.local'
        const candidate = { ...event[1], candidate: words.join(' ') }
        const batched = this.batch ? await chrome<GodotRTCIceCandidateInit | null>('through', candidate, this.batch) : candidate
        if (batched) this.waiting.push(batched)
      }
      // A candidate can be faster than its description here, as they take different ways.
      while (!this.exchanging && this.waiting.length > 0) {
        await this.pc.addIceCandidate(this.waiting.shift())
      }
      await delay(10)
    }
  }

  listen(channel: GodotRTCDataChannel): GodotRTCDataChannel {
    channel.onmessage = ({ data }) => this.messages.push(data)
    return channel
  }

  /** Chrome offers. `change` is for its text. */
  async accept(options = {}, change = (sdp: string) => sdp): Promise<void> {
    this.exchanging = true
    const { type, sdp = '' } = await chrome<GodotRTCSessionDescriptionInit>('offer', options)
    await this.pc.setRemoteDescription({ type, sdp: change(sdp) })
    this.exchanging = false
    await this.pc.setLocalDescription()
    await chrome('accept', this.pc.localDescription)
  }

  /** This side offers. `change` is for the text of the answer. */
  async offer(kinds: Kind[] = [], change = (sdp: string) => sdp): Promise<void> {
    this.exchanging = true
    await this.pc.setLocalDescription()
    const { type, sdp = '' } = await chrome<GodotRTCSessionDescriptionInit>('answer', this.pc.localDescription, kinds)
    await this.pc.setRemoteDescription({ type, sdp: change(sdp) })
    this.exchanging = false
  }

  /**
   * Opens channels, and Chrome sends two messages as soon as it has each of them. The one with the name `known` is
   * negotiated and has the number 0, which must not go to a channel before it. The first call makes the connection.
   */
  async greeted(labels: string[]): Promise<void> {
    const order: string[] = []
    if (!this.pc.localDescription) await chrome('greet', ['one', 'two'])
    for (const label of labels) {
      const options = label === 'known' ? { negotiated: true, id: 0 } : {}
      const channel = this.pc.createDataChannel(label, options)
      channel.onopen = () => order.push(`${label} opens`)
      channel.onmessage = ({ data }) => order.push(`${label} ${String(data)}`)
      if (options.negotiated) await chrome('openChannel', label, options)
    }
    if (!this.pc.localDescription) {
      await this.offer()
      await this.connected()
    }
    await until('the first messages', () => order.length === 3 * labels.length, 5000).catch((error: Error) => {
      throw new Error(`${error.message}: ${JSON.stringify(order)}`)
    })
    for (const label of labels) {
      equal(order.filter((line) => line.startsWith(`${label} `)), [`${label} opens`, `${label} one`, `${label} two`])
    }
  }

  connected(): Promise<number> {
    return until('the connection', () => this.pc.connectionState === 'connected')
  }

  /** The bytes of a medium that arrive in half a second. */
  async flow(kind: Kind): Promise<number> {
    const read = async () => {
      const all = [...(await this.pc.getStats()).values()]
      return Number(all.find((one) => one.type === 'inbound-rtp' && one.kind === kind)?.bytesReceived ?? 0)
    }
    await until('the first packets', read)
    const before = await read()
    await delay(500)
    return (await read()) - before
  }

  async path(): Promise<string> {
    const report = await this.pc.getStats()
    const pair = [...report.values()].find(({ type }) => type === 'candidate-pair')
    if (!pair) throw new Error('no candidate-pair in the report')
    const side = (id: unknown) => report.get(String(id))
    const local = side(pair.localCandidateId)
    const remote = side(pair.remoteCandidateId)
    const protocol = local?.relayProtocol ? `/${String(local.relayProtocol)}` : ''
    return `${String(local?.candidateType)}${protocol} -> ${String(remote?.candidateType)}`
  }

  end(): void {
    this.running = false
    this.pc.close()
  }
}

function withChrome(
  run: (session: Session) => Promise<unknown>,
  configuration?: GodotRTCConfiguration,
  hideNames?: boolean,
  batch?: number,
): () => Promise<unknown> {
  return async () => {
    await chrome('open')
    const session = new Session(configuration, hideNames, batch)
    const carrying = session.carry()
    try {
      // An error on the way of the candidates ends the test too.
      return await Promise.race([run(session), carrying.then(() => new Promise(() => undefined))])
    } finally {
      session.end()
    }
  }
}

const turn = (transport: 'udp' | 'tcp' | 'tls', credential = TURN.credential) => ({
  iceTransportPolicy: 'relay' as const,
  iceServers: [
    {
      urls:
        transport === 'tls'
          ? `turns:localhost:${TURN.tls}?transport=tcp`
          : `turn:127.0.0.1:${TURN[transport]}?transport=${transport}`,
      username: TURN.username,
      credential,
    },
  ],
})

const relayed = (transport: 'udp' | 'tcp' | 'tls'): [string, () => Promise<unknown>] => [
  `through a TURN server over ${transport}`,
  withChrome(async (session) => {
    session.pc.ondatachannel = ({ channel }) => session.listen(channel)
    await chrome('sendMedia', ['video'])
    await chrome('openChannel', 'relayed')
    await session.accept()
    const ms = await session.connected()
    const path = await session.path()
    check(path.startsWith(`relay/${transport}`), path)
    await until('the channel', () => session.events.some(([name]) => name === 'open'))
    await chrome('sendBytes', 200_000)
    await until('the message', () => session.messages.length > 0)
    equal((session.messages[0] as ArrayBuffer).byteLength, 200_000)
    check((await session.flow('video')) > 1000, 'the picture flows')
    return `connected in ${ms} ms, ${path}`
  }, turn(transport)),
]

/** The line for channels gets port 0 and leaves the group. */
function refuseChannels(sdp: string): string {
  const mid = /m=application[^]*?a=mid:(\S+)/.exec(sdp)?.[1]
  return sdp
    .replace('m=application 9 ', 'm=application 0 ')
    .replace(/a=group:BUNDLE.*/, (group) => group.split(' ').filter((one) => one.trim() !== mid).join(' '))
}

/** The answer to a new channel and the first message come in one batch. Every connection counts. */
const greetedInBatches = (milliseconds: number): [string, () => Promise<unknown>] => [
  `the same in batches of ${milliseconds} ms, with 25 connections`,
  async () => {
    const connect = withChrome(async (session) => {
      await session.greeted(['chat', 'known'])
      await session.greeted(['later'])
      return session.path()
    }, undefined, false, milliseconds)
    const failed: string[] = []
    let path: unknown
    for (let count = 1; count <= 25; count++) {
      await connect().then((value) => (path = value), (error: Error) => failed.push(`${count}: ${error.message}`))
    }
    check(failed.length === 0, `${failed.length} of 25 failed, ${failed[0]}`)
    return path
  },
]

export default createSuite(() => [
  [
    'the classes are global',
    () => {
      equal(typeof RTCPeerConnection, 'function')
      equal(new RTCSessionDescription({ type: 'offer', sdp: 'x' }).sdp, 'x')
    },
  ],
  [
    'two connections in one app',
    withPair(async (a, b) => {
      const main = a.createDataChannel('main')
      const options = { negotiated: true, id: 9, ordered: false, maxRetransmits: 0 }
      const [left, right] = [a.createDataChannel('n', options), b.createDataChannel('n', options)]
      let other: GodotRTCDataChannel | undefined
      b.ondatachannel = ({ channel }) => (other = channel)
      const start = performance.now()
      await negotiate(a, b)
      await until('the channels', () => [main, left, right, other].every((one) => one?.readyState === 'open'))
      const opened = Math.round(performance.now() - start)

      // 16 MB with a window, as an app sends a file.
      const piece = new Uint8Array(64 * 1024).map((_, at) => at & 255)
      let received = 0
      let wrong = 0
      other!.onmessage = ({ data }) => {
        const bytes = new Uint8Array(data as ArrayBuffer)
        received += bytes.length
        if (bytes[777] !== (777 & 255)) wrong++
      }
      const begin = performance.now()
      main.bufferedAmountLowThreshold = 512 * 1024
      for (let count = 0; count < 256; count++) {
        if (main.bufferedAmount > 1024 * 1024) {
          await new Promise((resolve) => main.addEventListener('bufferedamountlow', resolve, { once: true }))
        }
        main.send(piece)
      }
      await until('the file', () => received === 256 * piece.length)
      const seconds = (performance.now() - begin) / 1000
      equal(wrong, 0)
      await until('the end of the buffer', () => main.bufferedAmount === 0)

      const texts: unknown[] = []
      right.onmessage = ({ data }) => texts.push(data)
      left.send('grüße 👋')
      await until('the text', () => texts.length > 0)
      equal(texts, ['grüße 👋'])
      main.close()
      await until('the end of the channel', () => other?.readyState === 'closed')
      a.close()
      await until('the end', () => right.readyState === 'closed')
      return `open after ${opened} ms, ${(16 / seconds).toFixed(0)} MB/s`
    }),
  ],
  [
    'code that waits for one event at a time',
    withPair(async (a, b) => {
      const main = a.createDataChannel('main')
      const texts = ['a\0b', '\0', '\ufeffthree', 'x'.repeat(100_000)]
      main.onopen = () => {
        for (const text of texts) main.send(text)
        main.send(new Uint8Array([0, 1, 0]))
      }
      const incoming = new Promise<GodotRTCDataChannel>((resolve) => {
        b.ondatachannel = ({ channel }) => resolve(channel)
      })
      await negotiate(a, b)
      const other = await incoming
      equal(other.readyState, 'open')
      for (const text of texts) check((await nextMessage(other)) === text, JSON.stringify(text.slice(0, 9)))
      equal([...new Uint8Array((await nextMessage(other)) as ArrayBuffer)], [0, 1, 0])

      // Small ones are where a task for each event costs the most.
      const count = 20_000
      let received = 0
      let busy = 0
      let last = performance.now()
      other.onmessage = () => {
        const now = performance.now()
        if (now - last < 1) busy += now - last
        last = now
        received++
      }
      const start = performance.now()
      for (let n = 0; n < count; n++) main.send('small message')
      await until('all messages', () => received === count, 60_000)
      const ms = performance.now() - start
      return `${count} small messages in ${ms.toFixed(0)} ms, ${((busy * 1000) / count).toFixed(1)} µs between two of one frame`
    }),
  ],
  [
    'an app that takes no events for a while',
    withPair(async (a, b) => {
      const main = a.createDataChannel('main')
      let received = 0
      b.ondatachannel = ({ channel }) => {
        channel.onmessage = ({ data }) => (received += (data as ArrayBuffer).byteLength)
      }
      await negotiate(a, b)
      await until('the channel', () => main.readyState === 'open')
      const piece = new Uint8Array(200_000)
      for (let count = 0; count < 200; count++) main.send(piece)
      // Nothing runs in this app, but the threads of both connections go on.
      const end = performance.now() + 3000
      while (performance.now() < end);
      const start = performance.now()
      await until('everything', () => received === 200 * piece.length, 30_000)
      return `40 MB ${Math.round(performance.now() - start)} ms after the pause`
    }),
  ],
  [
    'Chrome offers picture, sound and a channel',
    withChrome(async (session) => {
      const { pc } = session
      const channels: GodotRTCDataChannel[] = []
      pc.ondatachannel = ({ channel }) => channels.push(session.listen(channel))
      const stream = await chrome<string>('sendMedia', ['video', 'audio'])
      await chrome('openChannel', 'commands', { protocol: 'json' })
      let streams: string[] = []
      pc.addEventListener('track', (event) => (streams = event.streams.map(({ id }) => id)))
      await session.accept()
      const ms = await session.connected()
      equal(session.tracks.map(({ kind }) => kind), ['video', 'audio'])
      equal(streams, [stream])
      const [picture, sound] = await Promise.all(
        session.tracks.map((track) => until(`the ${track.kind}`, () => !track.muted)),
      )
      await until('the channel', () => channels[0]?.readyState === 'open')
      equal([channels[0].label, channels[0].protocol], ['commands', 'json'])
      channels[0].send('hello 👋')
      channels[0].send(new Uint8Array(200_000).fill(2))
      await until('the answers', () => session.messages.length === 2)
      equal(session.messages, ['echo hello 👋', '[200000,400000]'])
      const [video, audio] = [await session.flow('video'), await session.flow('audio')]
      check(video > 1000 && audio > 100, `${video} ${audio}`)
      const sent = await chrome<Record<Kind, { codec: string; plis: number }>>('sent')
      equal([sent.video.codec, sent.audio.codec], ['video/H264', 'audio/opus'])
      return `connected in ${ms} ms, picture ${picture} ms and sound ${sound} ms later, ${await session.path()}`
    }),
  ],
  [
    'this app offers, and Chrome hides its addresses',
    withChrome(
      async (session) => {
        const { pc } = session
        pc.addTransceiver('video', { direction: 'recvonly' })
        pc.addTransceiver('audio', { direction: 'recvonly' })
        const channel = session.listen(pc.createDataChannel('mine', { ordered: false }))
        await session.offer(['video', 'audio'])
        const ms = await session.connected()
        equal(session.tracks.map(({ kind }) => kind), ['video', 'audio'])
        await until('the channel', () => channel.readyState === 'open')
        channel.send('x')
        await until('the answer', () => session.messages[0] === 'echo x')
        check((await session.flow('video')) > 1000)
        const types = [...(await pc.getStats()).values()].filter(({ type }) => type === 'local-candidate')
        return `connected in ${ms} ms, ${await session.path()}, ${types.length} candidates`
      },
      { iceServers: [{ urls: `stun:127.0.0.1:${TURN.udp}` }] },
      true,
    ),
  ],
  [
    'Chrome sends at once on each new channel',
    withChrome(async (session) => {
      await session.greeted(['chat', 'known'])
      for (let count = 0; count < 20; count++) await session.greeted([`new ${count}`])
    }),
  ],
  greetedInBatches(5),
  greetedInBatches(20),
  [
    'empty messages',
    withChrome(async (session) => {
      const { pc } = session
      const channel = session.listen(pc.createDataChannel('empty'))
      await chrome('greet', ['', 'after it'])
      await session.offer()
      await session.connected()
      await until('the first messages', () => session.messages.length === 2)
      channel.send('')
      channel.send(new Uint8Array(0))
      channel.send('end')
      await until('the answers', () => session.messages.length === 5)
      equal(session.messages, ['', 'after it', 'echo ', '[0,0]', 'echo end'])
      await chrome('sendBytes', 0)
      await until('no bytes', () => session.messages.length === 6)
      equal((session.messages[5] as ArrayBuffer).byteLength, 0)
      await until('an empty buffer', () => channel.bufferedAmount === 0)
      channel.send('')
      channel.close()
      await until('the end of the channel', () => channel.readyState === 'closed')
      await until('the last answer', () => session.events.some(([name, label]) => name === 'close' && label === 'empty'))
    }),
  ],
  [
    'an ordinary channel has its number at once',
    async () => {
      for (const isOffering of [true, false]) {
        await withChrome(async (session) => {
          const { pc } = session
          const listed: GodotRTCDataChannel[] = []
          if (isOffering) listed.push(pc.createDataChannel('first'))
          else await chrome('openChannel', 'first')
          await (isOffering ? session.offer() : session.accept())
          await session.connected()
          await until('the first channel', () => session.events.some(([name]) => name === 'open'))
          for (let id = isOffering ? 3 : 1; id < 80; id += 4) {
            const chat = pc.createDataChannel('chat')
            let error = ''
            try {
              pc.createDataChannel('taken', { negotiated: true, id })
            } catch (thrown) {
              error = (thrown as Error).name
            }
            equal(error, 'OperationError')
            const options = { negotiated: true, id: id + 2 }
            const known = pc.createDataChannel('known', options)
            await chrome('openChannel', 'known', options)
            await until('both channels', () => [chat, known].every(({ readyState }) => readyState === 'open'))
            equal([chat.id, known.id], [id, id + 2])
            listed.push(chat, known)
          }
          check(listed.every(({ readyState }) => readyState === 'open'), 'all stay open')
        })()
      }
    },
  ],
  [
    'Chrome refuses the line for channels at first',
    withChrome(async (session) => {
      const { pc } = session
      let needed = 0
      let isRefusing = true
      // As many pages do it: each event makes an offer.
      pc.onnegotiationneeded = () => {
        needed++
        void session.offer(['audio'], isRefusing ? refuseChannels : undefined)
      }
      pc.addTransceiver('audio', { direction: 'recvonly' })
      const refused = [pc.createDataChannel('chat'), pc.createDataChannel('known', { negotiated: true, id: 7 })]
      await until('the end of the channels', () => refused.every(({ readyState }) => readyState === 'closed'))
      await delay(500)
      equal(needed, 1)
      isRefusing = false
      const channel = session.listen(pc.createDataChannel('again'))
      await until('the channel', () => channel.readyState === 'open')
      await delay(500)
      equal(needed, 2)
    }),
  ],
  [
    'Chrome offers a line for channels without a port',
    withChrome(async (session) => {
      const { pc } = session
      await chrome('sendMedia', ['audio'])
      await chrome('openChannel', 'theirs')
      await session.accept({}, refuseChannels)
      const answer = pc.localDescription?.sdp ?? ''
      check(answer.includes('m=application 0 ') && refuseChannels(answer) === answer, 'the answer has no port either')
      await session.connected()
      const needed = new Promise((resolve) => pc.addEventListener('negotiationneeded', resolve, { once: true }))
      const channel = session.listen(pc.createDataChannel('ours'))
      await needed
      await session.offer(['audio'])
      await until('the channel', () => channel.readyState === 'open')
    }),
  ],
  relayed('udp'),
  relayed('tcp'),
  relayed('tls'),
  [
    'a wrong password is an error at once',
    withChrome(async (session) => {
      let code = 0
      session.pc.onicecandidateerror = ({ errorCode }) => (code = errorCode)
      session.pc.createDataChannel('x')
      await session.pc.setLocalDescription()
      const ms = await until('the error', () => code !== 0, 5000)
      equal(code, 401)
      return `${ms} ms`
    }, turn('udp', 'wrong')),
  ],
  [
    'more media, and a new way, while connected',
    withChrome(async (session) => {
      const { pc } = session
      await chrome('sendMedia', ['video'])
      await session.accept()
      await session.connected()
      await chrome('sendMedia', ['audio'])
      await session.accept()
      equal(session.tracks.map(({ kind }) => kind), ['video', 'audio'])
      await until('the sound', () => !session.tracks[1].muted)

      const fragment = () => /a=ice-ufrag:(\S+)/.exec(pc.localDescription?.sdp ?? '')?.[1]
      const before = fragment()
      await session.accept({ iceRestart: true })
      check(fragment() !== before, 'Chrome started again')
      await delay(300)
      await until('the connection', () => ['connected', 'completed'].includes(pc.iceConnectionState))
      check((await session.flow('video')) > 1000, 'after the restart of Chrome')

      let needed = 0
      pc.onnegotiationneeded = () => needed++
      pc.restartIce()
      await until('negotiationneeded', () => needed === 1)
      await session.offer()
      await delay(300)
      await until('the connection', () => ['connected', 'completed'].includes(pc.iceConnectionState))
      check((await session.flow('video')) > 1000, 'after our own restart')
    }),
  ],
  [
    'both sides offer at once, with a channel that both open',
    withChrome(async (session) => {
      const { pc } = session
      const options = { negotiated: true, id: 0 }
      const channel = session.listen(pc.createDataChannel('both', options))
      await chrome('openChannel', 'both', options)
      pc.addTransceiver('video', { direction: 'recvonly' })
      session.ignored = true
      await pc.setLocalDescription()
      await until('the candidates', () => pc.iceGatheringState === 'complete')
      session.ignored = false
      // This side is the polite one: it takes its own offer back.
      await session.accept()
      await session.connected()
      check(pc.localDescription?.sdp.includes('a=candidate:'), 'the candidates are in the answer too')
      await until('the channel', () => channel.readyState === 'open')
      channel.send('x')
      await until('the answer', () => session.messages[0] === 'echo x')
      // Now its own offer, twice before the answer comes.
      await pc.setLocalDescription()
      const first = pc.localDescription
      pc.addTransceiver('audio', { direction: 'recvonly' })
      await pc.createOffer()
      await pc.setRemoteDescription(await chrome<GodotRTCSessionDescriptionInit>('answer', first, ['video']))
      check((await session.flow('video')) > 1000, 'the picture flows')
      await until('the next negotiation', () => pc.signalingState === 'stable')
      await session.offer(['video', 'audio'])
      check((await session.flow('audio')) > 100, 'the sound flows')
      channel.send('y')
      await until('the answer', () => session.messages[1] === 'echo y')
    }),
  ],
  [
    'lines with names that the native part cannot use',
    withChrome(async (session) => {
      const { pc } = session
      await chrome('sendMedia', ['video', 'audio'])
      const offer = await chrome<GodotRTCSessionDescriptionInit>('offer')
      const names = ['video-0', 'a-name-with-more-than-16-letters']
      const rename = (sdp: string, from: string[], to: string[]) =>
        from.reduce((text, name, at) => text.replace(`a=mid:${name}\r`, `a=mid:${to[at]}\r`), sdp)
          .replace(`BUNDLE ${from.join(' ')}`, `BUNDLE ${to.join(' ')}`)
      await pc.setRemoteDescription({ type: 'offer', sdp: rename(offer.sdp ?? '', ['0', '1'], names) })
      await pc.setLocalDescription()
      const answer = pc.localDescription?.sdp ?? ''
      equal([...answer.matchAll(/a=mid:(\S+)/g)].map(([, name]) => name), names)
      await chrome('accept', { type: 'answer', sdp: rename(answer, names, ['0', '1']) })
      await session.connected()
      equal(pc.getTransceivers().map(({ mid }) => mid), names)
      const [video, audio] = [await session.flow('video'), await session.flow('audio')]
      check(video > 1000 && audio > 100, `${video} ${audio}`)
      check(session.tracks.every(({ muted }) => !muted), 'the tracks have data')
    }),
  ],
  [
    'the end of each side',
    withChrome(async (session) => {
      let channel: GodotRTCDataChannel | undefined
      session.pc.ondatachannel = (event) => (channel = event.channel)
      await chrome('openChannel', 'one')
      await session.accept()
      await until('the channel', () => channel?.readyState === 'open')
      await chrome('closeChannel')
      await until('the end of the channel', () => channel?.readyState === 'closed')
      await chrome('openChannel', 'two')
      await until('the next channel', () => channel?.label === 'two')
      await chrome('close')
      const ms = await until('the end', () => channel?.readyState === 'closed')
      return `Chrome closed: ${ms} ms, ${session.pc.connectionState}`
    }),
  ],
])
