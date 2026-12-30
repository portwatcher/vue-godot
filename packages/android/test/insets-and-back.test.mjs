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

// Godot sets its height only while the keyboard is visible or moves. The keyboard of another app can be
// open when the app starts and go without an animation in this window: Godot then keeps the old height.
test('a keyboard that was open at the start and is gone takes no space', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  const native = installNative()
  native.insets = PHONE
  install()
  engine().keyboard = 883
  // A new app has seen no other keyboard; the tests before this one have.
  device.readInsets()
  t.mock.timers.tick(1_500)
  const nothing = { height: 0, visible: false, animating: false, targetHeight: 0 }
  assert.deepEqual(device.readInsets().keyboard, nothing)
  let calls = 0
  subscriptions.push(device.onInsetsChange(() => calls++))
  frame()
  assert.equal(calls, 0)
  assert.equal(engine().tree.process_frame.listeners.length, 0)
})

test('a keyboard that goes without an animation gives its space back', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  const native = installNative()
  native.insets = { ...PHONE, keyboard: 883, keyboardVisible: true }
  install()
  engine().keyboard = 883
  let last
  subscriptions.push(device.onInsetsChange((insets) => (last = insets)))
  assert.equal(device.readInsets().keyboard.height, 883)
  native.insets = PHONE
  native.push({ type: 'insets' })
  frame()
  assert.equal(last.keyboard.animating, true)
  t.mock.timers.setTime(1_001_500)
  frame()
  assert.deepEqual(last.keyboard, { height: 0, visible: false, animating: false, targetHeight: 0 })
  assert.equal(engine().tree.process_frame.listeners.length, 0)
})

test('a new density of the screen calls the handler when the pixels stay the same', () => {
  const native = installNative()
  native.insets = PHONE
  install()
  let calls = 0
  subscriptions.push(device.onInsetsChange(() => calls++))
  const second = () => {
    const [timer] = engine().tree.timers.splice(0)
    assert.equal(timer.seconds, 1)
    timer.timeout.emit()
  }
  second()
  assert.equal(calls, 0)
  engine().dpi = 480
  second()
  second()
  assert.equal(calls, 1)
  subscriptions.pop().disconnect()
  engine().dpi = 420
  assert.equal(engine().tree.timers[0].timeout.listeners.length, 0)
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

test('without the add-on, back comes from the root window, and Godot does not quit at it', () => {
  install()
  let count = 0
  const { root } = engine().tree
  const back = device.onBack(() => (count++, true))
  assert.equal(engine().tree.quit_on_go_back, false)
  root.go_back_requested.emit()
  assert.equal(count, 1)
  back.disconnect()
  root.go_back_requested.emit()
  assert.equal(count, 1)
  assert.equal(engine().tree.quit_on_go_back, true)
})

// Before Android 13, and without the predictive back option also after it, the view of Godot takes the
// key of the back button. The dispatcher of the activity never hears of it; the root window sends its signal.
const KEY_BACK = 4194376

function listenForBack() {
  const native = installNative()
  install()
  const presses = []
  subscriptions.push(device.onBack(() => (presses.push('back'), true)))
  return {
    presses,
    adapter: () => native.push({ type: 'back', phase: 'back' }),
    signal: () => engine().tree.root.go_back_requested.emit(),
  }
}

test('takes a back key that only Godot gets', () => {
  const { presses, signal } = listenForBack()
  signal()
  assert.equal(presses.length, 1)
})

test('takes a back action that only the add-on gets', () => {
  const { presses, adapter } = listenForBack()
  adapter()
  adapter()
  assert.equal(presses.length, 2)
})

test('counts a press once when it comes both ways', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  const { presses, adapter, signal } = listenForBack()
  signal()
  adapter()
  assert.equal(presses.length, 1)
  adapter()
  signal()
  assert.equal(presses.length, 2)
  // Long after the first one it is another press.
  signal()
  t.mock.timers.tick(5_000)
  adapter()
  assert.equal(presses.length, 4)
})

test('takes quick presses one by one, and a held key once', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  const { presses, signal } = listenForBack()
  const { keys } = engine()
  const press = () => (keys.add(KEY_BACK), signal(), frame())
  const release = () => (keys.delete(KEY_BACK), frame())
  press()
  release()
  t.mock.timers.tick(100)
  press()
  assert.equal(presses.length, 2)
  // The key repeats while it is down.
  for (const wait of [500, 50, 50]) {
    t.mock.timers.tick(wait)
    signal()
    frame()
  }
  assert.equal(presses.length, 2)
  release()
  press()
  assert.equal(presses.length, 3)
  // The release got lost: the key must not be dead for good.
  t.mock.timers.tick(3_000)
  frame()
  assert.equal(engine().tree.process_frame.listeners.length, 0)
  signal()
  assert.equal(presses.length, 4)
})

test('a held key counts once when its handler changes the screen', () => {
  installNative()
  install()
  const log = []
  const root = engine().tree.root
  const first = device.onBack(() => {
    log.push('first')
    first.disconnect()
    subscriptions.push(device.onBack(() => (log.push('second'), true)))
    return true
  })
  engine().keys.add(KEY_BACK)
  root.go_back_requested.emit()
  frame()
  root.go_back_requested.emit()
  assert.deepEqual(log, ['first'])
  engine().keys.clear()
  frame()
  root.go_back_requested.emit()
  assert.deepEqual(log, ['first', 'second'])
})

test('stops listening on both ways', () => {
  const { presses, adapter, signal } = listenForBack()
  engine().keys.add(KEY_BACK)
  signal()
  subscriptions.pop().disconnect()
  adapter()
  signal()
  assert.equal(presses.length, 1)
  assert.equal(engine().tree.root.go_back_requested.listeners.length, 0)
  assert.equal(engine().tree.process_frame.listeners.length, 0)
})
