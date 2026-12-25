import assert from 'node:assert/strict'
import test from 'node:test'
import './fake-core.mjs'

const { addCandidates, readMaxMessageSize, readSections, setDirections, setSources } = await import('../dist/sdp.js')
const { GodotRTCIceCandidate } = await import('../dist/ice-candidate.js')
const { GodotRTCSessionDescription } = await import('../dist/session-description.js')

const SDP = [
  'v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE a b',
  'm=video 9 UDP/TLS/RTP/SAVPF 96', 'a=mid:a', 'a=msid:stream track', 'a=sendonly', 'a=rtpmap:96 H264/90000',
  'm=audio 0 UDP/TLS/RTP/SAVPF 111', 'a=mid:b',
  'm=application 0 UDP/DTLS/SCTP webrtc-datachannel', 'a=mid:c', 'a=bundle-only', 'a=max-message-size:1234', '',
].join('\r\n')

test('reads the media lines', () => {
  assert.deepEqual(readSections(SDP), [
    { mid: 'a', kind: 'video', index: 0, direction: 'sendonly', rejected: false, streams: ['stream'], track: 'track' },
    { mid: 'b', kind: 'audio', index: 1, direction: 'sendrecv', rejected: true, streams: [], track: null },
    { mid: 'c', kind: 'application', index: 2, direction: 'sendrecv', rejected: false, streams: [], track: null },
  ])
  assert.deepEqual(readSections(SDP.replace('stream track', '- track'))[0].streams, [], 'a track without a stream')
  const size = (line) => readMaxMessageSize(SDP.replace('a=max-message-size:1234', line))
  // Any size is more than this side can send.
  assert.deepEqual(['a=max-message-size:1234', 'a=x', 'a=max-message-size:0', 'a=max-message-size:9999999'].map(size), [1234, 65536, 262144, 262144])
  assert.deepEqual([readMaxMessageSize('v=0'), readMaxMessageSize(SDP.replace('a=bundle-only', 'a=y'))], [null, null])
})

test('changes directions, also where none was written', () => {
  const changed = setDirections(SDP, new Map([['a', 'inactive'], ['b', 'recvonly']]))
  assert.deepEqual(readSections(changed).map(({ direction }) => direction), ['inactive', 'recvonly', 'sendrecv'])
  assert.equal(changed.replace('a=inactive', 'a=sendonly').replace('a=recvonly\r\n', ''), SDP)
})

test('names the streams and the track of each line', () => {
  const sdp = 'v=0\r\nm=audio 9 X 1\r\na=mid:0\r\na=msid:old one\r\na=ssrc:7 cname:c\r\na=ssrc:7 msid:old one\r\nm=video 9 X 2\r\na=mid:1\r\na=msid:- two\r\n'
  assert.equal(
    setSources(sdp, new Map([['0', { streams: ['s', 't$&'], track: 'x' }]])),
    'v=0\r\nm=audio 9 X 1\r\na=mid:0\r\na=msid:s x\r\na=msid:t$& x\r\na=ssrc:7 cname:c\r\na=ssrc:7 msid:s x\r\nm=video 9 X 2\r\na=mid:1\r\na=msid:- two\r\n',
  )
  assert.match(setSources(sdp, new Map([['1', { streams: [], track: 'y' }]])), /a=msid:- y\r\n$/)
})

test('adds each candidate once, to the first line', () => {
  const lines = ['candidate:1 1 udp 1 192.0.2.1 1 typ host']
  const added = addCandidates(SDP, lines)
  assert.equal(addCandidates(added, lines), added)
  assert.ok(added.indexOf('a=candidate:1') < added.indexOf('m=audio'))
  assert.equal(addCandidates(SDP, []), SDP)
})

test('candidates and descriptions', () => {
  const candidate = new GodotRTCIceCandidate({ candidate: 'candidate:842163049 1 UDP 1677729535 2001:db8::1 46154 typ srflx raddr 10.0.0.17 rport 46154 generation 0 ufrag EEtu network-cost 999', sdpMid: '0' })
  assert.deepEqual([candidate.foundation, candidate.component, candidate.protocol, candidate.priority, candidate.address, candidate.port, candidate.type, candidate.relatedAddress, candidate.relatedPort, candidate.usernameFragment], ['842163049', 'rtp', 'udp', 1677729535, '2001:db8::1', 46154, 'srflx', '10.0.0.17', 46154, 'EEtu'])
  assert.deepEqual(candidate.toJSON(), { candidate: candidate.candidate, sdpMid: '0', sdpMLineIndex: null, usernameFragment: 'EEtu' })
  const odd = new GodotRTCIceCandidate({ candidate: 'something else', sdpMLineIndex: 0 })
  assert.deepEqual([odd.candidate, odd.address, odd.type], ['something else', null, null])
  assert.throws(() => new GodotRTCIceCandidate({ candidate: 'x' }), TypeError)
  assert.deepEqual(JSON.stringify(new GodotRTCSessionDescription({ type: 'offer', sdp: 'v=0' })), '{"type":"offer","sdp":"v=0"}')
})
