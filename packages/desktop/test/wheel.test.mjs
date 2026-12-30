import assert from 'node:assert/strict'
import test from 'node:test'
import { ALL_NATIVE_FEATURES, godot, installManualScheduler, installNative, resetAll, state } from './helpers.mjs'

const desktop = await import('../dist/index.js')
const model = await import('../dist/window/wheel-model.js')

const none = { shift: false, ctrl: false, alt: false, meta: false }
const sample = (source, dy, phase = 'none', momentumPhase = 'none', position = { x: 10, y: 10 }) => ({
  source,
  delta: { x: 0, y: dy },
  phase,
  momentumPhase,
  position,
  inverted: null,
  modifiers: none,
})
const brief = (events) => events.map((e) => `${e.source}:${e.phase}:${e.momentum ? 'm' : ''}${Number(e.steps.toFixed(3))}`)

test('steps: one wheel line, 32 trackpad points or a 10 % pinch is one step', () => {
  assert.equal(model.sampleSteps({ source: 'wheel', delta: { x: 0, y: -2 } }), -2)
  assert.equal(model.sampleSteps({ source: 'trackpad', delta: { x: 0, y: 16 } }), 0.5)
  assert.ok(Math.abs(model.sampleSteps({ source: 'pinch', delta: { x: 0, y: 0.1 } }) - 1) < 1e-9)
  assert.ok(Math.abs(model.sampleSteps({ source: 'pinch', delta: { x: 0, y: 1 / 1.1 - 1 } }) + 1) < 1e-9)
  assert.equal(model.sampleSteps({ source: 'pinch', delta: { x: 0, y: -1 } }), 0)
  assert.equal(desktop.TRACKPAD_POINTS_PER_STEP, 32)
  assert.equal(desktop.PINCH_FACTOR_PER_STEP, 1.1)
})

test('a wheel without phases: start, change, then end when it goes quiet', () => {
  const gestures = model.createWheelGestures()
  const out = [
    ...gestures.feed(sample('wheel', 1)),
    ...gestures.feed(sample('wheel', 1)),
    ...gestures.feed(sample('wheel', -3)),
  ]
  assert.deepEqual(brief(out), ['wheel:start:1', 'wheel:change:1', 'wheel:change:-3'])
  assert.equal(gestures.open, true)
  assert.equal(gestures.systemEnd, false)
  assert.deepEqual(brief([gestures.quiet()]), ['wheel:end:0'])
  assert.equal(gestures.open, false)
  assert.equal(gestures.quiet(), null)
})

test('a trackpad with phases: the fingers, then the momentum as its own gesture', () => {
  const gestures = model.createWheelGestures()
  const out = [
    ...gestures.feed(sample('trackpad', 0, 'may-begin')),
    ...gestures.feed(sample('trackpad', 8, 'began')),
    ...gestures.feed(sample('trackpad', 24, 'changed')),
    ...gestures.feed(sample('trackpad', 0, 'ended')),
    ...gestures.feed(sample('trackpad', 16, 'none', 'began')),
    ...gestures.feed(sample('trackpad', 8, 'none', 'changed')),
    ...gestures.feed(sample('trackpad', 0, 'none', 'ended')),
  ]
  assert.deepEqual(brief(out), [
    'trackpad:start:0.25',
    'trackpad:change:0.75',
    'trackpad:end:0',
    'trackpad:start:m0.5',
    'trackpad:change:m0.25',
    'trackpad:end:m0',
  ])
  assert.equal(gestures.open, false)
  const quiet = model.createWheelGestures({ ignoreMomentum: true })
  const kept = [
    ...quiet.feed(sample('trackpad', 32, 'began')),
    ...quiet.feed(sample('trackpad', 0, 'ended')),
    ...quiet.feed(sample('trackpad', 16, 'none', 'began')),
    ...quiet.feed(sample('trackpad', 0, 'none', 'ended')),
  ]
  assert.deepEqual(brief(kept), ['trackpad:start:1', 'trackpad:end:0'])
})

