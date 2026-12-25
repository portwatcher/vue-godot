import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { certificateReads, opened, running } from './fake-core.mjs'

const { GodotRTCPeerConnection: RTCPeerConnection } = await import('../dist/peer-connection.js')
const { GodotMediaStream, GodotMediaStreamTrack } = await import('../../browser/dist/index.js')

const wait = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms))
const once = (target, type) => new Promise((resolve) => target.addEventListener(type, resolve, { once: true }))
const error = (name) => (thrown) => thrown.name === name || assert.fail(`${thrown.name}: ${thrown.message}`)
const track = (kind) => new GodotMediaStreamTrack({ id: randomUUID(), kind, label: kind, stop() {} })
const isOpen = (channel) => channel.readyState === 'open' || once(channel, 'open')

/** Offers from `a` to `b`, with a copy of each description as an app sends it. */
async function negotiate(a, b) {
  await a.setLocalDescription()
  await b.setRemoteDescription(JSON.parse(JSON.stringify(a.localDescription)))
  await b.setLocalDescription()
  await a.setRemoteDescription(JSON.parse(JSON.stringify(b.localDescription)))
}

function pair(t) {
  const connections = [new RTCPeerConnection(), new RTCPeerConnection()]
  t.after(() => connections.forEach((one) => one.close()))
  return connections
}

function record(target, ...types) {
  const seen = []
  for (const type of types) target.addEventListener(type, () => seen.push(type))
  return seen
}

test('an unused connection starts nothing', () => {
  const before = opened.length
  const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.test' }] })
  assert.equal(opened.length, before)
  assert.deepEqual([pc.signalingState, pc.iceConnectionState, pc.iceGatheringState, pc.connectionState], ['stable', 'new', 'new', 'new'])
  assert.equal(pc.localDescription, null)
  assert.equal(String(pc), '[object RTCPeerConnection]')
  pc.close()
})

test('connects, and carries messages in both directions', async (t) => {
  const [a, b] = pair(t)
  const states = []
  a.onconnectionstatechange = () => states.push(a.connectionState)
  a.addEventListener('signalingstatechange', () => states.push(a.signalingState))
  const channel = a.createDataChannel('chat', { ordered: false, maxRetransmits: 2, protocol: 'text' })
  assert.deepEqual([channel.readyState, channel.id, channel.binaryType], ['connecting', null, 'arraybuffer'])
  assert.throws(() => channel.send('early'), error('InvalidStateError'))
  const incoming = once(b, 'datachannel')
  const opening = once(channel, 'open')
  await negotiate(a, b)
  const { channel: other } = await incoming
  await opening
  assert.deepEqual(states, ['have-local-offer', 'stable', 'connecting', 'connected'])
  assert.deepEqual([other.label, other.ordered, other.maxRetransmits, other.maxPacketLifeTime, other.protocol, other.negotiated, other.id], ['chat', false, 2, null, 'text', false, 0])

  const messages = []
  other.onmessage = ({ data }) => messages.push(data)
  channel.send('grüße 👋')
  assert.equal(channel.bufferedAmount, 12, 'in bytes of UTF-8')
  channel.send(new Uint8Array([9, 1, 2, 9]).subarray(1, 3))
  const low = once(channel, 'bufferedamountlow')
  await low
  await wait()
  assert.equal(channel.bufferedAmount, 0)
  assert.equal(messages[0], 'grüße 👋')
  assert.ok(messages[1] instanceof ArrayBuffer)
  assert.deepEqual([...new Uint8Array(messages[1])], [1, 2])

  other.binaryType = 'nonsense'
  assert.equal(other.binaryType, 'arraybuffer')
  other.binaryType = 'blob'
  channel.send(new Uint8Array([7]).buffer)
  await wait()
  assert.deepEqual([...new Uint8Array(await messages[2].arrayBuffer())], [7])

  assert.throws(() => channel.send(new Uint8Array(1001)), TypeError, 'the limit in the description of the other side')
  assert.throws(() => channel.send({}), TypeError)
})

test('a channel that one side closes ends on both', async (t) => {
  const [a, b] = pair(t)
  const channel = a.createDataChannel('x')
  const incoming = once(b, 'datachannel')
  await negotiate(a, b)
  const { channel: other } = await incoming
  await isOpen(channel)
  const here = record(channel, 'closing', 'close')
  const there = record(other, 'closing', 'close')
  channel.close()
  assert.equal(channel.readyState, 'closing')
  await wait()
  assert.deepEqual([here, there], [['close'], ['closing', 'close']])
  assert.deepEqual([channel.readyState, other.readyState], ['closed', 'closed'])
  assert.throws(() => channel.send('late'), error('InvalidStateError'))
})

