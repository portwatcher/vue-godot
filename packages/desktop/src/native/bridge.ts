// Typed access to the vuegodot_desktop GDExtension singleton.
//
// Until GodotJS exposes extension-class methods on the JS object, the
// singleton is reached through Object.call(). This file is the only place in
// the package that does so; everything else uses the typed functions below.
import { Callable, Engine } from 'godot'
import { packedStringArrayToStrings } from '@vue-godot/device'
import { readBoolean, readField, readNumber, readString } from '../utils/variant.js'

export const NATIVE_DESKTOP_SINGLETON = 'VueGodotDesktop'

/** Features the native add-on reports for the running platform. */
export type NativeDesktopFeature =
  | 'all-spaces'
  | 'accessory-mode'
  | 'real-hide'
  | 'activate-app'
  | 'launch-in-background'
  | 'keyboard-input'
  | 'nonactivating-window'
  | 'app-nap'
  | 'global-hotkey'
  | 'secure-storage'
  | 'microphone-permission'
  | 'launch-at-login'

export type NativeActivationPolicy = 'regular' | 'accessory' | 'prohibited'

export interface NativeResult {
  ok: boolean
  error: string
  code: number
}

export interface NativeLaunchInfo {
  ok: boolean
  launchInBackground: boolean
  finished: boolean
  prohibitedAtLaunch: boolean
  becameActiveAtLaunch: boolean
  yieldedAtLaunch: boolean
  previousApp: string
  activationPolicy: string
  exported: boolean
}

export type NativeLoginItemStatus =
  | 'enabled'
  | 'not-registered'
  | 'requires-approval'
  | 'not-found'
  | 'unsupported'

export type NativePermissionState = 'granted' | 'denied' | 'prompt' | 'unknown'

interface NativeObject {
  call(method: string, ...args: unknown[]): unknown
  connect(signal: string, callable: unknown): unknown
  disconnect(signal: string, callable: unknown): unknown
}

function isNativeObject(value: unknown): value is NativeObject {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return typeof record['call'] === 'function' && typeof record['connect'] === 'function'
}

let cached: NativeObject | null | undefined

function singleton(): NativeObject | null {
  if (cached !== undefined) return cached
  cached = null
  try {
    if (Engine.has_singleton(NATIVE_DESKTOP_SINGLETON)) {
      const value: unknown = Engine.get_singleton(NATIVE_DESKTOP_SINGLETON)
      cached = isNativeObject(value) ? value : null
    }
  } catch {
    cached = null
  }
  return cached
}

/** Forget the cached singleton (tests and editor reloads). */
export function resetNativeDesktopCache(): void {
  cached = undefined
  featureCache = undefined
}

function invoke(method: string, ...args: unknown[]): unknown {
  const target = singleton()
  return target ? target.call(method, ...args) : undefined
}

function result(value: unknown): NativeResult {
  if (value === undefined) return { ok: false, error: 'missing-plugin', code: 0 }
  return {
    ok: readBoolean(value, 'ok'),
    error: readString(value, 'error'),
    code: readNumber(value, 'code'),
  }
}

let featureCache: Set<NativeDesktopFeature> | undefined

