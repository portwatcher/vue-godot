import assert from 'node:assert/strict'
import test from 'node:test'
import { ALL_NATIVE_FEATURES, installManualScheduler, installNative, resetAll, state } from './helpers.mjs'

const desktop = await import('../dist/index.js')
const device = await import('@vue-godot/device')

test('without the add-on, native features report missing-plugin where it has them and unsupported elsewhere', () => {
  resetAll()
  assert.equal(desktop.nativeDesktop.isAvailable(), false)
  assert.throws(() => desktop.setAccessoryMode(true), (error) => error.code === 'missing-plugin')
  assert.equal(desktop.getDesktopFeatureStatus('all-spaces').state, 'missing-plugin')
  state().features = new Set(['windows', 'pc'])
  assert.throws(() => desktop.registerGlobalHotkey('Ctrl+Alt+Space', {}), (error) => error.code === 'missing-plugin')
  assert.equal(desktop.getDesktopFeatureStatus('secure-storage').state, 'unsupported-platform')
  state().features = new Set(['linux', 'pc'])
  assert.throws(() => desktop.registerGlobalHotkey('Ctrl+Alt+Space', {}), (error) => error.code === 'missing-plugin')
  assert.equal(desktop.getDesktopFeatureStatus('all-spaces').state, 'unsupported-platform')
  // Godot features keep working without the add-on.
  assert.equal(desktop.getDesktopFeatureStatus('tray').state, 'supported')
  assert.equal(desktop.activateApp().method, 'display-server')
  assert.deepEqual(state().display.foreground, [0])
})

test('a singleton that the runtime does not export counts as missing, with one warning', (t) => {
  resetAll()
  // GodotJS 0.0.1 (the runtime's earlier name) registers the class but does not export it from 'godot'.
  state().singletons.VueGodotDesktop = { call: () => true }
  const warn = t.mock.method(console, 'warn', () => undefined)
  assert.equal(desktop.nativeDesktop.isAvailable(), false)
  assert.equal(desktop.nativeDesktop.isAvailable(), false)
  assert.equal(desktop.nativeDesktop.platform(), 'missing-plugin')
  assert.equal(warn.mock.callCount(), 1)
  assert.match(String(warn.mock.calls[0].arguments[0]), /godot-js-runtime 0\.1\.0 or newer/)
})

test('window queries: number, non-activating flag, see-through flags', () => {
  resetAll()
  installNative({
    is_window_nonactivating: (handle) => handle === 1001,
    get_window_number: (handle) => (handle === 1001 ? 4242 : 0),
    get_window_appearance: (handle) =>
      handle === 1001
        ? { found: true, opaque: false, background_alpha: 0, has_shadow: false, alpha_value: 1, layer_opaque: null }
        : { found: false },
  })
  assert.equal(desktop.nativeDesktop.isWindowNonactivating(1001), true)
  assert.equal(desktop.nativeDesktop.isWindowNonactivating(7), false)
  assert.equal(desktop.nativeDesktop.getWindowNumber(1001), 4242)
  assert.equal(desktop.nativeDesktop.getWindowNumber(7), 0)
  assert.deepEqual(desktop.nativeDesktop.getWindowAppearance(1001), {
    opaque: false,
    backgroundAlpha: 0,
    hasShadow: false,
    alphaValue: 1,
    layerOpaque: null,
  })
  assert.equal(desktop.nativeDesktop.getWindowAppearance(7), null)
})

test('window Space placement: status, retries and the accessory switch', () => {
  resetAll()
  installNative({
    get_window_space_placement: (handle) => {
      if (handle === 1001) {
        return {
          found: true,
          status: 'placed',
          attempts: 2,
          accessory_switch: true,
          all_spaces: true,
          on_active_space: true,
          switch_active: false,
        }
      }
      if (handle === 1002) return { found: true, status: 'something-new', attempts: 0 }
      return { found: false }
    },
  })
  assert.deepEqual(desktop.nativeDesktop.getWindowSpacePlacement(1001), {
    status: 'placed',
    attempts: 2,
    accessorySwitch: true,
    allSpaces: true,
    onActiveSpace: true,
    switchActive: false,
  })
  // A status this version does not know reads as idle.
  assert.equal(desktop.nativeDesktop.getWindowSpacePlacement(1002).status, 'idle')
  assert.equal(desktop.nativeDesktop.getWindowSpacePlacement(7), null)
})