test('checks the options of a channel', (t) => {
  const [pc] = pair(t)
  assert.throws(() => pc.createDataChannel('x', { maxRetransmits: 1, maxPacketLifeTime: 1 }), TypeError)
  assert.throws(() => pc.createDataChannel('x', { negotiated: true }), TypeError)
  assert.throws(() => pc.createDataChannel('x', { negotiated: true, id: 65535 }), TypeError)
  assert.throws(() => pc.createDataChannel('ü'.repeat(40000)), TypeError, '80000 bytes')
  assert.equal(pc.createDataChannel('x', { id: 7 }).id, null, 'an id counts only for a negotiated channel')
  assert.equal(pc.createDataChannel('x', { negotiated: true, id: 7 }).id, 7)
})

test('negotiationneeded comes once for several changes, and only when it is needed', async (t) => {
  const [a, b] = pair(t)
  let count = 0
  a.onnegotiationneeded = () => count++
  a.createDataChannel('one')
  a.createDataChannel('two')
  const { receiver } = a.addTransceiver('video', { direction: 'recvonly' })
  assert.equal(count, 0, 'not at once')
  await wait()
  assert.equal(count, 1)
  await negotiate(a, b)
  await wait()
  a.createDataChannel('three')
  await wait()
  assert.equal(count, 1, 'a line for channels is there')
  a.getTransceivers()[0].direction = 'inactive'
  await wait()
  assert.equal(count, 1, 'the other side sends nothing, so that is how it is')
  a.getTransceivers()[0].direction = 'sendrecv'
  await wait()
  assert.equal(count, 2)
  a.getTransceivers()[0].direction = 'recvonly'
  assert.equal(receiver.track.kind, 'video')
  await negotiate(a, b)
  await wait()
  assert.equal(count, 2)
  a.restartIce()
  await wait()
  assert.equal(count, 3)
  await a.setLocalDescription()
  assert.equal(opened.at(-2).commands.findLast(({ op }) => op === 'createOffer').iceRestart, true)
})

test('a change during a negotiation asks for the next one', async (t) => {
  const [a, b] = pair(t)
  a.createDataChannel('x')
  await a.setLocalDescription()
  a.addTransceiver('audio')
  const again = once(a, 'negotiationneeded')
  await b.setRemoteDescription(a.localDescription)
  await b.setLocalDescription()
  await a.setRemoteDescription(b.localDescription)
  await again
})

test('media lines get a mid, a direction and a track on both sides', async (t) => {
  const [a, b] = pair(t)
  const microphone = track('audio')
  const stream = new GodotMediaStream([microphone])
  const sender = a.addTrack(microphone, stream)
  const video = a.addTransceiver('video', { direction: 'recvonly' })
  assert.deepEqual([video.mid, video.currentDirection], [null, null])
  await a.setLocalDescription()
  assert.deepEqual(a.getTransceivers().map(({ mid }) => mid), ['m0', 'm1'])

  const events = []
  b.ontrack = (event) => events.push(event)
  await b.setRemoteDescription(a.localDescription)
  assert.equal(events.length, 1, 'only the line that sends')
  const [event] = events
  assert.equal(event.track.id, microphone.id)
  assert.equal(event.track.muted, true, 'nothing came yet')
  assert.equal(event.streams[0].id, stream.id)
  assert.deepEqual(event.streams[0].getTracks(), [event.track])
  assert.equal(event.transceiver.receiver, event.receiver)

  // The app wants to receive the sound, and has nothing to send.
  assert.deepEqual(b.getTransceivers().map(({ direction }) => direction), ['recvonly', 'recvonly'])
  await b.setLocalDescription()
  await a.setRemoteDescription(b.localDescription)
  assert.deepEqual(b.getTransceivers().map(({ currentDirection }) => currentDirection), ['recvonly', 'inactive'])
  assert.deepEqual(a.getTransceivers().map(({ currentDirection }) => currentDirection), ['sendonly', 'inactive'])

  const unmute = once(event.track, 'unmute')
  opened.at(-1).say('media', { mid: 'm0' })
  await unmute
  assert.equal(event.track.muted, false)

  // The sound ends: the stream of the other side loses its track.
  const removed = once(event.streams[0], 'removetrack')
  const muted = once(event.track, 'mute')
  a.removeTrack(sender)
  assert.equal(a.getTransceivers()[0].direction, 'recvonly')
  await negotiate(a, b)
  assert.equal((await removed).track, event.track)
  await muted
  assert.deepEqual(event.streams[0].getTracks(), [])
})

test('an answer takes the transceiver of addTrack(), not the one of addTransceiver()', async (t) => {
  const [a, b] = pair(t)
  a.addTransceiver('audio')
  const own = b.addTransceiver('audio')
  const sender = b.addTrack(track('audio'))
  assert.equal(own.sender, sender, 'addTrack() fills a free transceiver')
  await b.setRemoteDescription(await a.createOffer().then(async (offer) => (await a.setLocalDescription(offer), offer)))
  assert.equal(own.mid, null)
  assert.equal(b.getTransceivers().length, 2)

  const [c, d] = pair(t)
  c.addTransceiver('audio')
  const second = d.addTrack(track('audio'))
  await negotiate(c, d)
  assert.equal(d.getTransceivers().length, 1)
  assert.equal(d.getTransceivers()[0].sender, second)
  assert.equal(d.getTransceivers()[0].currentDirection, 'sendrecv')
})

