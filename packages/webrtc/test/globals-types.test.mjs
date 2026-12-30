import assert from 'node:assert/strict'
import test from 'node:test'
import { checkTypes } from '../../browser/test/check-types.mjs'

test('the global types work in a project without the types of a browser', () => {
  const errors = checkTypes(
    'webrtc-globals-types',
    `import '@vue-godot/browser/globals'
import '@vue-godot/webrtc/globals'

const configuration: RTCConfiguration = {
  iceServers: [{ urls: ['stun:stun.test', 'turns:turn.test'], username: 'u', credential: 'p' }],
  iceTransportPolicy: 'relay',
}
const pc: RTCPeerConnection = new RTCPeerConnection(configuration)
const channel: RTCDataChannel = pc.createDataChannel('x', { ordered: false, maxRetransmits: 0 })
channel.onmessage = ({ data }) => channel.send(typeof data === 'string' ? data : new Uint8Array(data as ArrayBuffer))
channel.addEventListener('message', (event: MessageEvent) => void event.data)
pc.addEventListener('icecandidate', ({ candidate }) => void candidate?.toJSON())
pc.addEventListener('track', (event: RTCTrackEvent) => {
  const stream: MediaStream | undefined = event.streams[0]
  void stream?.getVideoTracks()
})
pc.ondatachannel = (event: RTCDataChannelEvent) => event.channel.close()
const transceiver: RTCRtpTransceiver = pc.addTransceiver('video', { direction: 'recvonly' })
transceiver.receiver.jitterBufferTarget = 100
const offer: RTCSessionDescriptionInit = await pc.createOffer({ iceRestart: true })
await pc.setLocalDescription(offer)
await pc.setRemoteDescription(new RTCSessionDescription({ type: 'answer', sdp: '' }))
await pc.addIceCandidate(new RTCIceCandidate({ candidate: '', sdpMid: '0' }))
const report: RTCStatsReport = await pc.getStats()
for (const { type } of report.values()) void type
export {}
`,
  )
  assert.equal(errors, '')
})
