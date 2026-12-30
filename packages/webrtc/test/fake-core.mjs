// Stands in for the native part: connections in the same process that find each other through the names in their
// descriptions. It speaks the protocol of native/core/src/protocol.rs, but there is no network and no encryption.
import { register } from 'node:module'

register(new URL('../../browser/test/godot-loader.mjs', import.meta.url).href)
const { setHost } = await import('../dist/native.js')

const REVERSE = { sendrecv: 'sendrecv', sendonly: 'recvonly', recvonly: 'sendonly', inactive: 'inactive' }
const cores = new Map()
/** The connections in the order in which the host opened them. */
export const opened = []
export const certificateReads = { count: 0, fail: false }
let names = 0
/** Goes up with each command and each event. */
let steps = 0

const read = (sdp) => sdp.split(/^(?=m=)/m).slice(1).map((part) => ({
  kind: /^m=(\w+)/.exec(part)[1],
  mid: /^a=mid:(\S+)/m.exec(part)[1],
  direction: /^a=(sendrecv|sendonly|recvonly|inactive)/m.exec(part)?.[1],
}))
const partner = (sdp) => cores.get(/^a=ice-ufrag:(\S+)/m.exec(sdp)?.[1])

class FakeCore {
  name = `core${++names}`
  commands = []
  events = []
  /** The connection has asked again after its last event, so nothing waits. */
  isDone = false
  channels = new Map()
  lines = []
  peer = null
  /** What it answers to `actpass`. The real one is `passive`, and browsers are `active`. */
  answer = 'passive'
  /** `active` or `passive`. The active side takes the even numbers for its channels. */
  role = null
  messageSize = 1000
  /** Not when the last answer refused the line for channels. */
  takesChannels = true
  /** The outputs of the lines, and the microphones that a line has asked for. */
  outputs = []
  microphones = []
  constructor() {
    cores.set(this.name, this)
    opened.push(this)
  }

  say(type, values = {}) {
    this.events.push({ type, ...values })
  }

  take() {
    this.isDone = this.events.length === 0
    if (!this.isDone) {
      steps++
      this.last = this.events.at(-1).type ?? 'message'
    }
    return this.events.splice(0)
  }

  write(lines, setup = 'actpass') {
    const parts = lines.map((line) => line.kind === 'application'
      ? `m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=mid:${line.mid}\r\na=ice-ufrag:${this.name}\r\na=max-message-size:${this.messageSize}\r\n`
      : `m=${line.kind} 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:${line.mid}\r\na=ice-ufrag:${this.name}\r\n${line.stream || line.track ? `a=msid:${line.stream ?? '-'} ${line.track}\r\n` : ''}a=${line.direction}\r\n`)
    return `v=0\r\no=- ${++names} 2 IN IP4 0.0.0.0\r\ns=-\r\nt=0 0\r\na=setup:${setup}\r\n${parts.join('')}`
  }

  command(command) {
    // The real core reads JSON.
    const { op, ...values } = JSON.parse(JSON.stringify(command))
    this.commands.push({ op, ...values })
    steps++
    this[op](values)
  }

  reply(id, value = null) {
    this.say('reply', { id, value })
  }

  configure() {}
  rollback() {}
  useOffer() {}

  createOffer({ id, media }) {
    const known = this.lines.map((line) => {
      const wanted = media.find(({ mid }) => mid === line.mid)
      return wanted ? { ...line, ...wanted } : line
    })
    let next = known.length
    const added = media.filter(({ mid }) => mid === null).map((line) => ({ ...line, mid: `m${next++}` }))
    const fresh = [...added]
    const mids = media.map(({ mid }) => mid ?? fresh.shift().mid)
    const lines = [...known, ...added]
    if (this.channels.size > 0 && !lines.some(({ kind }) => kind === 'application')) lines.push({ kind: 'application', mid: `m${next}` })
    this.reply(id, { sdp: this.write(lines), mids })
  }

  checkOffer({ id, sdp }) {
    if (sdp.startsWith('v=0')) this.reply(id)
    else this.say('reply', { id, error: { name: 'InvalidAccessError', message: 'not SDP' } })
  }

  acceptOffer({ id, sdp }) {
    this.lines = read(sdp).map((line) => ({ ...line, direction: REVERSE[line.direction] }))
    this.peer = partner(sdp)
    this.role ??= this.answer
    this.reply(id, { sdp: this.write(this.lines, this.role) })
  }

  acceptAnswer({ id, sdp }) {
    this.role ??= /^a=setup:active/m.test(sdp) ? 'passive' : 'active'
    this.lines = read(sdp).map((line) => ({ ...line, direction: REVERSE[line.direction] }))
    this.peer = partner(sdp)
    this.takesChannels = !/^m=application 0 /m.test(sdp)
    if (!this.takesChannels) {
      for (const key of this.channels.keys()) this.say('channelClosed', { key })
      this.channels.clear()
    }
    this.reply(id)
    if (this.connected) return this.openAll()
    this.connected = this.peer.connected = true
    for (const core of [this, this.peer]) {
      core.say('ice', { state: 'checking' })
      core.say('ice', { state: 'connected' })
      core.say('secure')
    }
    this.openAll()
    this.peer.openAll()
  }

