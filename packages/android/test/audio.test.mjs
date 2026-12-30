import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { device, dictionary, engine, godotArray, install, installNative, reset, settle } from './helpers.mjs'

beforeEach(reset)

const pcm = (...samples) => new Uint8Array(Int16Array.from(samples).buffer)

async function start(options = {}) {
  let blocks = []
  const native = installNative({
    takeMicrophoneBlocks: () => dictionary({ blocks: godotArray(blocks.splice(0).map(dictionary)) }),
  })
  install()
  const got = []
  const ends = []
  const capture = device.startMicrophoneCapture({ onBlock: (block) => got.push(block), onEnd: (end) => ends.push(end), ...options })
  capture.catch(() => {})
  await settle()
  const id = native.named('startMicrophone')[0]?.[0]
  return { native, capture, got, ends, id, record: (...items) => { blocks = items } }
}

test('microphone: blocks arrive in order, the last ones before the end', async () => {
  const { native, capture, got, ends, id, record } = await start({ blockMs: 1 })
  assert.deepEqual(JSON.parse(native.named('startMicrophone')[0][1]), { sampleRate: 16000, blockMs: 10, maxQueueMs: 1000, voiceProcessing: true, keepWhileInactive: false, outputs: { blocks: true, signal: false, levels: false, muted: false } })
  native.push({ type: 'microphone', id, state: 'started', echoCancellation: true })
  const handle = await capture
  assert.deepEqual([handle.running, handle.echoCancellation, handle.noiseSuppression], [true, true, false])
  record({ pcm: pcm(16384, -32768), rms: 0.5, peak: 1, droppedBefore: 3 })
  native.push({ type: 'microphone-blocks' })
  assert.deepEqual([...got[0].samples()], [0.5, -1])
  assert.deepEqual([got[0].frameCount, got[0].droppedBefore, got[0].level], [2, 3, { rms: 0.5, peak: 1 }])
  record({ pcm: pcm(1), rms: 0, peak: 0, droppedBefore: 0 })
  native.push({ type: 'microphone', id, state: 'ended', reason: 'inactive', error: '' })
  assert.equal(got.length, 2)
  assert.deepEqual(ends, [{ reason: 'inactive' }])
  assert.equal(handle.running, false)
})

test('microphone: stop() is quiet, a new start replaces, a failed start rejects', async () => {
  const { native, capture, got, ends, id, record } = await start()
  native.push({ type: 'microphone', id, state: 'started' })
  const first = await capture
  const second = device.startMicrophoneCapture({ onBlock: (block) => { got.push(block) } })
  await settle()
  assert.deepEqual([ends, first.running], [[{ reason: 'replaced' }], false])
  const [secondId] = native.named('startMicrophone')[1]
  native.push({ type: 'microphone', id, state: 'ended', reason: 'stopped' }, { type: 'microphone', id: secondId, state: 'started' })
  const handle = await second
  handle.stop()
  assert.deepEqual(native.named('stopMicrophone'), [[secondId]])
  record({ pcm: pcm(1), rms: 0, peak: 0, droppedBefore: 0 })
  native.push({ type: 'microphone-blocks' }, { type: 'microphone', id: secondId, state: 'ended', reason: 'stopped' })
  assert.deepEqual([got.length, ends.length], [0, 1])

  const third = device.startMicrophoneCapture({ onBlock() {} })
  await settle()
  native.push({ type: 'microphone', id: native.named('startMicrophone')[2][0], state: 'ended', reason: 'failed', error: 'in use' })
  await assert.rejects(third, /in use/)
})

test('microphone: a Godot object takes the sound without JavaScript, and only the level comes', async () => {
  const target = { method: 'push' }
  const levels = []
  const { native, capture, id } = await start({ onBlock: undefined, target, onLevel: (level) => levels.push(level) })
  assert.deepEqual(JSON.parse(native.named('startMicrophone')[0][1]).outputs, { blocks: false, signal: true, levels: true, muted: false })
  assert.deepEqual(native.blockTargets(), [target])
  native.push({ type: 'microphone', id, state: 'started' }, { type: 'microphone-level', id, rms: 0.25, peak: 0.5 })
  const handle = await capture
  assert.deepEqual(levels, [{ rms: 0.25, peak: 0.5 }])
  assert.equal(native.named('takeMicrophoneBlocks').length, 0)

  const outputs = () => JSON.parse(native.named('setMicrophoneOutputs').at(-1)[1])
  const more = handle.connect({ onBlock() {} })
  handle.setMuted(true)
  assert.deepEqual(outputs(), { blocks: true, signal: true, levels: true, muted: true })
  more.disconnect()
  assert.equal(outputs().blocks, false)
  native.push({ type: 'microphone', id, state: 'ended', reason: 'interrupted', error: '' })
  assert.deepEqual(native.blockTargets(), [])
})

