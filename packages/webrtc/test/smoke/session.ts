/** What the suites need to talk with Chrome. */
import { equal } from '../../../browser/test/runtime/shared-cases.mjs'
import { createSuite, type RuntimeCase } from '../../../browser/test/runtime/suite-runner'
import '@vue-godot/browser/register'
import '@vue-godot/webrtc/register'
import * as browser from '@vue-godot/browser'
import type { GodotMediaStream, GodotMediaStreamTrack } from '@vue-godot/browser'
import { GodotRTCPeerConnection } from '@vue-godot/webrtc'
import type {
  GodotRTCConfiguration,
  GodotRTCDataChannel,
  GodotRTCIceCandidateInit,
  GodotRTCSessionDescriptionInit,
} from '@vue-godot/webrtc'
import { OS } from 'godot'

export type Kind = 'audio' | 'video'

/** The browser has the connections, and not the core of the add-on. */
export const isWeb = OS.get_name() === 'Web'

/** The suite of the cases that `VG_CASES` chooses, a regular expression for their names. */
export function createChosenSuite(cases: readonly RuntimeCase[]) {
  const wanted = new RegExp(OS.get_environment('VG_CASES'))
  return createSuite(() => cases.filter(([name]) => wanted.test(name)))
}
type ChromeEvent =
  | ['candidate', GodotRTCIceCandidateInit]
  | ['state' | 'open' | 'close' | 'track', string]

export const { performance } = browser
const URL = OS.get_environment('VG_CHROME')
export const TURN = JSON.parse(OS.get_environment('VG_TURN')) as {
  host: string
  udp: number
  tcp: number
  tls: number
  /** As `udp`, but it loses packets. */
  lossy: number
  username: string
  credential: string
}

export const delay = (ms: number) =>
  new Promise<void>((resolve) => browser.setTimeout(resolve, ms))

/** Calls a function of chrome.html. */
export async function chrome<T = null>(name: string, ...values: unknown[]): Promise<T> {
  const response = await browser.fetch(URL, {
    method: 'POST',
    body: JSON.stringify([name, ...values]),
  })
  const { value, error } = (await response.json()) as { value: T; error?: string }
  if (error) throw new Error(`Chrome: ${error}`)
  return value
}

export async function until(what: string, done: () => unknown, ms = 15_000): Promise<number> {
  const start = performance.now()
  while (!(await done())) {
    if (performance.now() - start > ms) throw new Error(`waited too long for ${what}`)
    await delay(10)
  }
  return Math.round(performance.now() - start)
}

/** A connection here with one in Chrome, and the candidates of both. */
export class Session {
  readonly pc: GodotRTCPeerConnection
  readonly events: ChromeEvent[] = []
  readonly tracks: GodotMediaStreamTrack[] = []
  stream: GodotMediaStream | null = null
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
    this.pc.ontrack = ({ track, streams }) => {
      this.tracks.push(track)
      this.stream ??= streams[0] ?? null
    }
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
    await until('the first messages', () => order.length === 3 * labels.length, 5000).catch(async (error: Error) => {
      const own = [...(await this.pc.getStats()).values()].filter(({ type }) => type === 'data-channel')
      // Which side lost it.
      throw new Error(`${error.message}: ${JSON.stringify({ order, own, chrome: await chrome('channels') })}`)
    })
    for (const label of labels) {
      equal(order.filter((line) => line.startsWith(`${label} `)), [`${label} opens`, `${label} one`, `${label} two`])
    }
  }

  connected(): Promise<number> {
    return until('the connection', () => this.pc.connectionState === 'connected')
  }

  /** The numbers of a medium that comes in. They can be 250 ms old. */
  async line(kind: Kind) {
    return [...(await this.pc.getStats()).values()].find((one) => one.type === 'inbound-rtp' && one.kind === kind)
  }

  /** The bytes of a medium that arrive in half a second. */
  async flow(kind: Kind): Promise<number> {
    const read = async () => Number((await this.line(kind))?.bytesReceived ?? 0)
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

/** A fault of Chrome, see `stuck` in chrome.html. The connection counts for nothing then. */
class ChromeIsStuck extends Error {}

export function withChrome(
  run: (session: Session) => Promise<unknown>,
  configuration?: GodotRTCConfiguration,
  hideNames?: boolean,
  batch?: number,
): () => Promise<unknown> {
  const once = async () => {
    await chrome('open')
    const session = new Session(configuration, hideNames, batch)
    const carrying = session.carry()
    try {
      // An error on the way of the candidates ends the test too.
      return await Promise.race([run(session), carrying.then(() => new Promise(() => undefined))])
    } catch (error) {
      const stuck = await chrome<string[]>('stuck').catch(() => [])
      if (stuck.length > 0) throw new ChromeIsStuck(`${(error as Error).message}, and Chrome cannot send on ${stuck.join()}`)
      throw error
    } finally {
      session.end()
    }
  }
  return async () => {
    for (let again = 2; ; again--) {
      try {
        return await once()
      } catch (error) {
        if (!(error instanceof ChromeIsStuck) || again === 0) throw error
        console.log(`[runtime-suite] once more: ${error.message}`)
      }
    }
  }
}

export type Transport = 'udp' | 'tcp' | 'tls' | 'lossy'

export const turn = (transport: Transport, credential = TURN.credential) => ({
  iceTransportPolicy: 'relay' as const,
  iceServers: [
    {
      urls:
        transport === 'tls'
          ? `turns:localhost:${TURN.tls}?transport=tcp`
          : `turn:${TURN.host}:${TURN[transport]}?transport=${transport === 'tcp' ? 'tcp' : 'udp'}`,
      username: TURN.username,
      credential,
    },
  ],
})