test('a new source or a new begin ends the open gesture first; leaving ends it', () => {
  const gestures = model.createWheelGestures()
  const out = [
    ...gestures.feed(sample('wheel', 1)),
    ...gestures.feed(sample('pinch', 0.1, 'began')),
    ...gestures.feed(sample('pinch', 0.1, 'began')),
  ]
  assert.deepEqual(brief(out), ['wheel:start:1', 'wheel:end:0', 'pinch:start:1', 'pinch:end:0', 'pinch:start:1'])
  assert.equal(gestures.systemEnd, true)
  assert.deepEqual(brief([gestures.leave()]), ['pinch:end:0'])
})

function setup(features = ALL_NATIVE_FEATURES) {
  const tree = resetAll()
  const clock = installManualScheduler()
  const native = installNative({}, features)
  state().project['display/window/per_pixel_transparency/allowed'] = true
  state().project['display/window/subwindows/embed_subwindows'] = false
  desktop.resetMainDesktopWindow()
  return { tree, clock, native }
}

test('without the add-on events come from Godot: wheel lines, pan gestures, pinch; only inside the region', () => {
  const { clock, native } = setup()
  const win = desktop.openDesktopWindow({ size: { width: 300, height: 450 } })
  const events = []
  const stop = desktop.onWindowWheel(win, (event) => events.push(event), {
    contains: (point) => point.x < 100,
  })
  assert.equal(native.called('set_window_wheel_events').length, 0, 'no wheel-phases feature')
  win.node.window_input.emit(new godot.InputEventMouseButton(4, true, 20, 30, 1))
  win.node.window_input.emit(new godot.InputEventMouseButton(4, false, 20, 30, 1)) // the release Godot sends
  win.node.window_input.emit(new godot.InputEventMouseButton(5, true, 20, 30, 2))
  win.node.window_input.emit(new godot.InputEventMouseButton(1, true, 20, 30)) // a click: not wheel
  clock.tick(100)
  win.node.window_input.emit(new godot.InputEventPanGesture(0, -64, 20, 30)) // two-finger scroll up 64 pt
  clock.tick(200)
  win.node.window_input.emit(new godot.InputEventMagnifyGesture(1.1, 20, 30))
  win.node.window_input.emit(new godot.InputEventMagnifyGesture(1.1, 250, 30)) // outside: ends the gesture
  win.node.window_input.emit(new godot.InputEventMagnifyGesture(1.1, 260, 30))
  clock.tick(500)
  assert.deepEqual(brief(events), [
    'wheel:start:1',
    'wheel:change:-2',
    'wheel:end:0',
    'trackpad:start:2',
    'trackpad:end:0',
    'pinch:start:1',
    'pinch:end:0',
  ])
  assert.deepEqual(events[0].position, { x: 20, y: 30 })
  assert.equal(events[0].inverted, null)
  stop()
  win.node.window_input.emit(new godot.InputEventMouseButton(4, true, 20, 30, 1))
  clock.tick(500)
  assert.equal(events.length, 7, 'stopped')
})

test('Godot delivers a gesture twice, and it counts once', () => {
  const { clock } = setup()
  const win = desktop.openDesktopWindow({ size: { width: 300, height: 450 } })
  const steps = []
  const stop = desktop.onWindowWheel(win, (event) => steps.push(`${event.source}:${Math.round(event.steps * 10) / 10}`))
  const deliver = (event) => [event, event].forEach((same) => win.node.window_input.emit(same))
  for (let count = 0; count < 3; count++) deliver(new godot.InputEventPanGesture(0, -32, 20, 30))
  clock.tick(500)
  deliver(new godot.InputEventMagnifyGesture(1.1, 20, 30))
  clock.tick(500)
  // Two notches of a wheel are two events, and Godot gives each one once.
  for (let count = 0; count < 2; count++) win.node.window_input.emit(new godot.InputEventMouseButton(4, true, 20, 30, 1))
  assert.deepEqual(steps, ['trackpad:1', 'trackpad:1', 'trackpad:1', 'trackpad:0', 'pinch:1', 'pinch:0', 'wheel:1', 'wheel:1'])
  stop()
})

