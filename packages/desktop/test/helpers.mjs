// Shared test helpers: register the fake engine, a manual scheduler and a
// fake vuegodot_desktop singleton.
import { register } from 'node:module'

register(new URL('./godot-loader.mjs', import.meta.url).href)

const godot = await import('godot')
const scheduler = await import('../dist/utils/scheduler.js')
const bridge = await import('../dist/native/bridge.js')
const wake = await import('../dist/utils/wake.js')

export { godot }

export function state() {
  return globalThis.__godot
}

export function resetAll() {
  godot.resetGodot()
  bridge.resetNativeDesktopCache()
  wake.resetWakeHolds()
  const tree = new godot.SceneTree()
  state().tree = tree
  return tree
}

/** A scheduler driven by tick(ms); nextFrame callbacks run on flushFrames(). */
export function installManualScheduler() {
  let now = 0
  let nextId = 1
  const timers = new Map()
  let frames = []
  const manual = {
    every(intervalMs, callback) {
      const id = nextId++
      timers.set(id, { at: now + intervalMs, intervalMs, callback })
      return () => timers.delete(id)
    },
    after(delayMs, callback) {
      const id = nextId++
      timers.set(id, { at: now + delayMs, callback, once: true })
      return () => timers.delete(id)
    },
    nextFrame(callback) {
      const entry = { callback, cancelled: false }
      frames.push(entry)
      return () => {
        entry.cancelled = true
      }
    },
    canSchedule: () => true,
  }
  scheduler.setScheduler(manual)
  return {
    tick(ms) {
      const end = now + ms
      for (;;) {
        let due = null
        let dueId = null
        for (const [id, timer] of timers) if (timer.at <= end && (!due || timer.at < due.at)) [due, dueId] = [timer, id]
        if (!due) break
        now = due.at
        if (due.once) timers.delete(dueId)
        else due.at += due.intervalMs
        due.callback()
      }
      now = end
    },
    flushFrames(most = 10) {
      for (let i = 0; i < most && frames.length; i++) {
        const batch = frames
        frames = []
        for (const entry of batch) if (!entry.cancelled) entry.callback()
      }
    },
    timerCount: () => timers.size,
    pendingFrameCount: () => frames.filter((entry) => !entry.cancelled).length,
  }
}

export const ALL_NATIVE_FEATURES = [
  'all-spaces',
  'accessory-mode',
  'real-hide',
  'activate-app',
  'launch-in-background',
  'keyboard-input',
  'global-hotkey',
  'secure-storage',
  'keychain-interaction-control',
  'microphone-permission',
  'launch-at-login',
  'app-nap',
  'nonactivating-window',
]

