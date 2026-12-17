import assert from 'node:assert/strict'
import test from 'node:test'
import { ALL_NATIVE_FEATURES, godot, installManualScheduler, installNative, resetAll } from './helpers.mjs'

const desktop = await import('../dist/index.js')
const { isHeldAwake } = await import('../dist/utils/wake.js')

const FEATURES = [...ALL_NATIVE_FEATURES, 'microphone-capture']
// A PackedVector2Array stand-in: the runtime's one-copy read.
const packedPairs = (mono) => ({ toFloat32Array: () => Float32Array.from(mono.flatMap((sample) => [sample, sample])) })
const block = (frames, extra = {}) => ({ kind: 'block', frames, sample_rate: 48000, frame_count: 3, rms: 0.32, peak: 0.5, dropped_before: 0, ...extra })

const DEVICE = { device: 'MacBook Pro Microphone', sample_rate: 48000, channels: 1, block_frames: 960 }

// The add-on: the start returns at once and answers with
// microphone_capture_started on a later turn (unless `answer` is false: the
// test answers itself); items wait until the app drains them after a wake-up.
function micNative(status, extra = {}, { answer = true } = {}) {
  let session = 0
  const queue = { items: [], dropped: 0 }
  const native = installNative(
    {
      microphone_status: () => status,
      microphone_request: () => ({ ok: true, status, pending: true }),
      microphone_capture_start: () => {
        const id = ++session
        if (answer) queueMicrotask(() => native.emit('microphone_capture_started', id, { ok: true, ...DEVICE }))
        return { ok: true, session: id, pending: true, queue_blocks: 50 }
      },
      microphone_capture_stop: () => true,
      microphone_capture_drain: (id) => ({ ok: true, session: id, items: queue.items.splice(0), dropped: queue.dropped }),
      ...extra,
    },
    FEATURES,
  )
  native.micQueue = queue
  return native
}

// A promise's state without waiting for it.
async function stateOf(promise) {
  const pending = Symbol('pending')
  const result = await Promise.race([promise.then(() => 'resolved', () => 'rejected'), new Promise((resolve) => setImmediate(() => resolve(pending)))])
  return result === pending ? 'pending' : result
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
  // An add-on with the feature but without the wake-up or the start signal is too old.
  installNative({ microphone_status: () => 'granted', microphone_capture_ready: undefined }, FEATURES)
  await assert.rejects(desktop.startMicrophoneCapture({ onBlock: () => undefined }), (error) => error.reason === 'unsupported')
  installNative({ microphone_status: () => 'granted', microphone_capture_started: undefined }, FEATURES)
  await assert.rejects(desktop.startMicrophoneCapture({ onBlock: () => undefined }), (error) => error.reason === 'unsupported')
})

test('the start settles on the answer of the add-on; an error answer rejects with its reason', async () => {
  resetAll()
  installManualScheduler()
  const native = micNative('granted', {}, { answer: false })
  const starting = desktop.startMicrophoneCapture({ onBlock: () => undefined })
  assert.equal(await stateOf(starting), 'pending', 'no answer yet: the device is still opening')
  assert.equal(native.called('microphone_capture_start').length, 1)
  native.emit('microphone_capture_started', 1, { ok: true, ...DEVICE })
  const capture = await starting
  assert.equal(capture.running, true)
  assert.equal(capture.device.name, 'MacBook Pro Microphone')
  capture.stop()
  const failing = desktop.startMicrophoneCapture({ onBlock: () => undefined })
  native.emit('microphone_capture_started', 2, { ok: false, error: 'no-device' })
  await assert.rejects(failing, (error) => error.reason === 'no-device')
  assert.equal(isHeldAwake(), false)
  assert.equal(native.listeners('microphone_capture_started'), 0)
  assert.equal(native.listeners('microphone_capture_ready'), 0)
})

test('a second start during a start gives one capture; the first rejects with superseded', async () => {
  resetAll()
  installManualScheduler()
  const native = micNative('granted', {}, { answer: false })
  const first = desktop.startMicrophoneCapture({ onBlock: () => undefined })
  const second = desktop.startMicrophoneCapture({ onBlock: () => undefined })
  assert.equal(await stateOf(first), 'rejected', 'the first start settles at once')
  await assert.rejects(first, (error) => error.reason === 'superseded')
  assert.equal(native.called('microphone_capture_stop').length, 1, 'the first one is closed, also while it opens')
  // The add-on answers the first with "stopped", then opens the second.
  native.emit('microphone_capture_started', 1, { ok: false, error: 'stopped' })
  native.emit('microphone_capture_started', 2, { ok: true, ...DEVICE })
  const capture = await second
  assert.equal(capture.running, true)
  assert.equal(native.listeners('microphone_capture_started'), 1, 'one start is listening: the second')
  assert.equal(native.listeners('microphone_capture_ready'), 1, 'one capture reads blocks')
  capture.stop()
  assert.equal(native.listeners('microphone_capture_ready'), 0)
  assert.equal(isHeldAwake(), false)
})

test('a start the add-on never answers rejects with timeout and closes the device', async () => {
  resetAll()
  const clock = installManualScheduler()
  const native = micNative('granted', {}, { answer: false })
  const starting = desktop.startMicrophoneCapture({ onBlock: () => undefined, startTimeoutMs: 3000 })
  clock.tick(2999)
  assert.equal(await stateOf(starting), 'pending')
  clock.tick(1)
  assert.equal(await stateOf(starting), 'rejected', 'the start settles at its timeout')
  await assert.rejects(starting, (error) => error.reason === 'timeout')
  assert.equal(native.called('microphone_capture_stop').length, 1, 'closed even if the device opens later')
  assert.equal(isHeldAwake(), false)
  // A late answer changes nothing.
  native.emit('microphone_capture_started', 1, { ok: true, ...DEVICE })
  assert.equal(native.listeners('microphone_capture_started'), 0)
  assert.equal(native.listeners('microphone_capture_ready'), 0)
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
  const failing = micNative('granted', {}, { answer: false })
  const failed = desktop.startMicrophoneCapture({ onBlock: () => undefined })
  failing.emit('microphone_capture_started', 1, { ok: false, error: 'start-failed', code: 0, exception: 'com.apple.coreaudio.avfaudio' })
  await assert.rejects(failed, (error) => error.reason === 'start-failed' && /avfaudio/.test(error.message))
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
