// The Windows part of the add-on (native/src/windows) behind the shared API.
import assert from 'node:assert/strict'
import test from 'node:test'
import { godot, installManualScheduler, installNative, resetAll, state } from './helpers.mjs'

const desktop = await import('../dist/index.js')

const WINDOWS_FEATURES = [
  'real-hide', 'click-region', 'pointer-outside-press', 'global-hotkey', 'launch-at-login',
  'microphone-permission', 'microphone-capture', 'screen-state', 'screen-capture', 'screen-capture-picker',
]

function setup(impl = {}, features = ['windows', 'pc', 'template']) {
  resetAll()
  state().features = new Set(features)
  state().project['application/config/name'] = 'Demo'
  state().project['display/window/subwindows/embed_subwindows'] = false
  const clock = installManualScheduler()
  return { clock, native: installNative(impl, WINDOWS_FEATURES) }
}

test('launch at login: the Run entry has a name and can start a launcher', async () => {
  let entry = null
  const { native } = setup({
    login_item_status: () => ({ ok: true, status: entry ? 'enabled' : 'not-registered' }),
    login_item_set: (enabled, name, executable) => {
      entry = enabled ? [name, executable] : null
      return { ok: true, status: enabled ? 'enabled' : 'not-registered' }
    },
  })
  assert.equal(desktop.getLaunchAtLoginStatus(), 'not-registered')
  assert.equal(await desktop.setLaunchAtLogin(true), 'enabled')
  assert.deepEqual(entry, ['Demo', ''])
  const options = { appId: 'App', executable: 'C:\\App\\App.exe' }
  assert.equal(await desktop.setLaunchAtLogin(true, options), 'enabled')
  assert.deepEqual(entry, ['App', 'C:\\App\\App.exe'])
  assert.equal(desktop.getLaunchAtLoginStatus(options), 'enabled')
  assert.deepEqual(native.called('login_item_status').at(-1), ['login_item_status', 'App', 'C:\\App\\App.exe'])
})

test("launch at login: another program's entry is unsupported and stays", async () => {
  const foreign = () => ({ ok: false, error: 'foreign-entry' })
  setup({ login_item_status: foreign, login_item_set: foreign })
  assert.equal(desktop.getLaunchAtLoginStatus(), 'unsupported')
  await assert.rejects(desktop.setLaunchAtLogin(true), /foreign-entry/)
})

test('a hotkey may have only Alt or Shift on Windows', () => {
  const { native } = setup()
  const seen = []
  const key = desktop.registerGlobalHotkey('Alt+Space', { onPress: () => seen.push('down'), onRelease: () => seen.push('up') })
  assert.deepEqual(native.called('hotkey_register').at(-1), ['hotkey_register', 'Space', 4])
  native.emit('global_hotkey', key.id, true)
  native.emit('global_hotkey', key.id, false)
  assert.deepEqual(seen, ['down', 'up'])
  key.dispose()
})

test("the hit region goes to the add-on; Godot's polygon, which cuts the picture, stays off", () => {
  const { native } = setup()
  const win = desktop.openDesktopWindow({ size: { width: 300, height: 200 }, contentScale: 'pixels' })
  win.show()
  const region = desktop.createHitRegion(win)
  const node = new godot.Control()
  node.window = win.node
  node.globalOrigin = new godot.Vector2(10, 10)
  node.size = new godot.Vector2(50, 50)
  region.setShapes([{ kind: 'control', control: node }])
  region.update()
  const last = () => native.called('set_window_click_region').at(-1)
  assert.equal(last()[1], win.handle)
  assert.equal(last()[2], true)
  assert.equal(last()[3].size(), 4)
  assert.equal(win.node.mouse_passthrough, false)
  assert.ok(region.contains({ x: 20, y: 20 }))

  // The shape is gone: every click goes through, without Godot's flag.
  region.setShapes([])
  region.update()
  assert.equal(last()[2], true)
  assert.equal(last()[3].size(), 0)
  assert.equal(win.node.mouse_passthrough, false)

  region.dispose()
  assert.equal(last()[2], false, 'the window takes all input again')
})

test('the hit region is applied again to a new native window', () => {
  const { native } = setup()
  const win = desktop.openDesktopWindow({ size: { width: 300, height: 200 }, contentScale: 'pixels' })
  win.show()
  const region = desktop.createHitRegion(win)
  region.update()
  win.hide()
  const before = native.called('set_window_click_region').length
  win.show()
  assert.ok(native.called('set_window_click_region').length > before)
  region.dispose()
})

test('the picker: the promise waits for the selection', async () => {
  let selecting = true
  let granted = false
  const { clock, native } = setup({
    screen_capture_pick: () => true,
    screen_capture_status: () => ({ ok: true, supported: true, granted, selecting, requested: false }),
  })
  const main = desktop.getMainDesktopWindow()
  let state = null
  const picked = desktop.pickScreenCaptureSource(main).then((value) => (state = value))
  clock.tick(1000)
  await Promise.resolve()
  assert.equal(state, null)
  selecting = false
  granted = true
  clock.tick(200)
  await picked
  assert.equal(state, 'granted')
  assert.deepEqual(native.called('screen_capture_pick'), [['screen_capture_pick', main.handle]])

  granted = false
  assert.equal(await desktop.pickScreenCaptureSource(main), 'not-granted', 'cancelled')
})

test('a press over another program is read only with the feature', () => {
  setup({ is_pointer_pressed_outside_app: () => true })
  assert.equal(desktop.isPointerPressedOutsideApp(), true)
  installNative({ is_pointer_pressed_outside_app: () => true })
  assert.equal(desktop.isPointerPressedOutsideApp(), false)
})