test('a received track opens textures and sounds, before and after the line is known', async (t) => {
  const [a] = pair(t)
  const [video, audio] = ['video', 'audio'].map((kind) => a.addTransceiver(kind, { direction: 'recvonly' }).receiver)
  assert.equal(video.track.openAudio(), null)
  assert.equal(audio.track.openVideo(), null)
  assert.equal(track('video').openVideo(), null, 'a track that is no remote one')
  const early = video.track.openVideo()
  await a.setLocalDescription()
  const { outputs } = opened.at(-1)
  assert.deepEqual(outputs, [['m0', early]])
  const [second, sound] = [video.track.openVideo(), audio.track.openAudio()]
  assert.deepEqual(outputs.slice(1), [['m0', second], ['m1', sound]], 'each output once')

  // How long to wait for late packets.
  assert.equal(video.jitterBufferTarget, null)
  video.jitterBufferTarget = 200
  assert.deepEqual([early.delays, second.delays, sound.delays], [[200], [200], []])
  early.close()
  assert.equal(early.closed, 1)
  video.playoutDelayHint = 0.3
  assert.equal(video.jitterBufferTarget, 300)
  video.jitterBufferTarget = null
  assert.deepEqual([early.delays, second.delays], [[200], [200, 300, 0]], 'a closed output is forgotten')
  for (const wrong of [-1, 4001, NaN]) assert.throws(() => (video.jitterBufferTarget = wrong), RangeError)
  assert.equal(video.jitterBufferTarget, null)
  audio.jitterBufferTarget = 50
  assert.deepEqual(audio.track.openAudio().delays, [50], 'also a later output')
})

test('stop() of a received track ends its pictures and its sound', async (t) => {
  const [a, b] = pair(t)
  for (const kind of ['video', 'audio', 'audio']) b.addTransceiver(kind, { direction: 'recvonly' })
  const [video, audio, other] = b.getTransceivers()
  const [first, second, sound, music] = [video, video, audio, other].map(({ receiver }) => receiver.track.openVideo() ?? receiver.track.openAudio())
  await negotiate(b, a)
  const { outputs } = opened.at(-2)
  assert.equal(outputs.length, 4)
  second.close()
  video.receiver.track.stop()
  assert.deepEqual([first, second, sound].map(({ closed }) => closed), [1, 1, 0])
  assert.equal(video.receiver.track.openVideo(), null, 'there is nothing more to see')
  audio.stop()
  assert.deepEqual([sound.closed, music.closed], [1, 0])
  await negotiate(b, a)
  assert.equal(outputs.length, 4)
  // The last picture of a call stays, as in browsers.
  b.close()
  assert.deepEqual([other.receiver.track.readyState, music.closed], ['ended', 0])
})

test('a microphone is connected only while its line sends', async (t) => {
  const [a, b] = pair(t)
  const log = []
  const microphone = (id) => new GodotMediaStreamTrack({
    id, kind: 'audio', label: id, stop() {},
    connectAudio({ target }) {
      log.push(`${id} to ${target.mid}`)
      return { disconnect: () => log.push(`${id} off`) }
    },
  })
  const [first, second] = [microphone('first'), microphone('second')]
  const sender = a.addTrack(first)
  await a.setLocalDescription()
  assert.deepEqual(log, [], 'the other side has not agreed')
  await b.setRemoteDescription(a.localDescription)
  await b.setLocalDescription()
  await a.setRemoteDescription(b.localDescription)
  assert.deepEqual(log.splice(0), ['first to m0'])

  const { sdp } = a.localDescription
  await sender.replaceTrack(second)
  assert.deepEqual(log.splice(0), ['first off', 'second to m0'])
  assert.match(await a.createOffer().then((offer) => offer.sdp), /a=msid:- first/, 'the other side does not notice')
  assert.match(sdp, /a=msid:- first/)
  await sender.replaceTrack(null)
  await sender.replaceTrack(null)
  assert.deepEqual(log.splice(0), ['second off'])
  await sender.replaceTrack(first)
  a.addTransceiver('video')
  assert.deepEqual(log.splice(0), ['first to m0'], 'other changes leave it alone')

  a.removeTrack(sender)
  assert.deepEqual(log.splice(0), ['first off'], 'before the other side knows')
  await negotiate(a, b)
  a.addTrack(first)
  await negotiate(a, b)
  assert.deepEqual(log.splice(0), ['first to m2'], 'a line that has sent is not used again')

  // Nobody has to agree to silence.
  a.getTransceivers().at(-1).stop()
  assert.deepEqual(log.splice(0), ['first off'])
  a.addTrack(first)
  await negotiate(a, b)
  const core = opened.find(({ microphones }) => microphones.at(-1)?.mid === 'm3')
  const close = core.close.bind(core)
  core.close = () => {
    log.push('the end')
    close()
  }
  log.length = 0
  a.close()
  assert.deepEqual(log, ['first off', 'the end'], 'nothing comes to a connection that is gone')
})

