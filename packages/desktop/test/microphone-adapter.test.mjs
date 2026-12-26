import assert from 'node:assert/strict'
import test from 'node:test'
import { ALL_NATIVE_FEATURES, installManualScheduler, installNative, resetAll } from './helpers.mjs'

const { installDesktop, startMicrophoneCapture } = await import('../dist/index.js')
const { deviceCapabilities, registerDeviceCapability } = await import('@vue-godot/device')
const { GodotDOMException, GodotOverconstrainedError, mediaDevices } = await import('@vue-godot/browser')

const FEATURES = [...ALL_NATIVE_FEATURES, 'microphone-capture', 'microphone-list']
const DEVICES = [{ id: 'a1', name: 'Built-in' }, { id: 'b2', name: 'Headphones' }]
const DEVICE = { device: 'A microphone', sample_rate: 48000, channels: 1, block_frames: 960 }
const block = (mono, extra = {}) => ({
  kind: 'block',
  frames: { toFloat32Array: () => Float32Array.from(mono.flatMap((sample) => [sample, sample])) },
  sample_rate: 48000,
  frame_count: mono.length,
  rms: 0.3,
  peak: 0.5,
  dropped_before: 0,
  ...extra,
})

/** The add-on with a microphone. `status` is the permission, and `answer` the one of the user to the question. */
function install(t, { status = 'granted', answer = 'granted', start = { ok: true, ...DEVICE }, devices = DEVICES, features = FEATURES, options } = {}) {
  resetAll()
  installManualScheduler()
  let [session, permission, items] = [0, status, []]
  const native = installNative(
    {
      microphone_status: () => permission,
      microphone_request: () => {
        permission = answer
        queueMicrotask(() => native.emit('microphone_permission_result', answer))
        return { ok: true, status: 'prompt', pending: true }
      },
      microphone_capture_start: () => {
        const id = ++session
        queueMicrotask(() => native.emit('microphone_capture_started', id, start))
        return { ok: true, session: id, pending: true }
      },
      microphone_capture_stop: () => true,
      microphone_capture_drain: () => ({ ok: true, items: items.splice(0), dropped: 0 }),
      microphone_devices: () => devices,
    },
    features,
  )
  const installation = installDesktop(options)
  t.after(() => installation.uninstall())
  return {
    native,
    send(...next) {
      items = next
      native.emit('microphone_capture_ready')
    },
    opened: () => native.called('microphone_capture_start').length,
    closed: () => native.called('microphone_capture_stop').length,
  }
}

/** Collects what a track gives. */
function listen(track) {
  const heard = { blocks: [], levels: [] }
  const connection = track.connectAudio({ onBlock: (one) => heard.blocks.push(one), onLevel: (level) => heard.levels.push(level) })
  return { ...heard, connection }
}

test('getUserMedia() asks for the permission once, and gives the sound of the device as 16-bit samples', async (t) => {
  const microphone = install(t, { status: 'prompt' })
  const stream = await mediaDevices.getUserMedia({ audio: true })
  assert.equal(microphone.native.called('microphone_request').length, 1)
  const [track] = stream.getAudioTracks()
  assert.deepEqual([track.kind, track.readyState], ['audio', 'live'])
  assert.deepEqual(track.getSettings(), { sampleRate: 48000, channelCount: 1, echoCancellation: false, noiseSuppression: false, deviceId: 'a1' })
  const { blocks, levels, connection } = listen(track)
  microphone.send(block([0, 0.5, -1, 1.5]), block([0.25], { rms: 0.1, dropped_before: 3 }))
  await Promise.resolve()
  assert.deepEqual(blocks.map(({ pcm16 }) => [...new Int16Array(pcm16.buffer)]), [[0, 16383, -32767, 32767], [8191]])
  assert.deepEqual(blocks.map(({ sampleRate, frameCount, droppedBefore }) => [sampleRate, frameCount, droppedBefore]), [[48000, 4, 0], [48000, 1, 3]])
  assert.deepEqual([...blocks[1].samples()], [0.25])
  assert.deepEqual(levels, [{ rms: 0.1, peak: 0.5 }], 'only the newest level')
  track.enabled = false
  microphone.send(block([0.5, 0.5]))
  await Promise.resolve()
  assert.deepEqual([[...blocks[2].pcm16], levels[1]], [[0, 0, 0, 0], { rms: 0, peak: 0 }])
  assert.equal(microphone.closed(), 0, 'the microphone stays open')
  track.enabled = true
  connection.disconnect()
  microphone.send(block([0.5]))
  assert.equal(blocks.length, 3)
  track.stop()
  assert.deepEqual([microphone.closed(), track.readyState], [1, 'ended'])
})

