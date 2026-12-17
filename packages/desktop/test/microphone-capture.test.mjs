import assert from 'node:assert/strict'
import test from 'node:test'
import { ALL_NATIVE_FEATURES, godot, installManualScheduler, installNative, resetAll } from './helpers.mjs'

const desktop = await import('../dist/index.js')
const { isHeldAwake } = await import('../dist/utils/wake.js')

const FEATURES = [...ALL_NATIVE_FEATURES, 'microphone-capture']
// A PackedVector2Array stand-in: the runtime's one-copy read.
const packedPairs = (mono) => ({ toFloat32Array: () => Float32Array.from(mono.flatMap((sample) => [sample, sample])) })
const block = (frames, extra = {}) => ({ kind: 'block', frames, sample_rate: 48000, frame_count: 3, rms: 0.32, peak: 0.5, dropped_before: 0, ...extra })

// The add-on's queue: items wait until the app drains them after a wake-up.
function micNative(status, extra = {}) {
  let session = 0
  const queue = { items: [], dropped: 0 }
  const native = installNative(
    {
      microphone_status: () => status,
      microphone_request: () => ({ ok: true, status, pending: true }),
      microphone_capture_start: () => ({ ok: true, session: ++session, device: 'MacBook Pro Microphone', sample_rate: 48000, channels: 1, block_frames: 960 }),
      microphone_capture_stop: () => true,
      microphone_capture_drain: (id) => ({ ok: true, session: id, items: queue.items.splice(0), dropped: queue.dropped }),
      ...extra,
    },
    FEATURES,
  )
  native.micQueue = queue
  return native
}

test('the capture never asks for the permission; undecided or refused, the device stays closed', async () => {
  resetAll()
  installManualScheduler()
  const undecided = micNative('prompt')
  await assert.rejects(desktop.startMicrophoneCapture({ onBlock: () => undefined }), (error) => {
    assert.ok(desktop.isMicrophoneCaptureError(error))
    assert.equal(error.reason, 'not-determined')
    assert.equal(error.code, 'permission-denied')
    return true
  })
  assert.equal(undecided.called('microphone_request').length, 0, 'no prompt from the capture: the app asks after a user action')
  assert.equal(undecided.called('microphone_capture_start').length, 0, 'the device was never opened')
  const denied = micNative('denied')
  await assert.rejects(desktop.startMicrophoneCapture({ onBlock: () => undefined }), (error) => error.reason === 'not-granted')
  assert.equal(denied.called('microphone_request').length, 0)
  assert.equal(denied.called('microphone_capture_start').length, 0)
  // Reset between this check and the add-on's own: still "never asked".
  micNative('granted', { microphone_capture_start: () => ({ ok: false, error: 'not-granted', status: 'prompt' }) })
  await assert.rejects(desktop.startMicrophoneCapture({ onBlock: () => undefined }), (error) => error.reason === 'not-determined')
  installNative({}, ALL_NATIVE_FEATURES)
  await assert.rejects(desktop.startMicrophoneCapture({ onBlock: () => undefined }), (error) => error.reason === 'unsupported')
  // An add-on with the feature but without the wake-up signal is too old.
  installNative({ microphone_status: () => 'granted', microphone_capture_ready: undefined }, FEATURES)
  await assert.rejects(desktop.startMicrophoneCapture({ onBlock: () => undefined }), (error) => error.reason === 'unsupported')
})

test('one wake-up reads blocks and events in order; drops are counted; stop releases', async () => {
  resetAll()
  installManualScheduler()
  const native = micNative('granted')
  const seen = []
  const blocks = []
  const capture = await desktop.startMicrophoneCapture({
    blockMs: 10,
    onBlock: (value) => {
      blocks.push(value)
      seen.push(`block ${value.sampleRate}`)
    },
    onDeviceChange: (device) => seen.push(`device ${device.name}`),
  })
  assert.deepEqual(native.called('microphone_capture_start')[0], [
    'microphone_capture_start',
    { block_ms: 10, max_queue_ms: 1000, voice_processing: false },
  ])
  assert.deepEqual(capture.device, { name: 'MacBook Pro Microphone', sampleRate: 48000, channels: 1, blockFrames: 960 })
  assert.equal(capture.running, true)
  assert.equal(isHeldAwake(), true, 'held awake while capturing')
  const frames = packedPairs([0.5, -0.25, 0])
  native.micQueue.items.push(
    block(frames),
    { kind: 'event', event: 'device-changed', ok: true, device: 'USB Mic', sample_rate: 44100, channels: 2, block_frames: 441 },
    block(frames, { sample_rate: 44100, dropped_before: 3 }),
  )
  native.micQueue.dropped = 3
  assert.equal(blocks.length, 0, 'nothing before the wake-up')
  native.emit('microphone_capture_ready', 1)
  assert.deepEqual(seen, ['block 48000', 'device USB Mic', 'block 44100'], 'the device change between its blocks')
  assert.equal(blocks[0].frames, frames, 'the packed frames as they came: no copy')
  assert.deepEqual(blocks[0].level, { rms: 0.32, peak: 0.5 })
  assert.deepEqual([...blocks[0].samples()], [0.5, -0.25, 0])
  assert.equal(blocks[1].droppedBefore, 3)
  assert.equal(capture.droppedBlocks, 3)
  assert.equal(capture.device.sampleRate, 44100)
  assert.deepEqual(native.called('microphone_capture_drain').at(-1), ['microphone_capture_drain', 1])
  capture.stop()
  capture.stop()
  assert.equal(native.called('microphone_capture_stop').length, 1)
  assert.equal(capture.running, false)
  assert.equal(isHeldAwake(), false, 'the hold ends with the capture')
  assert.equal(native.listeners('microphone_capture_ready'), 0)
  native.micQueue.items.push(block(frames))
  native.emit('microphone_capture_ready', 1)
  assert.equal(blocks.length, 2, 'nothing after stop')
})