test('a microphone that does not start is no error of the connection', async (t) => {
  const [a, b] = pair(t)
  const warn = t.mock.method(console, 'warn', () => undefined)
  a.addTrack(new GodotMediaStreamTrack({
    id: 'broken', kind: 'audio', label: 'broken one', stop() {},
    connectAudio() {
      throw new Error('no device')
    },
  }))
  await negotiate(a, b)
  assert.equal(warn.mock.callCount(), 1)
  assert.match(warn.mock.calls[0].arguments.join(' '), /broken one.*no device/)
})

test('what this version cannot send says so', async (t) => {
  const [pc] = pair(t)
  assert.throws(() => pc.addTrack(track('video')), error('NotSupportedError'))
  assert.throws(() => pc.addTransceiver(track('video')), error('NotSupportedError'))
  const { sender } = pc.addTransceiver('audio')
  await assert.rejects(sender.replaceTrack(track('video')), TypeError)
  const microphone = track('audio')
  await sender.replaceTrack(microphone)
  assert.equal(sender.track, microphone)
  assert.throws(() => pc.addTrack(microphone), error('InvalidAccessError'))
  assert.throws(() => pc.addTransceiver('text'), TypeError)
})

test('both sides offer at once: the polite one gives way', async (t) => {
  const [polite, other] = pair(t)
  polite.createDataChannel('p')
  other.createDataChannel('o')
  await Promise.all([polite.setLocalDescription(), other.setLocalDescription()])
  await polite.setRemoteDescription(other.localDescription)
  assert.equal(polite.signalingState, 'have-remote-offer')
  assert.equal(polite.pendingLocalDescription, null)
  assert.equal(opened.at(-2).commands.filter(({ op }) => op === 'rollback').length, 1)
  await polite.setLocalDescription()
  await other.setRemoteDescription(polite.localDescription)
  assert.deepEqual([polite.signalingState, other.signalingState], ['stable', 'stable'])
})

test('a rollback takes back what the offer made', async (t) => {
  const [a, b] = pair(t)
  a.addTrack(track('audio'), new GodotMediaStream())
  await a.setLocalDescription()
  let event
  b.ontrack = (one) => { event = one }
  await b.setRemoteDescription(a.localDescription)
  assert.equal(b.getTransceivers().length, 1)
  await b.setRemoteDescription({ type: 'rollback' })
  assert.deepEqual([b.signalingState, b.getTransceivers().length, b.remoteDescription], ['stable', 0, null])
  assert.deepEqual(event.streams[0].getTracks(), [])
  await a.setLocalDescription({ type: 'rollback' })
  assert.equal(a.getTransceivers()[0].mid, null)
  await assert.rejects(a.setLocalDescription({ type: 'rollback' }), error('InvalidStateError'))
  await negotiate(a, b)
  assert.equal(a.getTransceivers()[0].currentDirection, 'sendonly')
})

test('refuses descriptions in the wrong state, and changed ones', async (t) => {
  const [a, b] = pair(t)
  await assert.rejects(a.createAnswer(), error('InvalidStateError'))
  await assert.rejects(a.setLocalDescription({ type: 'answer' }), error('InvalidStateError'))
  await assert.rejects(a.setRemoteDescription({ type: 'answer', sdp: 'v=0' }), error('InvalidStateError'))
  await assert.rejects(a.setRemoteDescription({ type: 'offer', sdp: 'nonsense' }), error('InvalidAccessError'))
  await assert.rejects(a.setRemoteDescription({ type: 'hello' }), TypeError)
  assert.equal(a.signalingState, 'stable')
  a.createDataChannel('x')
  const offer = await a.createOffer()
  await assert.rejects(a.setLocalDescription({ type: 'offer', sdp: `${offer.sdp}a=x\r\n` }), error('InvalidModificationError'))
  await a.setLocalDescription(offer)
  await b.setRemoteDescription(offer)
  await assert.rejects(b.createOffer(), error('InvalidStateError'))
  const answer = await b.createAnswer()
  await b.setLocalDescription(answer)
  await a.setRemoteDescription(answer)
  assert.equal(a.currentRemoteDescription.sdp, answer.sdp)
})