test('no permission is a NotAllowedError, and the device stays closed', async (t) => {
  for (const status of ['prompt', 'denied']) {
    const microphone = install(t, { status, answer: 'denied' })
    await assert.rejects(mediaDevices.getUserMedia({ audio: true }), { name: 'NotAllowedError' })
    assert.deepEqual([microphone.native.called('microphone_request').length, microphone.opened()], [status === 'prompt' ? 1 : 0, 0])
    installDesktop().uninstall()
  }
})

const HIDDEN = [{ deviceId: '', kind: 'audioinput', label: '', groupId: '' }]
const list = async () => (await mediaDevices.enumerateDevices()).map((device) => device.toJSON())

test('enumerateDevices() asks the user nothing and opens no microphone', async (t) => {
  for (const [status, expected] of [['prompt', HIDDEN], ['denied', HIDDEN], ['granted', DEVICES.map(({ id, name }) => ({ ...HIDDEN[0], deviceId: id, label: name }))]]) {
    const { native } = install(t, { status })
    const before = native.calls.length
    assert.deepEqual(await list(), expected, status)
    assert.deepEqual([...new Set(native.calls.slice(before).map(([method]) => method))].sort(), ['microphone_devices', 'microphone_status'])
    installDesktop().uninstall()
  }
})

test('enumerateDevices() has the names as soon as the user has allowed the microphone', async (t) => {
  install(t, { status: 'prompt' })
  assert.deepEqual(await list(), HIDDEN)
  await mediaDevices.getUserMedia({ audio: true })
  assert.deepEqual((await list()).map(({ label }) => label), ['Built-in', 'Headphones'])
})

test('enumerateDevices() is empty without a device, and an old add-on says that it cannot', async (t) => {
  for (const status of ['prompt', 'granted']) {
    install(t, { status, devices: [] })
    assert.deepEqual(await list(), [])
    installDesktop().uninstall()
  }
  const { native } = install(t, { features: FEATURES.filter((feature) => feature !== 'microphone-list') })
  await assert.rejects(mediaDevices.enumerateDevices(), { name: 'NotSupportedError' })
  assert.equal(native.called('microphone_devices').length, 0)
})

// The answers are those of Chrome 159 with its fake devices.
test('getUserMedia() with an exact deviceId of another microphone is an OverconstrainedError', async (t) => {
  for (const status of ['prompt', 'denied', 'granted']) {
    const { native, opened } = install(t, { status })
    for (const exact of ['b2', 'gone', '', null, 5, ['b2', 'gone']]) {
      const error = await mediaDevices.getUserMedia({ audio: { deviceId: { exact } } }).catch((reason) => reason)
      assert.ok(error instanceof GodotOverconstrainedError && error instanceof GodotDOMException)
      assert.deepEqual([error.name, error.constraint, error.code], ['OverconstrainedError', 'deviceId', 0])
    }
    assert.deepEqual([opened(), native.called('microphone_request').length], [0, 0], 'the user is not asked')
    installDesktop().uninstall()
  }
})

test('getUserMedia() opens the standard microphone when a deviceId allows it', async (t) => {
  const { opened } = install(t)
  const all = [{ exact: 'a1' }, { exact: ['b2', 'a1'] }, { exact: [] }, { exact: undefined }, { ideal: 'b2' }, { ideal: ['b2'] }, 'b2', ['b2']]
  for (const deviceId of all) await mediaDevices.getUserMedia({ audio: { deviceId } })
  assert.equal(opened(), all.length)
})

test('an exact deviceId without any microphone is a NotFoundError, and an old add-on does not look at it', async (t) => {
  install(t, { devices: [], start: { ok: false, error: 'no-device' } })
  await assert.rejects(mediaDevices.getUserMedia({ audio: { deviceId: { exact: 'b2' } } }), { name: 'NotFoundError' })
  installDesktop().uninstall()
  install(t, { features: FEATURES.filter((feature) => feature !== 'microphone-list') })
  const [track] = (await mediaDevices.getUserMedia({ audio: { deviceId: { exact: 'b2' } } })).getTracks()
  assert.equal('deviceId' in track.getSettings(), false)
})