test('device-lost ends the capture after the blocks before it; a new start replaces the running one', async () => {
  resetAll()
  installManualScheduler()
  const native = micNative('granted')
  const errors = []
  let count = 0
  const first = await desktop.startMicrophoneCapture({ onBlock: () => count++, onError: (error) => errors.push(error) })
  native.micQueue.items.push(block(packedPairs([0, 0, 0])), { kind: 'event', event: 'device-lost', ok: false, error: 'no-device' }, block(packedPairs([0, 0, 0])))
  native.emit('microphone_capture_ready', 1)
  assert.equal(count, 1, 'the block before the end, nothing after it')
  assert.equal(errors[0].reason, 'device-lost')
  assert.equal(first.running, false)
  assert.equal(isHeldAwake(), false)
  assert.equal(native.called('microphone_capture_stop').length, 0, 'the add-on ended the session itself')
  const second = await desktop.startMicrophoneCapture({ onBlock: () => undefined })
  const third = await desktop.startMicrophoneCapture({ onBlock: () => undefined, onError: (error) => errors.push(error) })
  assert.equal(second.running, false, 'the running capture was stopped by the new start')
  assert.equal(third.running, true)
  native.micQueue.items.push({ kind: 'event', event: 'error', ok: false, error: 'unsupported-format' })
  native.emit('microphone_capture_ready', 3)
  assert.equal(errors[1].reason, 'unsupported-format')
  const failing = micNative('granted', { microphone_capture_start: () => ({ ok: false, error: 'start-failed', code: 0, exception: 'com.apple.coreaudio.avfaudio' }) })
  await assert.rejects(desktop.startMicrophoneCapture({ onBlock: () => undefined }), (error) => error.reason === 'start-failed' && /avfaudio/.test(error.message))
  assert.equal(failing.called('microphone_capture_start').length, 1)
  assert.equal(isHeldAwake(), false)
})

test('samples() reads point by point when the runtime has no one-copy path', async () => {
  // Only size() and get(i), as an older godot-js-runtime gives a PackedVector2Array.
  const points = [0.5, -0.25, 0.125].map((sample) => ({ x: sample, y: sample }))
  const frames = { size: () => points.length, get: (index) => points[index] }
  const read = desktop.readMicrophoneBlock({ frames, sample_rate: 16000, frame_count: 3, rms: 0.3, peak: 0.5, dropped_before: 0 })
  assert.deepEqual([...read.samples()], [0.5, -0.25, 0.125])
})

test('a callback that throws does not stop the reading of the other blocks', async () => {
  resetAll()
  installManualScheduler()
  const native = micNative('granted')
  const errorLog = console.error
  console.error = () => undefined
  try {
    let count = 0
    const capture = await desktop.startMicrophoneCapture({
      onBlock: () => {
        count++
        throw new Error('app bug')
      },
    })
    native.micQueue.items.push(block(packedPairs([0, 0, 0])), block(packedPairs([0, 0, 0])))
    native.emit('microphone_capture_ready', 1)
    assert.equal(count, 2)
    capture.stop()
  } finally {
    console.error = errorLog
  }
})

test('when connecting fails after the add-on opened the device, it is closed again and nothing is held', async () => {
  resetAll()
  installManualScheduler()
  class BrokenSignal extends godot.FakeSignal {
    connect() {
      throw new Error('connect failed')
    }
  }
  const native = micNative('granted', { microphone_capture_ready: new BrokenSignal() })
  await assert.rejects(desktop.startMicrophoneCapture({ onBlock: () => undefined }), /connect failed/)
  assert.equal(native.called('microphone_capture_start').length, 1)
  assert.equal(native.called('microphone_capture_stop').length, 1, 'the device was closed again')
  assert.equal(isHeldAwake(), false, 'no hold left')
  // Nothing of the failed start is left as the running capture: the next
  // start stops nothing before it opens the device.
  const next = micNative('granted')
  const capture = await desktop.startMicrophoneCapture({ onBlock: () => undefined })
  assert.equal(next.called('microphone_capture_stop').length, 0, 'no leftover capture was stopped')
  assert.equal(capture.running, true)
  capture.stop()
})