test('candidates: found ones are events, early ones wait for the answer', async (t) => {
  const [a, b] = pair(t)
  a.createDataChannel('x')
  const events = []
  a.onicecandidate = (event) => events.push(event)
  const gathering = record(a, 'icegatheringstatechange')
  await assert.rejects(b.addIceCandidate({ candidate: 'candidate:1 1 udp 1 192.0.2.1 1 typ host', sdpMid: '0' }), error('InvalidStateError'))
  await a.setLocalDescription()
  await wait()
  assert.deepEqual(gathering.length, 2)
  assert.equal(a.iceGatheringState, 'complete')
  assert.deepEqual(events.map(({ candidate }) => candidate?.type ?? null), ['host', 'relay', null])
  const { candidate } = events[1]
  assert.deepEqual([candidate.address, candidate.port, candidate.relatedAddress, candidate.relatedPort, candidate.relayProtocol, candidate.url, candidate.sdpMid, candidate.sdpMLineIndex, candidate.protocol], ['198.51.100.7', 6000, '203.0.113.7', 7000, 'tcp', 'turn:turn.test', 'm0', 0, 'udp'])
  assert.equal(a.localDescription.sdp.match(/a=candidate:/g).length, 2, 'for an app that sends only the description')

  await b.setRemoteDescription(a.localDescription)
  await b.addIceCandidate(JSON.parse(JSON.stringify(candidate)))
  await b.addIceCandidate(null)
  await b.addIceCandidate({ candidate: '', sdpMid: 'm0' })
  await assert.rejects(b.addIceCandidate({ candidate: 'candidate:1' }), TypeError)
  const added = () => opened.at(-1).commands.filter(({ op }) => op === 'addCandidate').length
  assert.equal(added(), 0)
  await b.setLocalDescription()
  assert.equal(added(), 1)
})

test('a server that does not work is an event', async (t) => {
  const [pc] = pair(t)
  pc.createDataChannel('x')
  await pc.setLocalDescription()
  const failed = once(pc, 'icecandidateerror')
  opened.at(-1).say('candidateError', { url: 'turn:turn.test', code: 401, text: 'Unauthorized' })
  const { url, errorCode, errorText } = await failed
  assert.deepEqual([url, errorCode, errorText], ['turn:turn.test', 401, 'Unauthorized'])
})

test('the configuration', (t) => {
  for (const [iceServers, name] of [
    [[{ urls: 'http://x' }], 'SyntaxError'],
    [[{ urls: [] }], 'SyntaxError'],
    [[{ urls: 'turn:turn.test' }], 'InvalidAccessError'],
  ]) assert.throws(() => new RTCPeerConnection({ iceServers }), error(name))
  const [pc] = pair(t)
  assert.equal(pc.getConfiguration().iceTransportPolicy, 'all')
  const reads = certificateReads.count
  pc.setConfiguration({ iceServers: [{ urls: 'turn:turn.test', username: 'u', credential: 'p' }], iceTransportPolicy: 'relay' })
  pc.createDataChannel('x')
  assert.equal(certificateReads.count, reads, 'the certificates cost time, and only TLS needs them')
  assert.equal(opened.at(-1).commands[0].relayOnly, true)
  pc.setConfiguration({ iceServers: [{ urls: ['turns:turn.test'], username: 'u', credential: 'p' }] })
  assert.equal(opened.at(-1).commands.at(-1).certificates, 'PEM')
})

test('getStats() names the entries as browsers do', async (t) => {
  const [a, b] = pair(t)
  const { receiver } = a.addTransceiver('video', { direction: 'recvonly' })
  const sound = a.addTransceiver('audio', { direction: 'recvonly' }).receiver
  const channel = a.createDataChannel('x')
  await negotiate(a, b)
  await wait()
  opened.at(-2).numbers = {
    age: 20, bytesSent: 10, bytesReceived: 5000,
    pair: { local: '192.0.2.7:5000', remote: '198.51.100.9:9', roundTripTime: 0.02, totalRoundTripTime: 0.1, responsesReceived: 5 },
    local: [{ address: '192.0.2.7', port: 5000, type: 'host', priority: 1 }],
    remote: [{ address: '10.0.0.1', port: 9, type: 'host', priority: 1 }],
    inbound: [
      { mid: 'm0', bytes: 4000, packets: 4, jitter: 900, nacks: 1, plis: 2, firs: 0, video: { decoded: 90, keyFrames: 2, width: 1280, height: 720, shown: 85, dropped: 5 } },
      { mid: 'm1', bytes: 400, packets: 40, jitter: 480, nacks: 0, plis: 0, firs: 0, audio: { samples: 96_000, concealed: 960, concealments: 2, delay: 4800, emitted: 48_000, level: 0.5 } },
    ],
    outbound: [],
    channels: [{ key: 0, label: 'x', protocol: '', messagesSent: 3, bytesSent: 30, messagesReceived: 0, bytesReceived: 0 }],
  }
  const report = await a.getStats()
  const byType = Object.fromEntries([...report.values()].map((entry) => [entry.type, entry]))
  const [video, audio] = ['video', 'audio'].map((kind) => [...report.values()].find((entry) => entry.type === 'inbound-rtp' && entry.kind === kind))
  assert.deepEqual([video.jitter, audio.jitter], [0.01, 0.01], 'in seconds')
  assert.equal(video.trackIdentifier, receiver.track.id)
  assert.deepEqual([video.framesDecoded, video.keyFramesDecoded, video.framesDropped, video.frameWidth, video.frameHeight], [90, 2, 5, 1280, 720])
  assert.deepEqual([audio.totalSamplesReceived, audio.concealedSamples, audio.concealmentEvents, audio.jitterBufferDelay, audio.jitterBufferEmittedCount, audio.audioLevel], [96_000, 960, 2, 4800, 48_000, 0.5])
  assert.ok(!('framesDecoded' in audio) && !('audioLevel' in video))
  assert.equal([...(await sound.getStats()).values()].find(({ type }) => type === 'inbound-rtp').trackIdentifier, sound.track.id)
  assert.equal(byType['candidate-pair'].currentRoundTripTime, 0.02)
  assert.equal(report.get(byType.transport.selectedCandidatePairId), byType['candidate-pair'])
  assert.equal(report.get(byType['candidate-pair'].localCandidateId).candidateType, 'host')
  assert.equal(report.get(byType['candidate-pair'].remoteCandidateId).candidateType, 'prflx', 'an address that nobody told')
  assert.deepEqual([byType['data-channel'].messagesSent, byType['data-channel'].dataChannelIdentifier, byType['data-channel'].state], [3, channel.id, 'open'])
  assert.deepEqual([...(await receiver.getStats()).values()].filter(({ type }) => /rtp|channel$/.test(type)).map(({ type }) => type), ['inbound-rtp'])
  await assert.rejects(a.getStats(track('audio')), error('InvalidAccessError'))
})