test('getSettings() has the deviceId of the microphone that is the standard one now', async (t) => {
  const devices = [...DEVICES]
  install(t, { devices })
  const [track] = (await mediaDevices.getUserMedia({ audio: true })).getTracks()
  assert.equal(track.getSettings().deviceId, 'a1')
  devices.reverse()
  assert.equal(track.getSettings().deviceId, (await list())[0].deviceId)
  assert.equal(track.getSettings().deviceId, 'b2')
})

test('no device is a NotFoundError, one that does not start a NotReadableError', async (t) => {
  for (const [error, name] of [['no-device', 'NotFoundError'], ['start-failed', 'NotReadableError']]) {
    install(t, { start: { ok: false, error } })
    await assert.rejects(mediaDevices.getUserMedia({ audio: true }), { name })
    installDesktop().uninstall()
  }
  install(t)
  await assert.rejects(mediaDevices.getUserMedia({ video: true }), { name: 'NotFoundError' })
})

test('the track ends when its device goes away and when a newer capture starts', async (t) => {
  const microphone = install(t)
  const open = async () => (await mediaDevices.getUserMedia({ audio: true })).getAudioTracks()[0]
  const ended = []
  const first = await open()
  first.onended = () => ended.push('first')
  const { blocks } = listen(first)
  const second = await open()
  second.onended = () => ended.push('second')
  assert.deepEqual([ended, first.readyState, second.readyState], [['first'], 'ended', 'live'])
  first.stop()
  assert.equal(second.readyState, 'live')
  const closed = microphone.closed()
  microphone.send(block([0.5]), { kind: 'event', event: 'device-lost' })
  assert.deepEqual([ended, second.readyState, blocks.length], [['first', 'second'], 'ended', 0])
  second.stop()
  assert.equal(microphone.closed(), closed, 'the add-on has closed it itself')
})

test('a capture that the app starts itself takes the microphone from a track, and the track ends', async (t) => {
  const microphone = install(t)
  const [track] = (await mediaDevices.getUserMedia({ audio: true })).getAudioTracks()
  const heard = { track: listen(track).blocks, own: [], reasons: [], ended: 0 }
  track.onended = () => heard.ended++
  const own = () =>
    startMicrophoneCapture({ onBlock: (one) => heard.own.push(one), onError: ({ reason }) => heard.reasons.push(reason) })
  const capture = await own()
  assert.deepEqual([track.readyState, heard.ended, capture.running], ['ended', 1, true])
  microphone.send(block([0.5]))
  assert.deepEqual([heard.track.length, heard.own.length], [0, 1])
  track.stop()
  assert.equal(capture.running, true)
  // And the other way around.
  const [next] = (await mediaDevices.getUserMedia({ audio: true })).getAudioTracks()
  assert.deepEqual([capture.running, heard.reasons, next.readyState], [false, ['superseded'], 'live'])
  next.stop()
  const last = await own()
  last.stop()
  await Promise.resolve()
  assert.deepEqual([heard.reasons, heard.ended], [['superseded'], 1], 'not for its own stop()')
})

test('a receiver that stops the track gets no more blocks', async (t) => {
  const microphone = install(t)
  const [track] = (await mediaDevices.getUserMedia({ audio: true })).getAudioTracks()
  let count = 0
  for (let index = 0; index < 2; index++) {
    track.connectAudio({
      onBlock() {
        count++
        track.stop()
      },
    })
  }
  microphone.send(block([0.5]), block([0.5]))
  assert.equal(count, 1)
})

test('what the app registered itself stays, and it can turn the microphone off', async (t) => {
  resetAll()
  installNative({}, ALL_NATIVE_FEATURES)
  const without = installDesktop()
  assert.equal(deviceCapabilities.getAdapter('media-devices'), null, 'an add-on without the capture')
  without.uninstall()
  install(t, { options: { microphoneCapture: false } })
  assert.equal(deviceCapabilities.getAdapter('media-devices'), null)
  installDesktop().uninstall()
  const own = { capability: 'media-devices', pluginName: 'own', getUserMedia: async () => ({ id: 'own', getTracks: () => [] }) }
  t.after(registerDeviceCapability(own))
  install(t)
  assert.equal(deviceCapabilities.getAdapter('media-devices'), own)
  installDesktop().uninstall()
  assert.equal(deviceCapabilities.getAdapter('media-devices'), own)
  assert.equal(deviceCapabilities.getAdapter('microphone-capture'), null)
})