test('launch info reports the guard on Godot\'s start-without-Launch-Services activation', () => {
  resetAll()
  installNative({
    get_launch_info: () => ({ ok: true, unbundled_activation_guarded: true, unbundled_activation_skipped: true }),
  })
  const info = desktop.nativeDesktop.launchInfo()
  assert.equal(info.unbundledActivationGuarded, true)
  assert.equal(info.unbundledActivationSkipped, true)
})

test('native calls use the direct members of the exported singleton', () => {
  resetAll()
  const native = installNative()
  assert.equal(desktop.nativeDesktop.version(), '0.0.1')
  assert.equal(desktop.nativeDesktop.setWindowNonactivating(1001, true), true)
  assert.deepEqual(native.called('set_window_nonactivating').at(-1), ['set_window_nonactivating', 1001, true])
  const seen = []
  const off = desktop.nativeDesktop.connect('app_activation_changed', (active) => seen.push(active))
  assert.equal(native.listeners('app_activation_changed'), 1)
  native.emit('app_activation_changed', true)
  off()
  off()
  native.emit('app_activation_changed', false)
  assert.deepEqual(seen, [true])
  assert.equal(native.listeners('app_activation_changed'), 0)
})

test('feature statuses follow the platform and project settings', () => {
  resetAll()
  installNative()
  assert.equal(desktop.getDesktopFeatureStatus('all-spaces').state, 'supported')
  assert.equal(desktop.getDesktopFeatureStatus('tray-template-icon').state, 'unsupported-platform')
  installNative({}, [...ALL_NATIVE_FEATURES, 'tray-template-icon', 'window-minimize-events'])
  assert.equal(desktop.getDesktopFeatureStatus('tray-template-icon').state, 'supported')
  assert.equal(desktop.getDesktopFeatureStatus('window-minimize-events').state, 'supported')
  assert.equal(desktop.getDesktopFeatureStatus('transparent-window').state, 'export-misconfiguration')
  state().project['display/window/per_pixel_transparency/allowed'] = true
  assert.equal(desktop.getDesktopFeatureStatus('transparent-window').state, 'supported')
  assert.equal(desktop.getDesktopFeatureStatus('launch-at-login').state, 'export-misconfiguration')
  state().features.add('template')
  assert.equal(desktop.getDesktopFeatureStatus('launch-at-login').state, 'supported')
  state().display.name = 'Wayland'
  assert.equal(desktop.getDesktopFeatureStatus('always-on-top').state, 'unsupported-platform')
  state().display.name = 'headless'
  assert.equal(desktop.getDesktopFeatureStatus('tray').state, 'unsupported-platform')
  const statuses = desktop.getDesktopFeatureStatuses()
  assert.deepEqual(Object.keys(statuses), [...desktop.DESKTOP_FEATURES])
})

test('accessory mode, activation and focus hand-off go through the add-on', () => {
  resetAll()
  const native = installNative()
  desktop.setAccessoryMode(true)
  assert.equal(desktop.isAccessoryMode(), true)
  desktop.setAccessoryMode(false)
  assert.deepEqual(native.called('set_activation_policy').map((call) => call[1]), ['accessory', 'regular'])
  assert.equal(desktop.activateApp().method, 'native')
  assert.equal(desktop.yieldAppFocus(), true)
  const seen = []
  const stop = desktop.onAppActivationChange((active) => seen.push(active))
  native.emit('app_activation_changed', false)
  stop()
  native.emit('app_activation_changed', true)
  assert.deepEqual(seen, [false])
})

test('global hotkeys need Cmd or Ctrl and deliver press and release', () => {
  resetAll()
  const native = installNative()
  const events = []
  const hotkey = desktop.registerGlobalHotkey('Ctrl+Alt+Space', { onPress: () => events.push('down'), onRelease: () => events.push('up') })
  assert.deepEqual(native.called('hotkey_register')[0], ['hotkey_register', 'Space', 6])
  native.emit('global_hotkey', hotkey.id, true)
  native.emit('global_hotkey', hotkey.id, false)
  native.emit('global_hotkey', 999, true)
  assert.deepEqual(events, ['down', 'up'])
  hotkey.dispose()
  hotkey.dispose()
  assert.equal(native.called('hotkey_unregister').length, 1)
  assert.throws(() => desktop.registerGlobalHotkey('Alt+Shift+K', {}), /needs Cmd or Ctrl/)
  installNative({ hotkey_register: () => ({ ok: false, error: 'in-use', code: -9878 }) })
  assert.throws(() => desktop.registerGlobalHotkey('Cmd+K', {}), /in-use \(-9878\)/)
  assert.throws(
    () => desktop.registerGlobalHotkey('Cmd+K', {}),
    (error) => desktop.isGlobalHotkeyError(error) && error.reason === 'in-use' && error.status === -9878 && error.capability === 'global-hotkey',
  )
})