test('close() ends everything without events of the connection', async () => {
  const before = running()
  const [a, b] = [new RTCPeerConnection(), new RTCPeerConnection()]
  const channel = a.createDataChannel('x')
  const { receiver } = a.addTransceiver('audio')
  await negotiate(a, b)
  await isOpen(channel)
  const seen = record(a, 'connectionstatechange', 'signalingstatechange', 'iceconnectionstatechange')
  const closing = record(channel, 'closing', 'close')
  const pending = a.createOffer()
  a.close()
  a.close()
  assert.deepEqual([a.signalingState, a.connectionState, a.iceConnectionState], ['closed', 'closed', 'closed'])
  assert.equal(receiver.track.readyState, 'ended')
  await wait()
  assert.deepEqual([seen, closing], [[], ['close']])
  assert.equal(await Promise.race([pending, wait().then(() => 'open')]), 'open')
  assert.equal(b.connectionState, 'disconnected')
  await assert.rejects(a.createOffer(), error('InvalidStateError'))
  assert.throws(() => a.createDataChannel('x'), error('InvalidStateError'))
  assert.ok((await a.getStats()).has('P'))
  b.close()
  assert.equal(running(), before)
})

const channelError = (pc, init, label = 'x') => {
  try {
    pc.createDataChannel(label, init)
    return null
  } catch (thrown) {
    return thrown.name
  }
}

test('two channels cannot have the same id', async (t) => {
  const [a, b] = pair(t)
  const first = a.createDataChannel('a', { negotiated: true, id: 5 })
  assert.equal(channelError(a, { negotiated: true, id: 5 }), 'OperationError')
  assert.equal(opened.at(-1).commands.filter(({ op }) => op === 'openChannel').length, 1)
  // This one never used its number.
  first.close()
  const second = a.createDataChannel('b', { negotiated: true, id: 5 })
  a.createDataChannel('c')
  const incoming = once(b, 'datachannel')
  await negotiate(a, b)
  const { channel } = await incoming
  await isOpen(second)
  // The other side has given this number to a channel.
  assert.equal(channelError(b, { negotiated: true, id: channel.id }), 'OperationError')
  second.close()
  assert.equal(channelError(a, { negotiated: true, id: 5 }), 'OperationError')
  await once(second, 'close')
  assert.equal(channelError(a, { negotiated: true, id: 5 }), null)
})

test('a channel of a connection has its number at once', async (t) => {
  for (const answer of ['passive', 'active']) {
    const [a, b] = pair(t)
    a.createDataChannel('first')
    b.createDataChannel('waits')
    opened.at(-1).answer = answer
    // Nobody has a number before the connection.
    const [ours, theirs] = answer === 'passive' ? [0, 1] : [1, 0]
    assert.equal(channelError(a, { negotiated: true, id: ours }), null)
    await negotiate(a, b)
    await wait()
    for (const [side, id] of [[a, ours + 4], [b, theirs + 2]]) {
      const channel = side.createDataChannel('chat')
      assert.equal(channelError(side, { negotiated: true, id }), 'OperationError', `id ${id}`)
      assert.equal(channelError(side, { negotiated: true, id: id + 2 }), null)
      side.createDataChannel('more')
      assert.equal(channelError(side, { negotiated: true, id: id + 4 }), 'OperationError', `id ${id + 4}`)
      assert.equal(channelError(side, { negotiated: true, id: id + 21 }), null, 'a number of the other side')
      await isOpen(channel)
      assert.equal(channel.id, id)
    }
    // The roles stay when the other side offers.
    await negotiate(b, a)
    a.createDataChannel('again')
    assert.equal(channelError(a, { negotiated: true, id: ours + 10 }), 'OperationError')
  }
})