test('with the add-on the window reports its own events, with phases, on every new native window', () => {
  const { clock, native } = setup([...ALL_NATIVE_FEATURES, 'wheel-phases'])
  const win = desktop.openDesktopWindow({ size: { width: 300, height: 450 } })
  const events = []
  const stop = desktop.onWindowWheel(win, (event) => events.push(event))
  assert.deepEqual(native.called('set_window_wheel_events').at(-1), ['set_window_wheel_events', 1001, true])
  // Godot's own events are ignored: the add-on reports the same NSEvents.
  win.node.window_input.emit(new godot.InputEventPanGesture(0, -64, 20, 30))
  const report = (info) =>
    native.emit('window_wheel', 1001, { kind: 'scroll', precise: true, dx: 0, phase: 'none', momentum: 'none', inverted: true, x: 5, y: 6, ...info })
  report({ dy: 16, phase: 'began' })
  report({ dy: 16, phase: 'changed', ctrl: true })
  report({ dy: 0, phase: 'ended' })
  report({ dy: 32, momentum: 'began' })
  report({ dy: 0, momentum: 'ended' })
  native.emit('window_wheel', 1001, { kind: 'magnify', magnification: 0.21, phase: 'began', x: 5, y: 6 })
  native.emit('window_wheel', 1001, { kind: 'magnify', magnification: 0, phase: 'ended', x: 5, y: 6 })
  native.emit('window_wheel', 1001, { kind: 'scroll', precise: false, dx: 0, dy: -1, phase: 'none', momentum: 'none', x: 5, y: 6 })
  native.emit('window_wheel', 4242, { kind: 'scroll', precise: false, dy: 1, phase: 'none', momentum: 'none' }) // another window
  clock.tick(200)
  assert.deepEqual(brief(events), [
    'trackpad:start:0.5',
    'trackpad:change:0.5',
    'trackpad:end:0',
    'trackpad:start:m1',
    'trackpad:end:m0',
    'pinch:start:2',
    'pinch:end:0',
    'wheel:start:-1',
    'wheel:end:0',
  ])
  assert.equal(events[0].inverted, true)
  assert.equal(events[1].modifiers.ctrl, true)
  // Godot makes a new native window at the next show: it is registered too.
  win.hide()
  win.node.windowId = 2
  win.show()
  assert.deepEqual(native.called('set_window_wheel_events').at(-1), ['set_window_wheel_events', 1002, true])
  native.emit('window_wheel', 1002, { kind: 'scroll', precise: false, dx: 0, dy: 1, phase: 'none', momentum: 'none', x: 5, y: 6 })
  assert.equal(events.at(-1).phase, 'start')
  stop()
  assert.deepEqual(native.called('set_window_wheel_events').at(-1), ['set_window_wheel_events', 1002, false])
})