// The add-on's own matching of system shortcuts runs on the real add-on in
// smoke:native (Control+Space is reported as system-shortcut on a Mac with
// input-source switching on); this test covers how its answer reaches the app.
test("the add-on's system-shortcut refusal reaches the app as a GlobalHotkeyError, and the check asks first", () => {
  resetAll()
  // A fake add-on that reports Control+Space as an enabled system shortcut.
  const taken = (key, modifiers) => (key === 'Space' && modifiers === 2 ? { ok: false, error: 'system-shortcut' } : { ok: true })
  const native = installNative({
    hotkey_check: taken,
    hotkey_register: (key, modifiers) => {
      const checked = taken(key, modifiers)
      return checked.ok ? { ok: true, id: 7 } : checked
    },
  })
  assert.deepEqual(desktop.checkGlobalHotkey('Ctrl+Space'), {
    available: false,
    reason: 'system-shortcut',
    message:
      'Global hotkey "Ctrl+Space" is a macOS keyboard shortcut that is turned on ' +
      '(System Settings › Keyboard › Keyboard Shortcuts; Control+Space selects the previous input source): ' +
      'the system takes the key, so the hotkey would never fire.',
  })
  assert.deepEqual(desktop.checkGlobalHotkey('Ctrl+Shift+Space'), { available: true })
  assert.equal(desktop.checkGlobalHotkey('Alt+K').reason, 'needs-cmd-or-ctrl')
  assert.deepEqual(native.called('hotkey_check').at(-1), ['hotkey_check', 'Space', 3])
  const before = native.called('hotkey_register').length
  assert.throws(
    () => desktop.registerGlobalHotkey('Ctrl+Space', {}),
    (error) => error instanceof desktop.GlobalHotkeyError && error.reason === 'system-shortcut' && error.accelerator === 'Ctrl+Space',
  )
  assert.equal(native.called('hotkey_register').length, before + 1)
  assert.equal(desktop.registerGlobalHotkey('Ctrl+Shift+Space', {}).id, 7)
  // An add-on without hotkey_check (0.0.2): the check cannot tell, registration decides.
  installNative({ hotkey_check: undefined })
  assert.deepEqual(desktop.checkGlobalHotkey('Ctrl+Space'), { available: true })
})

test('installDesktop registers capabilities, Keychain storage and the microphone adapter', async () => {
  resetAll()
  const clock = installManualScheduler()
  const native = installNative()
  state().project['application/config/name'] = 'Demo App'
  const previous = device.registerDeviceCapability({
    capability: 'permissions',
    pluginName: 'previous',
    queryPermission: ({ name }) => (name === 'camera' ? 'granted' : 'unknown'),
  })
  const installation = desktop.installDesktop()
  assert.equal(installation, desktop.installDesktop(), 'idempotent')
  assert.equal(installation.nativeVersion, '0.0.1')
  assert.equal(await device.isSupported('all-spaces'), true)
  await device.setSecureItem('token', 's3cret')
  assert.equal(native.keychain.get('Demo App/token'), 's3cret')
  assert.equal(await device.getSecureItem('token'), 's3cret')
  await device.removeSecureItem('token')
  assert.equal(await device.getSecureItem('token'), null)
  const permissions = device.deviceCapabilities.getAdapter('permissions')
  assert.equal(await permissions.queryPermission({ name: 'microphone' }), 'prompt')
  assert.equal(await permissions.queryPermission({ name: 'camera' }), 'granted')
  const request = permissions.requestPermission({ name: 'microphone' })
  native.emit('microphone_permission_result', 'granted')
  assert.equal(await request, 'granted')
  clock.tick(300)
  assert.equal(native.called('finish_launch').length, 1)
  installation.uninstall()
  assert.equal(device.deviceCapabilities.getAdapter('permissions').pluginName, 'previous')
  previous()
})

test('a microphone request without the usage string is an export misconfiguration', async () => {
  resetAll()
  installNative({ microphone_request: () => ({ ok: false, error: 'missing-usage-description' }) })
  await assert.rejects(desktop.requestMicrophonePermission(), (error) => error.code === 'export-misconfiguration')
})

