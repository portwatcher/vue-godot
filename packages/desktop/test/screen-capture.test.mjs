import assert from 'node:assert/strict'
import test from 'node:test'
import { ALL_NATIVE_FEATURES, installManualScheduler, installNative, resetAll, state } from './helpers.mjs'

const desktop = await import('../dist/index.js')

const FEATURES = [...ALL_NATIVE_FEATURES, 'screen-capture', 'screen-state']
const packed = (bytes) => ({ to_array_buffer: () => new Uint8Array(bytes).buffer })

/** A fake add-on that answers each picture request on the next timer tick. */
function captureNative(answer, features = FEATURES) {
  let next = 0
  const requests = []
  const native = installNative(
    {
      screen_capture_async: (options) => {
        const id = ++next
        requests.push(options)
        setTimeout(() => native.emit('screen_capture_result', id, answer(options, id)), 0)
        return id
      },
    },
    features,
  )
  return { native, requests }
}

const picture = (options, extra = {}) => ({
  ok: true,
  width: 557,
  height: 360,
  format: options.format,
  data: packed([0xff, 0xd8, 0xff, 0xd9]),
  luma: packed(new Array(144).fill(100)),
  columns: 16,
  rows: 9,
  change: -1,
  skipped: false,
  display: 1,
  capture_ms: 21,
  process_ms: 4,
  total_ms: 26,
  ...extra,
})

test('permission: read without a prompt, asked only on request; unsupported without the add-on', () => {
  resetAll()
  const native = installNative({}, FEATURES)
  assert.deepEqual(desktop.getScreenCapturePermission(), { state: 'not-granted', requestedThisRun: false, restartMayBeNeeded: false })
  assert.equal(native.called('screen_capture_request').length, 0, 'reading never asks')
  assert.deepEqual(desktop.requestScreenCapturePermission(), { state: 'not-granted', requestedThisRun: true, restartMayBeNeeded: true })
  assert.equal(native.called('screen_capture_request').length, 1)
  installNative({ screen_capture_status: () => ({ ok: true, supported: true, granted: true, requested: false }) }, FEATURES)
  assert.equal(desktop.getScreenCapturePermission().state, 'granted')
  installNative({}, ALL_NATIVE_FEATURES)
  assert.equal(desktop.getScreenCapturePermission().state, 'unsupported')
  assert.equal(desktop.requestScreenCapturePermission().state, 'unsupported')
})

test('one picture: options go to the add-on, bytes and the grid come back', async () => {
  resetAll()
  installManualScheduler()
  const { requests } = captureNative((options) => picture(options))
  const window = { handle: 4242 }
  const capture = await desktop.captureScreen({ window, quality: 0.6 })
  assert.deepEqual(requests[0], {
    window: 4242,
    screen: -1,
    max_width: 640,
    max_height: 360,
    format: 'jpeg',
    quality: 0.6,
    columns: 16,
    rows: 9,
    previous: [],
    previous_display: 0,
    skip_below: -1,
    include_own_windows: false,
  })
  assert.equal(capture.width, 557)
  assert.deepEqual([...capture.data], [0xff, 0xd8, 0xff, 0xd9])
  assert.equal(capture.luma.values.length, 144)
  assert.equal(capture.change, null)
  assert.equal(capture.skipped, false)
  assert.deepEqual(capture.timings, { captureMs: 21, processMs: 4, totalMs: 26 })
})

test('unchanged screen: the previous grid goes along, a skipped picture has no data', async () => {
  resetAll()
  installManualScheduler()
  const { requests } = captureNative((options) => picture(options, { change: 0.5, skipped: true, data: packed([]) }))
  const previous = { columns: 16, rows: 9, values: new Uint8Array(144).fill(100) }
  const capture = await desktop.captureScreen({ previous, skipIfUnchangedBelow: 2 })
  assert.equal(requests[0].previous.length, 144)
  assert.equal(requests[0].skip_below, 2)
  assert.equal(capture.skipped, true)
  assert.equal(capture.data, null)
  assert.equal(capture.change, 0.5)
  assert.equal(capture.format, 'none')
})

test('failures: not granted (no prompt), unsupported, a timeout', async () => {
  resetAll()
  const clock = installManualScheduler()
  captureNative(() => ({ ok: false, error: 'not-granted', code: 0 }))
  await assert.rejects(desktop.captureScreen(), (error) => desktop.isScreenCaptureError(error) && error.reason === 'not-granted' && error.code === 'permission-denied')
  installNative({}, ALL_NATIVE_FEATURES)
  await assert.rejects(desktop.captureScreen(), (error) => error.reason === 'unsupported')
  installNative({ screen_capture_async: () => 7 }, FEATURES) // never answers
  const pending = desktop.captureScreen({ timeoutMs: 1000 })
  clock.tick(1000)
  await assert.rejects(pending, (error) => error.reason === 'timeout')
})

test('watchScreen: one picture at a time, unchanged ones not delivered, stop releases', async () => {
  resetAll()
  const clock = installManualScheduler()
  let change = -1
  const { native, requests } = captureNative((options) =>
    picture(options, { change, skipped: change >= 0 && change < options.skip_below }),
  )
  const pictures = []
  const watch = desktop.watchScreen({ periodMs: 5000, onPicture: (capture) => pictures.push(capture) })
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
  await settle()
  assert.equal(pictures.length, 1, 'first picture at once')
  assert.equal(requests.length, 1)
  change = 0.4 // nothing moved
  clock.tick(4999)
  assert.equal(requests.length, 1, 'not before the period')
  clock.tick(1)
  await settle()
  assert.equal(requests.length, 2)
  assert.equal(requests[1].previous.length, 144, 'the previous grid goes along')
  assert.equal(requests[1].skip_below, 2)
  assert.equal(pictures.length, 1, 'skipped: not delivered')
  change = 30
  clock.tick(5000)
  await settle()
  assert.equal(pictures.length, 2)
  assert.equal(watch.last, pictures[1])
  clock.tick(5000) // a picture is in progress …
  watch.stop()
  await settle()
  assert.equal(pictures.length, 2, '… and dropped after stop')
  assert.equal(watch.running, false)
  assert.equal(native.called('screen_capture_release').length, 1)
  clock.tick(20000)
  await settle()
  assert.equal(requests.length, 4, 'no picture after stop')
})

