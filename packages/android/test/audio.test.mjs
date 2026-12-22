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
  assert.deepEqual(JSON.parse(native.named('startMicrophone')[0][1]), { sampleRate: 16000, blockMs: 10, maxQueueMs: 1000, voiceProcessing: true, keepWhileInactive: false })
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