/** Install a fake VueGodotDesktop singleton; `impl` overrides method results. */
export function installNative(impl = {}, features = ALL_NATIVE_FEATURES) {
  const calls = []
  const keychain = new Map()
  // The add-on answers Keychain requests on a later main-loop iteration; the
  // fake answers after `delayMs` of real time. `respond(operation, service,
  // account, value)` may return a result in place of the in-memory store.
  // Items in `needsPrompt` ("service/account") answer a request without
  // interaction as macOS does for an item whose access list does not name
  // the app; with interaction allowed they run as usual (the prompt passed).
  const keychainControl = { delayMs: 0, respond: null, needsPrompt: new Set() }
  let keychainRequest = 0
  const keychainStore = {
    read: (service, account) => {
      const key = `${service}/${account}`
      return keychain.has(key) ? { ok: true, found: true, value: keychain.get(key) } : { ok: true, found: false }
    },
    write: (service, account, value) => {
      keychain.set(`${service}/${account}`, value)
      return { ok: true }
    },
    delete: (service, account) => ({ ok: true, deleted: keychain.delete(`${service}/${account}`) }),
  }
  const keychainAsync = (operation, allowInteraction, ...args) => {
    const id = ++keychainRequest
    setTimeout(() => {
      const interaction = allowInteraction === false && keychainControl.needsPrompt.has(`${args[0]}/${args[1]}`)
      const result = interaction
        ? { ok: false, error: 'User interaction is not allowed.', code: -25308, interaction_required: true }
        : (keychainControl.respond?.(operation, ...args) ?? keychainStore[operation](...args))
      object.keychain_result.emit(id, { ...result, operation })
    }, keychainControl.delayMs)
    return id
  }
  let policy = 'regular'
  let hotkeyId = 0
  let inputPanelSession = 0
  const defaults = {
    get_version: () => '0.0.1',
    get_platform: () => 'macos',
    get_computer_name: () => 'Jury’s MacBook Pro',
    get_supported_features: () => [...features],
    set_window_all_spaces: () => true,
    get_window_all_spaces: () => false,
    order_out_window: () => true,
    order_front_window: () => true,
    is_window_on_screen: () => true,
    set_window_nonactivating: () => true,
    is_window_nonactivating: () => false,
    is_window_on_active_space: () => true,
    get_window_number: () => 0,
    set_window_click_region: () => true,
    get_window_appearance: () => ({ found: false }),
    get_window_space_placement: () => ({ found: false }),
    prepare_all_spaces_show: () => false,
    set_window_recreatable: () => true,
    set_window_wheel_events: () => true,
    set_window_size_anchored: () => ({ ok: false, error: 'unsupported' }),
    set_activation_policy: (value) => {
      policy = value
      return true
    },
    get_activation_policy: () => policy,
    activate_app: () => ({ ok: true, was_active: false }),
    is_app_active: () => true,
    set_app_nap_suppressed: () => true,
    is_app_nap_suppressed: () => false,
    yield_focus: () => true,
    begin_keyboard_input: () => ({ ok: true, return_app: 'com.example.editor' }),
    end_keyboard_input: (_handle, restore) => ({ ok: true, restored: restore, app: 'com.example.editor' }),
    begin_input_panel: () => ({ ok: true, session: ++inputPanelSession }),
    update_input_panel: () => true,
    end_input_panel: () => true,
    set_status_indicator_template: (options) => ({ ok: true, template: options?.template === true, width_pt: 22, height_pt: 22 }),
    finish_launch: () => ({ ok: true, finished: true }),
    get_launch_info: () => ({ ok: true }),
    login_item_status: () => ({ ok: false, error: 'not-exported', status: 'unsupported' }),
    login_item_set: () => ({ ok: false, error: 'not-exported' }),
    hotkey_register: () => ({ ok: true, id: ++hotkeyId }),
    hotkey_check: () => ({ ok: true }),
    hotkey_unregister: () => true,
    hotkey_count: () => 0,
    keychain_get_async: (service, account, allow) => keychainAsync('read', allow, service, account),
    keychain_set_async: (service, account, value, allow) => keychainAsync('write', allow, service, account, value),
    keychain_delete_async: (service, account, allow) => keychainAsync('delete', allow, service, account),
    microphone_status: () => 'prompt',
    microphone_request: () => ({ ok: true, status: 'prompt', pending: true }),
    screen_capture_status: () => ({ ok: true, supported: true, granted: false, requested: false }),
    screen_capture_request: () => ({ ok: true, supported: true, granted: false, requested: true }),
    screen_capture_async: () => 0,
    screen_capture_release: () => undefined,
    get_screen_state: () => ({ ok: true, locked: false, screensaver: false, displays_asleep: false, session_active: true, system_sleeping: false }),
  }
  // Direct members, as godot-js-runtime reflects them: methods plus Signal objects.
  const object = {
    global_hotkey: new godot.FakeSignal(),
    microphone_permission_result: new godot.FakeSignal(),
    app_activation_changed: new godot.FakeSignal(),
    login_item_status_changed: new godot.FakeSignal(),
    keychain_result: new godot.FakeSignal(),
    window_space_placement: new godot.FakeSignal(),
    window_wheel: new godot.FakeSignal(),
    screen_capture_result: new godot.FakeSignal(),
    screen_state_changed: new godot.FakeSignal(),
    launch_finished: new godot.FakeSignal(),
    microphone_capture_ready: new godot.FakeSignal(),
    microphone_capture_started: new godot.FakeSignal(),
    input_panel_changed: new godot.FakeSignal(),
    input_panel_submitted: new godot.FakeSignal(),
    input_panel_ended: new godot.FakeSignal(),
    window_minimized_changed: new godot.FakeSignal(),
  }
  for (const method of new Set([...Object.keys(defaults), ...Object.keys(impl)])) {
    // `{ method: undefined }`: an older add-on without that method.
    if (Object.hasOwn(impl, method) && impl[method] === undefined) continue
    // A signal object in `impl` replaces that signal.
    if (impl[method] instanceof godot.FakeSignal) {
      object[method] = impl[method]
      continue
    }
    object[method] = (...args) => {
      calls.push([method, ...args])
      return (impl[method] ?? defaults[method])(...args)
    }
  }
  // `{ signal: undefined }`: an older add-on without that signal.
  for (const [key, value] of Object.entries(impl)) if (value === undefined) delete object[key]
  godot.setExtensionSingleton('VueGodotDesktop', object)
  state().singletons.VueGodotDesktop = object
  bridge.resetNativeDesktopCache()
  return {
    calls,
    keychain,
    keychainControl,
    called: (method) => calls.filter(([name]) => name === method),
    emit(signal, ...args) {
      object[signal].emit(...args)
    },
    listeners: (signal) => object[signal].count,
  }
}