test('a line for channels that the other side refuses', async (t) => {
  const [a, b] = pair(t)
  let refuses = true
  let needed = 0
  // As many pages do it: each event makes an offer.
  a.onnegotiationneeded = async () => {
    needed++
    await a.setLocalDescription()
    await b.setRemoteDescription(a.localDescription)
    await b.setLocalDescription()
    const { type, sdp } = b.localDescription
    await a.setRemoteDescription({ type, sdp: refuses ? sdp.replace('m=application 9', 'm=application 0') : sdp })
  }
  a.addTransceiver('audio', { direction: 'recvonly' })
  const channels = [a.createDataChannel('x'), a.createDataChannel('y', { negotiated: true, id: 5 })]
  const ends = channels.map((channel) => record(channel, 'open', 'close'))
  await wait(60)
  assert.deepEqual(ends, [['close'], ['close']])
  assert.deepEqual(channels.map(({ readyState }) => readyState), ['closed', 'closed'])
  assert.equal(needed, 1, 'nothing needs the line now')
  // A new channel asks once more.
  const again = a.createDataChannel('again')
  await once(again, 'close')
  await wait(60)
  assert.equal(needed, 2)
  refuses = false
  const last = a.createDataChannel('last')
  await isOpen(last)
  await wait(60)
  assert.deepEqual([needed, last.readyState], [3, 'open'])
})

test('the numbers of a channel are integers of 16 bits, as in a browser', async (t) => {
  const [a] = pair(t)
  const needed = record(a, 'negotiationneeded')
  for (const init of [{ maxRetransmits: 70000 }, { maxRetransmits: -1 }, { maxRetransmits: 'x' }, { maxPacketLifeTime: 65536 }, { id: 70000 }, { negotiated: true, id: NaN }, { negotiated: true }, { negotiated: true, id: 65535 }, { negotiated: true, id: 64512 }]) {
    assert.equal(channelError(a, init), 'TypeError', JSON.stringify(init))
  }
  // A channel that failed is not there.
  await wait()
  assert.deepEqual(needed, [])
  assert.equal(channelError(a, { negotiated: true, id: 64511 }), null)
  assert.equal(a.createDataChannel('x', { negotiated: true, id: 1.5 }).id, 1)
  assert.equal(a.createDataChannel('x', { maxRetransmits: null }).maxRetransmits, 0)
  assert.equal(a.createDataChannel('x', { maxRetransmits: 2.9 }).maxRetransmits, 2)
  assert.equal(a.createDataChannel('x', { id: 65535 }).id, null)
  assert.deepEqual(opened.at(-1).commands.filter(({ op }) => op === 'openChannel').map(({ maxRetransmits, negotiated }) => [maxRetransmits, negotiated]), [[undefined, 64511], [undefined, 1], [0, undefined], [2, undefined], [undefined, undefined]])
})

test('the names of a channel', (t) => {
  const [a] = pair(t)
  // More does not fit in the first packet of a channel.
  assert.equal(channelError(a, { protocol: 'p'.repeat(488) }, 'x'.repeat(1000)), null)
  assert.equal(channelError(a, { protocol: 'p'.repeat(489) }, 'x'.repeat(1000)), 'TypeError')
  assert.equal(channelError(a, {}, 'ü'.repeat(745)), 'TypeError')
  // JSON cannot carry half of a pair.
  assert.equal(a.createDataChannel('a\ud800b').label, 'a\ufffdb')
  assert.equal(a.createDataChannel('\ufeffa', { protocol: '\ufeffb' }).label, '\ufeffa', 'not a mark of a file')
})

test('code that waits for an event sees the next one', async (t) => {
  const [a, b] = pair(t)
  const sending = a.createDataChannel('x')
  sending.onopen = () => ['one', 'two', 'three'].forEach((text) => sending.send(text))
  const incoming = once(b, 'datachannel')
  await negotiate(a, b)
  const { channel } = await incoming
  const texts = []
  for (let count = 0; count < 3; count++) texts.push((await once(channel, 'message')).data)
  assert.deepEqual(texts, ['one', 'two', 'three'])
})

test('a channel of the other side is open in its first event', async (t) => {
  const [a, b] = pair(t)
  const sending = a.createDataChannel('x')
  const seen = []
  b.ondatachannel = async ({ channel }) => {
    seen.push(channel.readyState)
    channel.send('at once')
    await null
    channel.onopen = () => seen.push('open event')
  }
  const answer = once(sending, 'message')
  await negotiate(a, b)
  assert.equal((await answer).data, 'at once')
  assert.deepEqual(seen, ['open', 'open event'])
})