export const nativeDesktop = {
  isAvailable(): boolean {
    return singleton() !== null
  },
  version(): string | null {
    const value = invoke('get_version')
    return value === undefined ? null : String(value)
  },
  platform(): string {
    const value = invoke('get_platform')
    return value === undefined ? 'missing-plugin' : String(value)
  },
  /** User-visible computer name; '' when unknown or without the add-on. */
  computerName(): string {
    const value = invoke('get_computer_name')
    return value === undefined || value === null ? '' : String(value)
  },
  features(): ReadonlySet<NativeDesktopFeature> {
    if (featureCache) return featureCache
    const names = packedStringArrayToStrings(invoke('get_supported_features'))
    featureCache = new Set(names as NativeDesktopFeature[])
    return featureCache
  },
  hasFeature(feature: NativeDesktopFeature): boolean {
    return this.features().has(feature)
  },

  setWindowAllSpaces(handle: number, enabled: boolean): boolean {
    return invoke('set_window_all_spaces', handle, enabled) === true
  },
  getWindowAllSpaces(handle: number): boolean {
    return invoke('get_window_all_spaces', handle) === true
  },
  orderOutWindow(handle: number): boolean {
    return invoke('order_out_window', handle) === true
  },
  orderFrontWindow(handle: number, makeKey: boolean): boolean {
    return invoke('order_front_window', handle, makeKey) === true
  },
  isWindowOnScreen(handle: number): boolean {
    return invoke('is_window_on_screen', handle) === true
  },
  setWindowNonactivating(handle: number, enabled: boolean): boolean {
    return invoke('set_window_nonactivating', handle, enabled) === true
  },

  setActivationPolicy(policy: NativeActivationPolicy): boolean {
    return invoke('set_activation_policy', policy) === true
  },
  getActivationPolicy(): NativeActivationPolicy | 'unsupported' {
    const value = String(invoke('get_activation_policy') ?? 'unsupported')
    return value === 'regular' || value === 'accessory' || value === 'prohibited' ? value : 'unsupported'
  },
  activateApp(): NativeResult & { wasActive: boolean } {
    const value = invoke('activate_app')
    return { ...result(value), wasActive: readBoolean(value, 'was_active') }
  },
  isAppActive(): boolean {
    return invoke('is_app_active') === true
  },
  setAppNapSuppressed(suppressed: boolean): boolean {
    return invoke('set_app_nap_suppressed', suppressed) === true
  },
  isAppNapSuppressed(): boolean {
    return invoke('is_app_nap_suppressed') === true
  },
  yieldFocus(): boolean {
    return invoke('yield_focus') === true
  },
  beginKeyboardInput(handle: number): NativeResult & { returnApp: string } {
    const value = invoke('begin_keyboard_input', handle)
    return { ...result(value), returnApp: readString(value, 'return_app') }
  },
  endKeyboardInput(handle: number, restorePreviousApp: boolean): NativeResult & { restored: boolean; app: string } {
    const value = invoke('end_keyboard_input', handle, restorePreviousApp)
    return { ...result(value), restored: readBoolean(value, 'restored'), app: readString(value, 'app') }
  },
  finishLaunch(): NativeLaunchInfo {
    return launchInfo(invoke('finish_launch'))
  },
  launchInfo(): NativeLaunchInfo {
    return launchInfo(invoke('get_launch_info'))
  },

  loginItemStatus(): NativeResult & { status: NativeLoginItemStatus } {
    const value = invoke('login_item_status')
    return { ...result(value), status: loginStatus(readString(value, 'status', 'unsupported')) }
  },
  setLoginItem(enabled: boolean): NativeResult & { status: NativeLoginItemStatus } {
    const value = invoke('login_item_set', enabled)
    return { ...result(value), status: loginStatus(readString(value, 'status', 'unsupported')) }
  },

  registerHotkey(key: string, modifiers: number): NativeResult & { id: number } {
    const value = invoke('hotkey_register', key, modifiers)
    return { ...result(value), id: readNumber(value, 'id') }
  },
  unregisterHotkey(id: number): boolean {
    return invoke('hotkey_unregister', id) === true
  },
  hotkeyCount(): number {
    return Number(invoke('hotkey_count') ?? 0)
  },

  keychainGet(service: string, account: string): NativeResult & { found: boolean; value: string | null } {
    const value = invoke('keychain_get', service, account)
    const found = readBoolean(value, 'found')
    return { ...result(value), found, value: found ? readString(value, 'value') : null }
  },
  keychainSet(service: string, account: string, secret: string): NativeResult {
    return result(invoke('keychain_set', service, account, secret))
  },
  keychainDelete(service: string, account: string): NativeResult & { deleted: boolean } {
    const value = invoke('keychain_delete', service, account)
    return { ...result(value), deleted: readBoolean(value, 'deleted') }
  },

  microphoneStatus(): NativePermissionState {
    return permissionState(invoke('microphone_status'))
  },
  microphoneRequest(): NativeResult & { status: NativePermissionState; pending: boolean } {
    const value = invoke('microphone_request')
    return { ...result(value), status: permissionState(readField(value, 'status')), pending: readBoolean(value, 'pending') }
  },

  /** Connect to a native signal; returns a disconnect function. */
  connect(
    signal: 'global_hotkey' | 'microphone_permission_result' | 'app_activation_changed',
    handler: (...args: unknown[]) => void,
  ): () => void {
    const target = singleton()
    if (!target) return () => undefined
    const callable = new Callable(Callable.create((...args: unknown[]) => handler(...args)))
    target.connect(signal, callable)
    let connected = true
    return () => {
      if (!connected) return
      connected = false
      try {
        target.disconnect(signal, callable)
      } catch {
        // The singleton is gone at shutdown.
      }
    }
  },
}

function launchInfo(value: unknown): NativeLaunchInfo {
  return {
    ok: readBoolean(value, 'ok'),
    launchInBackground: readBoolean(value, 'launch_in_background'),
    finished: readBoolean(value, 'finished'),
    prohibitedAtLaunch: readBoolean(value, 'prohibited_at_launch'),
    becameActiveAtLaunch: readBoolean(value, 'became_active_at_launch'),
    yieldedAtLaunch: readBoolean(value, 'yielded_at_launch'),
    previousApp: readString(value, 'previous_app'),
    activationPolicy: readString(value, 'activation_policy', 'unsupported'),
    exported: readBoolean(value, 'exported'),
  }
}

function loginStatus(value: string): NativeLoginItemStatus {
  switch (value) {
    case 'enabled':
    case 'not-registered':
    case 'requires-approval':
    case 'not-found':
      return value
    default:
      return 'unsupported'
  }
}

function permissionState(value: unknown): NativePermissionState {
  const text = String(value ?? 'unknown')
  return text === 'granted' || text === 'denied' || text === 'prompt' ? text : 'unknown'
}