test('watchScreen stops on not-granted and reports it', async () => {
  resetAll()
  const clock = installManualScheduler()
  const errors = []
  const { requests } = captureNative(() => ({ ok: false, error: 'not-granted', code: 0 }))
  const watch = desktop.watchScreen({ periodMs: 1000, onPicture: () => undefined, onError: (error) => errors.push(error) })
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(errors.length, 1)
  assert.equal(errors[0].reason, 'not-granted')
  assert.equal(watch.running, false)
  clock.tick(10_000)
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(requests.length, 1, 'no request after the watch stopped')
})

test('watchScreen compares with the last delivered picture: a slow change is delivered once it adds up', async () => {
  resetAll()
  const clock = installManualScheduler()
  // Each picture is one step brighter; the fake add-on compares as the real one does.
  let brightness = 100
  const { requests } = captureNative((options) => {
    const value = brightness++
    const previous = options.previous
    const change = previous.length ? Math.abs(value - previous[0]) : -1
    return picture(options, { luma: packed(new Array(144).fill(value)), change, skipped: change >= 0 && change < options.skip_below })
  })
  const delivered = []
  const watch = desktop.watchScreen({ periodMs: 1000, onPicture: (capture) => delivered.push(capture.luma.values[0]) })
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
  await settle()
  for (let i = 0; i < 4; i++) {
    clock.tick(1000)
    await settle()
  }
  watch.stop()
  assert.equal(requests.length, 5)
  // 100 delivered; 101 is 1 away (skipped); 102 is 2 away from 100, the last delivered: delivered.
  assert.deepEqual(delivered, [100, 102, 104])
})

test('an exception in onPicture goes to onError and the watch keeps going', async () => {
  resetAll()
  const clock = installManualScheduler()
  let shot = 0
  const { requests } = captureNative((options) => picture(options, { luma: packed(new Array(144).fill(shot++ * 50)) }))
  const errors = []
  const watch = desktop.watchScreen({
    periodMs: 1000,
    onPicture: () => {
      throw new Error('client bug')
    },
    onError: (error) => errors.push(error.message),
  })
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
  await settle()
  clock.tick(1000)
  await settle()
  assert.deepEqual(errors, ['client bug', 'client bug'])
  assert.equal(requests.length, 2, 'the next picture still came')
  assert.equal(watch.running, true)
  watch.stop()
})

test('screen state: read without polling, events on change; no state without the add-on', () => {
  resetAll()
  const native = installNative({}, FEATURES)
  assert.deepEqual(desktop.getScreenState(), {
    supported: true,
    locked: false,
    screensaver: false,
    displaysAsleep: false,
    sessionActive: true,
    systemSleeping: false,
    visible: true,
  })
  const seen = []
  const stop = desktop.onScreenStateChange((state) => seen.push(state))
  native.emit('screen_state_changed', { locked: true, screensaver: false, displays_asleep: false, session_active: true, system_sleeping: false })
  assert.equal(seen[0].locked, true)
  assert.equal(seen[0].visible, false)
  stop()
  native.emit('screen_state_changed', { locked: false, session_active: true })
  assert.equal(seen.length, 1)
  installNative({}, ALL_NATIVE_FEATURES)
  assert.equal(desktop.getScreenState().supported, false)
  assert.equal(desktop.getScreenState().visible, true)
})

test('capture refuses a hidden screen; the watch waits for the screen without a timer', async () => {
  resetAll()
  const clock = installManualScheduler()
  let locked = true
  const native = installNative(
    {
      get_screen_state: () => ({ ok: true, locked, screensaver: false, displays_asleep: false, session_active: true, system_sleeping: false }),
      screen_capture_async: (options) => {
        const id = 1 + native.called('screen_capture_async').length
        setTimeout(() => native.emit('screen_capture_result', id, picture(options, { display: 2 })), 0)
        return id
      },
    },
    FEATURES,
  )
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
  const pictures = []
  const watch = desktop.watchScreen({ periodMs: 5000, onPicture: (capture) => pictures.push(capture) })
  await settle()
  assert.equal(native.called('screen_capture_async').length, 0, 'locked: no picture')
  assert.equal(clock.timerCount(), 0, 'no timer while waiting for the screen')
  locked = false
  native.emit('screen_state_changed', { locked: false, screensaver: false, displays_asleep: false, session_active: true, system_sleeping: false })
  await settle()
  assert.equal(pictures.length, 1, 'the picture comes when the screen is back')
  assert.equal(pictures[0].luma.display, 2)
  clock.tick(5000)
  await settle()
  const second = native.called('screen_capture_async')[1][1]
  assert.equal(second.previous_display, 2, 'the grid says which display it came from')
  watch.stop()
  // The add-on itself refuses while the screen shows nothing.
  captureNative(() => ({ ok: false, error: 'screen-unavailable', code: 0 }))
  await assert.rejects(desktop.captureScreen(), (error) => error.reason === 'screen-unavailable')
})