test('launch at login: macOS only in an exported app, Linux through XDG autostart', async () => {
  resetAll()
  const native = installNative({
    login_item_status: () => ({ ok: true, status: 'not-registered' }),
    login_item_set: (enabled) => ({ ok: true, status: enabled ? 'enabled' : 'not-registered' }),
  })
  assert.equal(desktop.getLaunchAtLoginStatus(), 'not-registered')
  assert.equal(await desktop.setLaunchAtLogin(true), 'enabled')
  assert.equal(await desktop.setLaunchAtLogin(false), 'not-registered')
  assert.deepEqual(native.called('login_item_set').map((call) => call[1]), [true, false])
  installNative({ login_item_set: () => ({ ok: false, error: 'not-exported' }) })
  await assert.rejects(desktop.setLaunchAtLogin(true), (error) => error.code === 'export-misconfiguration')

  resetAll()
  state().features = new Set(['linux', 'pc', 'template'])
  state().env = { HOME: '/home/u', __executable: '/opt/demo/Demo Desktop' }
  state().project['application/config/name'] = 'Demo Desktop'
  assert.equal(desktop.getLaunchAtLoginStatus(), 'not-registered')
  assert.equal(await desktop.setLaunchAtLogin(true), 'enabled')
  const file = state().files['/home/u/.config/autostart/Demo-Desktop.desktop']
  assert.match(file, /Exec="\/opt\/demo\/Demo Desktop"/)
  assert.equal(await desktop.setLaunchAtLogin(false), 'not-registered')
  assert.equal(desktop.linuxAutostartEntry('x', '/a/"b"$c').includes('Exec="/a/\\"b\\"\\$c"'), true)
  state().features = new Set(['windows', 'pc', 'template'])
  await assert.rejects(desktop.setLaunchAtLogin(true), (error) => error.code === 'missing-plugin')
})

test('launch-at-login changes reach onLaunchAtLoginStatusChange (macOS) and never fire elsewhere', () => {
  resetAll()
  const native = installNative()
  const seen = []
  const stop = desktop.onLaunchAtLoginStatusChange((status) => seen.push(status))
  native.emit('login_item_status_changed', 'enabled')
  native.emit('login_item_status_changed', 'something-new')
  stop()
  native.emit('login_item_status_changed', 'not-registered')
  assert.deepEqual(seen, ['enabled', 'unsupported'])
  assert.equal(native.listeners('login_item_status_changed'), 0)

  state().features = new Set(['windows', 'pc'])
  const none = desktop.onLaunchAtLoginStatusChange(() => seen.push('x'))
  none()
  assert.equal(native.listeners('login_item_status_changed'), 0)
})

test('input is ready after a background launch ends: the signal, or a check with an older add-on', async () => {
  resetAll()
  const clock = installManualScheduler()
  let finished = false
  const native = installNative({ get_launch_info: () => ({ ok: true, launch_in_background: true, finished }) }, [
    ...ALL_NATIVE_FEATURES,
  ])
  assert.equal(desktop.isDesktopInputReady(), false)
  let ready = false
  const waiting = desktop.whenDesktopInputReady().then(() => (ready = true))
  clock.tick(1000)
  await Promise.resolve()
  assert.equal(ready, false, 'still in the launch')
  finished = true
  native.emit('launch_finished', true)
  await waiting
  assert.equal(ready, true)
  assert.equal(desktop.isDesktopInputReady(), true)
  // An add-on without the signal: the check every 250 ms finds the end.
  finished = false
  installNative({ get_launch_info: () => ({ ok: true, launch_in_background: true, finished }), launch_finished: undefined })
  let late = false
  const polled = desktop.whenDesktopInputReady().then(() => (late = true))
  clock.tick(500)
  await Promise.resolve()
  assert.equal(late, false)
  finished = true
  clock.tick(250)
  await polled
  assert.equal(late, true)
  // No background launch: ready at once.
  installNative({ get_launch_info: () => ({ ok: true, launch_in_background: false }) })
  assert.equal(desktop.isDesktopInputReady(), true)
})

test('whenDesktopInputReady settles without the signal and without any timer', async () => {
  resetAll()
  const { setScheduler } = await import('../dist/utils/scheduler.js')
  // No SceneTree and no setTimeout: the check every 250 ms cannot run.
  setScheduler({ every: () => () => undefined, after: () => () => undefined, nextFrame: () => () => undefined, canSchedule: () => false })
  installNative({ get_launch_info: () => ({ ok: true, launch_in_background: true, finished: false }), launch_finished: undefined }, [
    ...ALL_NATIVE_FEATURES,
    'launch-in-background',
  ])
  const settled = await Promise.race([desktop.whenDesktopInputReady().then(() => 'settled'), new Promise((resolve) => setTimeout(() => resolve('pending'), 50))])
  assert.equal(settled, 'settled')
  setScheduler(null)
})