test('two listeners on one window: the add-on keeps reporting until the last one stops; positions use Godot\'s scale', () => {
  const { native } = setup([...ALL_NATIVE_FEATURES, 'wheel-phases'])
  const win = desktop.openDesktopWindow({ size: { width: 300, height: 450 } })
  const first = []
  const second = []
  const stopFirst = desktop.onWindowWheel(win, (event) => first.push(event))
  const stopSecond = desktop.onWindowWheel(win, (event) => second.push(event))
  assert.equal(native.called('set_window_wheel_events').length, 1, 'one registration for both')
  const report = () =>
    native.emit('window_wheel', 1001, { kind: 'scroll', precise: false, dx: 0, dy: 1, phase: 'none', momentum: 'none', x: 5, y: 6 })
  report()
  assert.equal(first.length, 1)
  assert.equal(second.length, 1)
  // The add-on reports points; Godot's events use points x its max scale (2 here, fixed at start).
  assert.deepEqual(first[0].position, { x: 10, y: 12 })
  stopFirst()
  assert.equal(native.called('set_window_wheel_events').length, 1, 'still registered for the second listener')
  report()
  assert.equal(second.length, 2, 'the second listener still gets events')
  stopSecond()
  assert.deepEqual(native.called('set_window_wheel_events').at(-1), ['set_window_wheel_events', 1001, false])
  state().display.maxScale = 1 // HiDPI off: Godot's events are in points
  const third = []
  const stopThird = desktop.onWindowWheel(win, (event) => third.push(event))
  report()
  assert.deepEqual(third[0].position, { x: 5, y: 6 })
  stopThird()
})

test('resize with the add-on: one native frame change with the anchor as fractions', () => {
  const { native } = setup([...ALL_NATIVE_FEATURES, 'anchored-resize'])
  const win = desktop.openDesktopWindow({ size: { width: 300, height: 400 }, position: { x: 100, y: 200 } })
  native.calls.length = 0
  win.resize({ width: 150, height: 200 }, { anchor: 'bottom' })
  // The fake add-on answers "unsupported": the frame math below takes over.
  assert.deepEqual(native.called('set_window_size_anchored'), [['set_window_size_anchored', 1001, 150, 200, 0.5, 1, true]])
  assert.deepEqual(win.getFrame(), { screen: 0, x: 175, y: 400, width: 150, height: 200 })
  const accepted = installNative({ set_window_size_anchored: () => ({ ok: true }) }, [...ALL_NATIVE_FEATURES, 'anchored-resize'])
  const before = { x: win.node.position.x, y: win.node.position.y }
  win.resize({ width: 300, height: 400 }, { anchor: 'top-right', keepOnScreen: false })
  assert.deepEqual(accepted.called('set_window_size_anchored'), [['set_window_size_anchored', 1001, 300, 400, 1, 0, false]])
  // Accepted: the add-on changed the NSWindow frame (Godot's delegate updates the node), no second change here.
  assert.deepEqual({ x: win.node.position.x, y: win.node.position.y }, before)
})

test('resize without the add-on: size then position, the anchor point kept, on screen', () => {
  setup(ALL_NATIVE_FEATURES)
  const win = desktop.openDesktopWindow({ size: { width: 300, height: 400 }, position: { x: 100, y: 200 } })
  assert.deepEqual(win.getFrame(), { screen: 0, x: 100, y: 200, width: 300, height: 400 })
  // The feet (bottom centre) stay.
  assert.deepEqual(win.resize({ width: 150, height: 200 }, { anchor: 'bottom' }), { screen: 0, x: 175, y: 400, width: 150, height: 200 })
  assert.deepEqual(win.resize({ width: 300, height: 400 }, { anchor: { x: 0.5, y: 1 } }), {
    screen: 0,
    x: 100,
    y: 200,
    width: 300,
    height: 400,
  })
  // Kept inside the usable area (the top stays reachable) unless asked not to.
  assert.equal(win.resize({ width: 300, height: 600 }, { anchor: 'bottom' }).y, 0)
  assert.equal(win.resize({ width: 300, height: 400 }).y, 0, 'default anchor: top-left')
  assert.deepEqual(desktop.anchorFraction('bottom-right'), { x: 1, y: 1 })
  assert.deepEqual(desktop.anchorFraction({ x: 2, y: -1 }), { x: 1, y: 0 })
  assert.deepEqual(desktop.anchoredFrame({ screen: 0, x: 0, y: 0, width: 10, height: 10 }, { width: 20, height: 30 }, 'center'), {
    screen: 0,
    x: -5,
    y: -10,
    width: 20,
    height: 30,
  })
})
