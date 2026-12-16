import assert from 'node:assert/strict'
import test from 'node:test'
import { godot, installManualScheduler, installNative, resetAll, state } from './helpers.mjs'

const desktop = await import('../dist/index.js')

function control(win, x, y, w, h) {
  const node = new godot.Control()
  node.window = win.node
  node.globalOrigin = new godot.Vector2(x, y)
  node.size = new godot.Vector2(w, h)
  return node
}

test('hit regions union Controls, bridge pieces, and skip unchanged updates', () => {
  resetAll()
  const clock = installManualScheduler()
  installNative()
  state().project['display/window/subwindows/embed_subwindows'] = false
  const win = desktop.openDesktopWindow({ size: { width: 300, height: 200 }, contentScale: 'pixels' })
  win.node.finalScale = 2
  const region = desktop.createHitRegion(win, { hz: 10 })
  const a = control(win, 0, 0, 50, 50)
  const b = control(win, 25, 25, 50, 50)
  const far = control(win, 200, 0, 20, 20)
  region.setShapes([
    { kind: 'control', control: a },
    { kind: 'control', control: b },
    { kind: 'control', control: far, paddingPt: 2 },
  ])
  assert.equal(region.update(), true)
  assert.equal(region.stats.pieces, 2)
  assert.equal(win.node.mouse_passthrough, false)
  assert.ok(win.node.mouse_passthrough_polygon.size() >= 8)
  assert.ok(region.contains({ x: 10, y: 10 }), 'window pixels: Control × final transform')
  assert.ok(region.contains({ x: 140, y: 140 }))
  assert.ok(region.contains({ x: 402, y: 2 }))
  assert.ok(!region.contains({ x: 300, y: 10 }))
  assert.equal(region.update(), false)
  assert.equal(region.stats.skipped, 1)
  far.visibleInTree = false
  clock.tick(100)
  assert.equal(region.stats.updates, 2)
  assert.ok(!region.contains({ x: 402, y: 2 }))
  region.setShapes([])
  region.update()
  assert.equal(win.node.mouse_passthrough, true, 'empty region lets every click through')
  region.dispose()
  assert.equal(win.node.mouse_passthrough, false)
  assert.deepEqual(win.node.mouse_passthrough_polygon, [])
  const before = region.stats.updates
  clock.tick(1000)
  assert.equal(region.stats.updates, before, 'no timer after dispose')
})

test('a shape whose node left the scene tree or was freed is empty for that update (no engine error)', () => {
  resetAll()
  installManualScheduler()
  installNative()
  state().project['display/window/subwindows/embed_subwindows'] = false
  const win = desktop.openDesktopWindow({ size: { width: 300, height: 200 }, contentScale: 'pixels' })
  const region = desktop.createHitRegion(win, { hz: 10 })
  const body = control(win, 0, 0, 50, 50)
  // A model between leaving the tree and the next Vue update: reading its
  // global transform would raise Condition "!is_inside_tree()".
  const skeleton = new godot.Skeleton3D()
  skeleton.outOfTree = true
  Object.defineProperty(skeleton, 'global_transform', {
    get() {
      throw new Error('global_transform read on a node outside the tree')
    },
  })
  const camera = new godot.Camera3D()
  const field = control(win, 100, 100, 40, 20)
  region.setShapes([
    { kind: 'control', control: body },
    { kind: 'skeleton', camera, skeleton },
    { kind: 'control', control: field },
    { kind: 'meshes', camera, instances: [] },
  ])
  field.outOfTree = true
  assert.equal(region.update(), true)
  assert.ok(region.contains({ x: 10, y: 10 }), 'the body control still counts')
  assert.ok(!region.contains({ x: 110, y: 110 }), 'the control outside the tree gives no area')
  // A freed node: the same.
  field.outOfTree = false
  field.freed = true
  region.update()
  assert.ok(!region.contains({ x: 110, y: 110 }))
  // Back in the tree: its area returns.
  field.freed = false
  region.update()
  assert.ok(region.contains({ x: 110, y: 110 }))
  region.dispose()
  win.dispose()
})

test('hit regions use the batch packed-array conversions when the runtime has them; without them the region is the same', () => {
  const regionWith = (batch) => {
    resetAll()
    installManualScheduler()
    installNative()
    state().project['display/window/subwindows/embed_subwindows'] = false
    state().noBatchPacking = !batch
    const win = desktop.openDesktopWindow({ size: { width: 300, height: 200 }, contentScale: 'pixels' })
    const region = desktop.createHitRegion(win, { hz: 10 })
    // Apart (the fake union passes them through) and at fractions a float32 holds exactly.
    region.setShapes([
      { kind: 'control', control: control(win, 10.25, 20.5, 30.75, 40.125) },
      { kind: 'control', control: control(win, 150.5, 60.25, 20.5, 10.75), paddingPt: 2 },
    ])
    region.update()
    const result = {
      polygon: region.polygon.map((point) => [point.x, point.y]),
      applied: [...win.node.mouse_passthrough_polygon].map((point) => [point.x, point.y]),
      packs: state().batchPacks ?? 0,
      reads: state().batchReads ?? 0,
    }
    region.dispose()
    win.dispose()
    return result
  }
  const batch = regionWith(true)
  const perPoint = regionWith(false)
  assert.ok(batch.packs > 0 && batch.reads > 0, 'runtime 0.2.0: fromTypedArray and toFloat32Array')
  assert.equal(perPoint.packs + perPoint.reads, 0, 'runtime 0.1.0: per-point path')
  assert.ok(batch.polygon.length >= 8)
  assert.deepEqual(batch.polygon, perPoint.polygon)
  assert.deepEqual(batch.applied, perPoint.applied)
})