test('the size of a message', async (t) => {
  const [a, b] = pair(t)
  const channel = a.createDataChannel('x')
  b.addTransceiver('audio')
  await b.createOffer()
  opened.at(-1).messageSize = 0
  await negotiate(a, b)
  await isOpen(channel)
  // The other side takes any size, but this one cannot send it.
  assert.throws(() => channel.send(new Uint8Array(262145)), TypeError)
  channel.send(new Uint8Array(262144))
  // The connection for the messages exists already, so a later size changes nothing.
  opened.at(-1).messageSize = 5
  await negotiate(a, b)
  channel.send(new Uint8Array(262144))
})

test('the policy for relays stays when something is wrong', () => {
  const server = { urls: 'turn:turn.test', username: 'u', credential: 'p' }
  const count = opened.length
  for (const iceTransportPolicy of ['none', null, 'RELAY']) assert.throws(() => new RTCPeerConnection({ iceTransportPolicy }), TypeError)
  // Browsers make text of these too.
  const pc = new RTCPeerConnection({ iceTransportPolicy: 'relay', iceServers: [{ ...server, username: null, credential: 7 }] })
  pc.createDataChannel('x')
  assert.deepEqual(opened.at(-1).commands[0], { op: 'configure', servers: [{ urls: ['turn:turn.test'], username: 'null', credential: '7' }], relayOnly: true })
  assert.throws(() => pc.setConfiguration({ iceTransportPolicy: 'none' }), TypeError)
  assert.equal(pc.getConfiguration().iceTransportPolicy, 'relay')
  pc.close()
  assert.throws(() => new RTCPeerConnection({ iceServers: [{ ...server, username: 'u'.repeat(510) }] }), error('InvalidAccessError'))

  // A connection whose settings did not arrive must not go on without them.
  const secure = new RTCPeerConnection({ iceTransportPolicy: 'relay', iceServers: [{ ...server, urls: 'turns:turn.test' }] })
  certificateReads.fail = true
  assert.throws(() => secure.createDataChannel('x'), /no certificates/)
  assert.equal(opened.at(-1).closed, true)
  certificateReads.fail = false
  secure.createDataChannel('x')
  assert.deepEqual(opened.at(-1).commands.map(({ op }) => op), ['configure', 'openChannel'])
  assert.equal(opened.length, count + 3)
  const before = secure.getConfiguration()
  certificateReads.fail = true
  assert.throws(() => secure.setConfiguration({ iceServers: [{ ...server, urls: 'turns:other.test' }] }), /no certificates/)
  certificateReads.fail = false
  assert.deepEqual(secure.getConfiguration(), before)
  secure.close()
})

test('a channel after the end of its connection', async (t) => {
  const [a, b] = pair(t)
  const channel = a.createDataChannel('x')
  await negotiate(a, b)
  await isOpen(channel)
  const seen = record(channel, 'closing', 'close')
  a.close()
  assert.equal(channel.readyState, 'closed')
  channel.close()
  assert.throws(() => channel.send('x'), error('InvalidStateError'))
  await wait()
  assert.deepEqual(seen, ['close'])
})

test('getStats() that waits for its numbers when the connection closes', async () => {
  const pc = new RTCPeerConnection()
  pc.createDataChannel('x')
  opened.at(-1).numbers = 'later'
  const report = pc.getStats()
  await wait()
  pc.close()
  assert.ok((await Promise.race([report, wait(200)]))?.size > 0)
})

test('an error inside the native part ends one connection', async (t) => {
  const [a, b] = pair(t)
  const channel = a.createDataChannel('x')
  await negotiate(a, b)
  await isOpen(channel)
  const core = opened.at(-2)
  core.numbers = 'later'
  const pending = assert.rejects(a.getStats(), error('OperationError'))
  const seen = record(channel, 'close')
  const states = []
  a.onconnectionstatechange = () => states.push(a.connectionState)
  core.say('broken')
  await pending
  await wait()
  assert.deepEqual([seen, states, a.iceConnectionState, channel.readyState], [['close'], ['failed'], 'failed', 'closed'])
})

test('an offer counts from setLocalDescription() on', async (t) => {
  const [a, b] = pair(t)
  a.createDataChannel('x')
  await a.createOffer()
  assert.ok(!opened.at(-1).commands.some(({ op }) => op === 'useOffer'))
  await a.setLocalDescription()
  assert.deepEqual(opened.at(-1).commands.slice(-2).map(({ op }) => op), ['useOffer', 'gather'])
  const later = await a.createOffer()
  await b.setRemoteDescription(a.localDescription)
  await b.setLocalDescription()
  await a.setRemoteDescription(b.localDescription)
  // It was for the time before the answer.
  a.createDataChannel('y')
  await assert.rejects(a.setLocalDescription(later), error('InvalidModificationError'))
})