  openAll() {
    const waiting = [...this.channels.values()].filter((channel) => channel.key % 2 === 0 && !channel.open)
    // The ones with a number of the app come first.
    const isOrdinary = ({ negotiated }) => negotiated === undefined
    for (const channel of [...waiting.filter((one) => !isOrdinary(one)), ...waiting.filter(isOrdinary)]) this.connect(channel)
  }

  connect(channel) {
    channel.open = true
    const { key, label, protocol, ordered, maxRetransmits = null, maxPacketLifeTime = null, negotiated } = channel
    const taken = [...this.channels.values()].map((one) => one.stream)
    let stream = negotiated ?? (this.role === 'active' ? 0 : 1)
    while (negotiated === undefined && taken.includes(stream)) stream += 2
    channel.stream = stream
    this.say('channelOpen', { key, stream })
    if (negotiated !== undefined) {
      channel.other = [...this.peer.channels.values()].find((other) => other.negotiated === negotiated)?.key
      return
    }
    channel.other = this.peer.channels.size * 2 + 1
    this.peer.channels.set(channel.other, { key: channel.other, open: true, other: key, stream })
    this.peer.say('channel', { key: channel.other, stream, label, protocol, ordered, maxRetransmits, maxPacketLifeTime })
  }

  gather() {
    if (this.gathered) return
    this.gathered = true
    this.say('gathering', { state: 'gathering' })
    this.say('candidate', { candidate: 'candidate:1 1 udp 2113937151 192.0.2.7 5000 typ host', ufrag: this.name, url: null, relayProtocol: null })
    this.say('candidate', { candidate: 'candidate:2 1 udp 1677729535 198.51.100.7 6000 typ relay raddr 203.0.113.7 rport 7000', ufrag: this.name, url: 'turn:turn.test', relayProtocol: 'tcp' })
    this.say('gathering', { state: 'complete' })
  }

  addCandidate({ id }) {
    this.reply(id)
  }

  openChannel(channel) {
    this.channels.set(channel.key, channel)
    if (this.connected && this.takesChannels && this.lines.some(({ kind }) => kind === 'application')) this.connect(channel)
  }

  closeChannel({ key }) {
    const channel = this.channels.get(key)
    this.channels.delete(key)
    this.say('channelClosed', { key })
    if (channel.open) {
      this.peer.channels.delete(channel.other)
      this.peer.say('channelClosed', { key: channel.other })
    }
  }

  send(key, binary, data) {
    this.peer.events.push({ key: this.channels.get(key).other, data: binary ? new Uint8Array(data) : new TextDecoder().decode(data) })
    this.say('channelSent', { key, bytes: data.length })
  }

  stats({ id }) {
    if (this.numbers !== 'later') this.reply(id, this.numbers)
  }

  show(mid, output) {
    this.outputs.push([mid, output])
  }

  play(mid, output) {
    this.outputs.push([mid, output])
  }

  speak(mid) {
    const target = { mid }
    this.microphones.push(target)
    return target
  }

  close() {
    this.closed = true
    if (this.peer && !this.peer.closed) {
      this.peer.say('closed')
      for (const key of this.peer.channels.keys()) this.peer.say('channelClosed', { key })
      this.peer.say('ice', { state: 'disconnected' })
    }
  }
}

/** A texture or an AudioStream of the add-on. */
const output = (values) => ({
  delays: [],
  closed: 0,
  setDelay(delay) {
    this.delays.push(delay)
  },
  close() {
    this.closed++
  },
  ...values,
})

const frames = new Set()
setHost({
  open: () => new FakeCore(),
  openScreen: () => output({ texture: {}, width: 0, height: 0, update: () => false, follow() {} }),
  openSpeaker: () => output({ stream: {} }),
  everyFrame(callback) {
    frames.add(callback)
    return { again: () => setImmediate(callback), stop: () => frames.delete(callback) }
  },
  certificates() {
    certificateReads.count++
    if (certificateReads.fail) throw new Error('no certificates')
    return 'PEM'
  },
})
setInterval(() => { for (const frame of [...frames]) frame() }, 1).unref()

/**
 * Waits until every connection has handled all of its events, and the timers after them have run. A fixed time is too short
 * when the computer is busy.
 */
export async function quiet(limit = 5000) {
  const end = performance.now() + limit
  let last
  // The second round is for what the last event has started.
  for (let rounds = 0; rounds < 2; rounds = steps === last ? rounds + 1 : 0) {
    last = steps
    const open = opened.filter(({ closed }) => !closed)
    for (const core of open) core.isDone = false
    do {
      if (performance.now() > end) {
        const busy = open.filter(({ isDone }) => !isDone).map(({ name, last }) => `${name} with "${last}"`)
        throw new Error(`The connections do not come to an end: ${busy.join(', ') || 'they always start again'}.`)
      }
      await new Promise((resolve) => setTimeout(resolve))
    } while (open.some(({ closed, isDone }) => !closed && !isDone))
  }
}

/** How many connections still ask for the frames. */
export const running = () => frames.size