test('power policy: a wake hold keeps it active; showing a window during the grace stays active', async () => {
  resetAll()
  const clock = installManualScheduler()
  installNative()
  const { isHeldAwake } = await import('../dist/utils/wake.js')
  const win = desktop.openDesktopWindow({ size: { width: 100, height: 100 } })
  const policy = desktop.createPowerPolicy({ activeFps: 30, idleFps: 2, windows: [win] })
  const release = desktop.holdAwake()
  assert.equal(isHeldAwake(), true)
  win.hide()
  clock.tick(5000)
  assert.equal(policy.idle, false, 'held: no idle')
  assert.equal(state().engine.max_fps, 30)
  release()
  release() // a second release changes nothing
  assert.equal(isHeldAwake(), false)
  assert.equal(policy.idle, false, 'the grace starts at the release')
  clock.tick(999)
  assert.equal(policy.idle, false)
  clock.tick(1)
  assert.equal(policy.idle, true)
  assert.equal(state().engine.max_fps, 2)
  // Leaving idle is immediate; hiding again and showing within the grace never idles.
  win.show()
  assert.equal(policy.idle, false)
  win.hide()
  clock.tick(500)
  win.show()
  clock.tick(2000)
  assert.equal(policy.idle, false)
  assert.equal(state().engine.max_fps, 30)
  // idleDelayMs: 0 idles at once.
  policy.dispose()
  const immediate = desktop.createPowerPolicy({ activeFps: 30, idleFps: 2, idleDelayMs: 0, windows: [win] })
  win.hide()
  assert.equal(immediate.idle, true)
  immediate.dispose()
})

test('hidden windows are not recomputed; showing forces an update', () => {
  resetAll()
  const clock = installManualScheduler()
  installNative()
  const win = desktop.openDesktopWindow({ size: { width: 100, height: 100 } })
  const region = desktop.createHitRegion(win, { hz: 10, whenEmpty: 'block-all' })
  region.add({ kind: 'polygon', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] })
  win.hide()
  clock.tick(500)
  assert.equal(region.stats.updates, 0)
  win.show()
  assert.equal(region.stats.updates, 1)
  region.setShapes([])
  region.update()
  assert.equal(win.node.mouse_passthrough, false, 'block-all keeps every click')
})

test('power policy caps frames and idles while every window is hidden', () => {
  resetAll()
  const clock = installManualScheduler()
  const native = installNative()
  state().engine.max_fps = 0
  const win = desktop.openDesktopWindow({ size: { width: 100, height: 100 } })
  const policy = desktop.createPowerPolicy({ activeFps: 30, idleFps: 2, windows: [win] })
  assert.equal(state().engine.max_fps, 30)
  assert.equal(policy.idle, false)
  const changes = []
  policy.onChange((idle) => changes.push(idle))
  assert.deepEqual(native.called('set_app_nap_suppressed').at(-1), ['set_app_nap_suppressed', true])
  win.hide()
  // Active 1 s longer (pending UI updates apply at the active rate); nothing to render meanwhile.
  assert.equal(state().engine.max_fps, 30)
  assert.equal(state().rendering.render_loop_enabled, false)
  assert.equal(policy.idle, false)
  clock.tick(1000)
  assert.equal(state().engine.max_fps, 2)
  assert.deepEqual(native.called('set_app_nap_suppressed').at(-1), ['set_app_nap_suppressed', false])
  assert.equal(state().os.low_processor_usage_mode, true)
  assert.equal(state().rendering.render_loop_enabled, false)
  win.show()
  assert.equal(state().engine.max_fps, 30)
  assert.equal(state().rendering.render_loop_enabled, true)
  policy.dispose()
  assert.equal(state().engine.max_fps, 0)
  assert.deepEqual(changes, [true, false])
  const unfocused = desktop.createPowerPolicy({ activeFps: 30, idleFps: 5, idleWhen: 'all-hidden-or-unfocused', windows: [win] })
  native.emit('app_activation_changed', false)
  clock.tick(1000)
  assert.equal(unfocused.idle, true)
  assert.equal(state().engine.max_fps, 5)
  assert.equal(state().rendering.render_loop_enabled, true, 'visible windows keep rendering')
  unfocused.dispose()
})
