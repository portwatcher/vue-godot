import assert from 'node:assert/strict'
import test from 'node:test'
import { ALL_NATIVE_FEATURES, installManualScheduler, installNative, resetAll } from './helpers.mjs'

const desktop = await import('../dist/index.js')
const { isHeldAwake } = await import('../dist/utils/wake.js')

const FEATURES = [...ALL_NATIVE_FEATURES, 'microphone-capture']
// A PackedVector2Array stand-in: the runtime's one-copy read.
const packedPairs = (mono) => ({ toFloat32Array: () => Float32Array.from(mono.flatMap((sample) => [sample, sample])) })

function micNative(status, extra = {}) {
  let session = 0
  const native = installNative(
    {
      microphone_status: () => status,
      microphone_request: () => ({ ok: true, status, pending: true }),
      microphone_capture_start: () => ({ ok: true, session: ++session, device: 'MacBook Pro Microphone', sample_rate: 48000, channels: 1, block_frames: 960 }),
      microphone_capture_stop: () => true,
      ...extra,
    },
    FEATURES,
  )
  return native
}

test('the permission is asked only when undecided; a refusal never opens the device', async () => {
  resetAll()
  installManualScheduler()
  const native = micNative('prompt')
  const starting = desktop.startMicrophoneCapture({ onBlock: () => undefined })
  await Promise.resolve()
  assert.equal(native.called('microphone_request').length, 1, 'asked at start, the moment it is needed')
  native.emit('microphone_permission_result', 'denied')
  await assert.rejects(starting, (error) => desktop.isMicrophoneCaptureError(error) && error.reason === 'not-granted' && error.code === 'permission-denied')
  assert.equal(native.called('microphone_capture_start').length, 0, 'the device was never opened')
  const denied = micNative('denied')
  await assert.rejects(desktop.startMicrophoneCapture({ onBlock: () => undefined }), (error) => error.reason === 'not-granted')
  assert.equal(denied.called('microphone_request').length, 0, 'no prompt when already decided')
  assert.equal(denied.called('microphone_capture_start').length, 0)
  installNative({}, ALL_NATIVE_FEATURES)
  await assert.rejects(desktop.startMicrophoneCapture({ onBlock: () => undefined }), (error) => error.reason === 'unsupported')
})

test('blocks arrive with their level; samples on demand; device change; stop releases', async () => {
  resetAll()
  installManualScheduler()
  const native = micNative('granted')
  const blocks = []
  const devices = []
  const capture = await desktop.startMicrophoneCapture({ blockMs: 10, onBlock: (block) => blocks.push(block), onDeviceChange: (device) => devices.push(device) })
  assert.deepEqual(native.called('microphone_capture_start')[0], ['microphone_capture_start', { block_ms: 10, voice_processing: false }])
  assert.equal(native.called('microphone_request').length, 0)
  assert.deepEqual(capture.device, { name: 'MacBook Pro Microphone', sampleRate: 48000, channels: 1, blockFrames: 960 })
  assert.equal(capture.running, true)
  assert.equal(isHeldAwake(), true, 'held awake while capturing')
  const frames = packedPairs([0.5, -0.25, 0])
  native.emit('microphone_block', 1, { frames, sample_rate: 48000, frame_count: 3, rms: 0.32, peak: 0.5 })
  native.emit('microphone_block', 99, { frames, sample_rate: 48000, frame_count: 3, rms: 0, peak: 0 }) // another session
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].frames, frames, 'the packed frames as they came: no copy')
  assert.deepEqual(blocks[0].level, { rms: 0.32, peak: 0.5 })
  assert.deepEqual([...blocks[0].samples()], [0.5, -0.25, 0])
  native.emit('microphone_capture_event', 1, { event: 'device-changed', device: 'USB Mic', sample_rate: 44100, channels: 2, block_frames: 441 })
  assert.equal(devices[0].name, 'USB Mic')
  assert.equal(capture.device.sampleRate, 44100)
  capture.stop()
  capture.stop()
  assert.equal(native.called('microphone_capture_stop').length, 1)
  assert.equal(capture.running, false)
  assert.equal(isHeldAwake(), false, 'the hold ends with the capture')
  native.emit('microphone_block', 1, { frames, sample_rate: 48000, frame_count: 3, rms: 0, peak: 0 })
  assert.equal(blocks.length, 1, 'nothing after stop')
})

test('a lost device ends the capture with device-lost; a new start replaces the running one', async () => {
  resetAll()
  installManualScheduler()
  const native = micNative('granted')
  const errors = []
  const first = await desktop.startMicrophoneCapture({ onBlock: () => undefined, onError: (error) => errors.push(error) })
  native.emit('microphone_capture_event', 1, { event: 'device-lost', ok: false, error: 'no-device' })
  assert.equal(errors[0].reason, 'device-lost')
  assert.equal(first.running, false)
  assert.equal(isHeldAwake(), false)
  const second = await desktop.startMicrophoneCapture({ onBlock: () => undefined })
  const third = await desktop.startMicrophoneCapture({ onBlock: () => undefined })
  assert.equal(second.running, false, 'the running capture was stopped by the new start')
  assert.equal(third.running, true)
  third.stop()
  const failing = micNative('granted', { microphone_capture_start: () => ({ ok: false, error: 'no-device' }) })
  await assert.rejects(desktop.startMicrophoneCapture({ onBlock: () => undefined }), (error) => error.reason === 'no-device')
  assert.equal(failing.called('microphone_capture_start').length, 1)
  assert.equal(isHeldAwake(), false)
})