test('getUserMedia: asks for the permission, gives a track, and ends it', async () => {
  const native = installNative()
  native.permissions.microphone = 'prompt'
  install()
  const { getUserMedia } = device.deviceCapabilities.getAdapter('media-devices')
  await device.deviceCapabilities.requireCapability('media-devices')
  const request = getUserMedia({ audio: { sampleRate: { ideal: 24000 }, echoCancellation: false } })
  await settle()
  native.permissions.microphone = 'granted'
  native.push({ type: 'permission', id: native.named('requestPermission')[0][0], state: 'granted' })
  await settle()
  const [id, options] = native.named('startMicrophone')[0]
  const { sampleRate, voiceProcessing, outputs } = JSON.parse(options)
  assert.deepEqual([sampleRate, voiceProcessing, outputs.blocks, outputs.signal], [24000, false, false, false])
  native.push({ type: 'microphone', id, state: 'started', echoCancellation: false, noiseSuppression: false })
  const [track] = (await request).getTracks()
  assert.deepEqual(track.getSettings(), { sampleRate: 24000, channelCount: 1, echoCancellation: false, noiseSuppression: false })
  let ended = 0
  track.subscribeEnded(() => ended++)
  native.push({ type: 'microphone', id, state: 'ended', reason: 'inactive', error: '' })
  assert.equal(ended, 1)
})

test('enumerateDevices: the names of the add-on, without a question and without a capture', async () => {
  const devices = [{ id: 'built-in', name: 'Microphone' }]
  const native = installNative({ readMicrophones: () => dictionary({ devices: godotArray(devices.map(dictionary)) }) })
  native.permissions.microphone = 'prompt'
  install()
  const adapter = device.deviceCapabilities.getAdapter('media-devices')
  assert.deepEqual(await adapter.enumerateDevices(), [{ deviceId: 'built-in', kind: 'audioinput', label: 'Microphone' }])
  assert.equal(native.named('startMicrophone').length + native.named('requestPermission').length, 0)
  devices.pop()
  assert.deepEqual(await adapter.enumerateDevices(), [])
})

test('enumerateDevices: an add-on from before the list says that it is too old', async () => {
  const native = installNative()
  native.permissions.microphone = 'granted'
  install()
  const adapter = device.deviceCapabilities.getAdapter('media-devices')
  await assert.rejects(adapter.enumerateDevices(), /newer version of the add-on vuegodot_android/)
  // It does not know which one is the first, so it opens the only one it can.
  const request = adapter.getUserMedia({ audio: { deviceId: { exact: 'built-in' } } })
  await settle()
  native.push({ type: 'microphone', id: native.named('startMicrophone')[0][0], state: 'started', echoCancellation: true, noiseSuppression: true })
  assert.equal('deviceId' in (await request).getTracks()[0].getSettings(), false)
})

test('enumerateDevices: only a missing method means an older add-on', async () => {
  installNative({ readMicrophones: () => { throw new TypeError('something else') } })
  install()
  await assert.rejects(device.deviceCapabilities.getAdapter('media-devices').enumerateDevices(), /something else/)
})

test('getUserMedia: a refusal, a camera and a service that is off reject', async () => {
  const native = installNative()
  native.permissions.microphone = 'denied'
  install()
  const { getUserMedia } = device.deviceCapabilities.getAdapter('media-devices')
  await assert.rejects(getUserMedia({ audio: true }), { code: 'permission-denied' })
  await assert.rejects(getUserMedia({ audio: true, video: true }), { code: 'unsupported-platform' })
  engine().settings['vue_godot_android/services/microphone'] = false
  await assert.rejects(device.deviceCapabilities.requireCapability('media-devices'), { code: 'export-misconfiguration' })
  assert.equal(native.named('startMicrophone').length + native.named('requestPermission').length, 0)
})

test('microphone: no start without the permission or the project setting', async () => {
  const native = installNative()
  native.permissions.microphone = 'prompt'
  install()
  await assert.rejects(device.startMicrophoneCapture({ onBlock() {} }), { code: 'permission-denied' })
  engine().settings['vue_godot_android/services/microphone'] = false
  await assert.rejects(device.startMicrophoneCapture({ onBlock() {} }), { code: 'export-misconfiguration' })
  assert.equal(native.named('startMicrophone').length, 0)
})

test('audio focus: changes, loss and refusal', async () => {
  let granted = true
  const native = installNative({ requestAudioFocus: () => granted })
  install()
  const focus = await device.requestAudioFocus({ usage: 'voice-chat' })
  const [id, voice, duck] = native.named('requestAudioFocus')[0]
  assert.deepEqual([voice, duck], [true, false])
  const states = []
  focus.onChange((state) => states.push(state))
  for (const state of ['duck', 'gained', 'paused', 'lost', 'gained']) native.push({ type: 'audio-focus', id, state })
  assert.deepEqual([states, focus.state], [['duck', 'gained', 'paused', 'lost'], 'lost'])
  focus.release()
  assert.deepEqual(native.named('releaseAudioFocus'), [[id]])
  granted = false
  assert.equal(await device.requestAudioFocus({ usage: 'media', mayDuck: true }), null)
})

test('audio route is watched only while somebody listens', () => {
  const native = installNative({ readAudioOutput: () => 'speaker' })
  install()
  assert.deepEqual(device.getAudioRoute(), { output: 'speaker', becomingNoisy: false })
  const routes = []
  const subscription = device.onAudioRouteChange((route) => routes.push(route))
  native.push({ type: 'audio-route', output: 'speaker', becomingNoisy: true })
  subscription.disconnect()
  assert.deepEqual(routes, [{ output: 'speaker', becomingNoisy: true }])
  assert.deepEqual(native.named('watchAudioRoute'), [[true], [false]])
})
