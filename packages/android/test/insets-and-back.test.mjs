import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { device, engine, install, installNative, reset } from './helpers.mjs'

const PHONE = { statusBar: 132, navigationBar: 63, safeTop: 132, safeBottom: 63, cutoutTop: 100, keyboard: 0, keyboardVisible: false }
const subscriptions = []

beforeEach(() => {
  for (const subscription of subscriptions.splice(0)) subscription.disconnect()
  reset()
})

function frame() {
  engine().tree.process_frame.emit()
}

test('insets are in Control units', () => {
  const native = installNative()
  native.insets = PHONE
  install()
  engine().tree.root.scale = 3
  const insets = device.readInsets()
  assert.equal(insets.statusBar, 44)
  assert.equal(insets.navigationBar, 21)
  assert.deepEqual(insets.safeArea, { top: 44, right: 0, bottom: 21, left: 0 })
  // A letterboxed viewport starts below the first 30 pixels.
  engine().tree.root.margin = 30
  assert.equal(device.readInsets().statusBar, 34)
  assert.equal(device.readInsets().navigationBar, 11)
})

test('follows the keyboard in every frame until it has arrived', () => {
  const native = installNative()
  native.insets = PHONE
  install()
  const heights = []
  subscriptions.push(device.onInsetsChange(({ keyboard }) => heights.push([keyboard.height, keyboard.animating, keyboard.targetHeight])))
  frame()
  assert.deepEqual(heights, [])
  native.insets = { ...PHONE, keyboard: 883, keyboardVisible: true }
  native.push({ type: 'insets' })
  for (const height of [200, 600, 883]) {
    engine().keyboard = height
    frame()
  }
  assert.deepEqual(heights, [[0, true, 883], [200, true, 883], [600, true, 883], [883, false, 883]])
  assert.equal(engine().tree.process_frame.listeners.length, 0)
  subscriptions.pop().disconnect()
  native.push({ type: 'insets' })
  assert.equal(engine().tree.root.size_changed.listeners.length, 0)
})

test('a keyboard that never arrives does not keep the frame loop', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  const native = installNative()
  native.insets = PHONE
  install()
  let last
  subscriptions.push(device.onInsetsChange((insets) => (last = insets)))
  native.insets = { ...PHONE, keyboard: 500, keyboardVisible: true }
  native.push({ type: 'insets' })
  engine().keyboard = 437
  frame()
  assert.equal(last.keyboard.animating, true)
  t.mock.timers.setTime(1_001_500)
  frame()
  assert.deepEqual(last.keyboard, { height: 437, visible: true, animating: false, targetHeight: 437 })
  assert.equal(engine().tree.process_frame.listeners.length, 0)
})

test('sets the system bars', () => {
  const native = installNative()
  install()
  assert.equal(device.setSystemBars({ style: 'dark' }), true)
  device.setSystemBars({ style: 'light', navigationBar: false })
  assert.deepEqual(native.named('setSystemBars'), [['dark', true], ['light', false]])
})

test('asks the last back handler first and leaves the app when none takes it', () => {
  const native = installNative()
  install()
  const log = []
  let dialogOpen = true
  const page = device.onBack(() => (log.push('page'), false))
  const dialog = device.onBack(() => (log.push('dialog'), dialogOpen))
  assert.deepEqual(native.named('setBackEnabled'), [[true]])
  native.push({ type: 'back', phase: 'back' })
  assert.deepEqual(log, ['dialog'])
  dialogOpen = false
  native.push({ type: 'back', phase: 'back' })
  assert.deepEqual(log, ['dialog', 'dialog', 'page'])
  assert.equal(native.named('leaveApp').length, 1)
  dialog.disconnect()
  dialog.disconnect()
  page.disconnect()
  assert.deepEqual(native.named('setBackEnabled'), [[true], [false]])
})

test('reports the gesture to the handler on top and always ends it', () => {
  const native = installNative()
  install()
  const log = []
  subscriptions.push(
    device.onBack(() => true),
    device.onBack(() => (log.push('back'), false), {
      onProgress: ({ progress, edge }) => log.push([progress, edge]),
      onCancel: () => log.push('cancel'),
    }),
  )
  native.push({ type: 'back-progress', phase: 'progress', progress: 0.25, edge: 'right' }, { type: 'back', phase: 'cancel' })
  // The handler above does not take the action, so its preview ends too.
  native.push({ type: 'back-progress', phase: 'progress', progress: 0.5, edge: 'left' }, { type: 'back', phase: 'back' })
  assert.deepEqual(log, [[0.25, 'right'], 'cancel', [0.5, 'left'], 'back', 'cancel'])
})

test('without the add-on, back comes from the window event', () => {
  install()
  let count = 0
  subscriptions.push(device.onBack(() => (count++, true)))
  engine().windowEvents.handler(5)
  assert.equal(count, 1)
})
