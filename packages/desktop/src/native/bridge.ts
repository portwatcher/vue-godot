// Typed access to the vuegodot_desktop GDExtension singleton.
//
// godot-js-runtime (0.1.0+) exports the singleton of every loaded GDExtension from the
// `godot` module and reflects its methods and signals as direct members. The
// package declares the members it uses here, because the pinned typings it
// builds against do not know project extensions. This file is the only place
// that touches the singleton; everything else uses `nativeDesktop`.
import * as godot from 'godot'
import { packedStringArrayToStrings } from '@vue-godot/device'
import type { MicrophoneDescription } from '@vue-godot/device/microphone-stream'
import { toList } from '../utils/collections.js'
import { connectSignal } from '../utils/signals.js'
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
  | 'nonactivating-input-panel'
  | 'nonactivating-window'
  | 'app-nap'
  | 'global-hotkey'
  | 'secure-storage'
  | 'microphone-permission'
  | 'launch-at-login'
  | 'keychain-interaction-control'
  | 'wheel-phases'
  | 'anchored-resize'
  | 'window-minimize-events'
  | 'tray-template-icon'
  | 'input-before-frame'
  | 'input-ends-pause'
  | 'screen-capture'
  | 'screen-state'
  | 'microphone-capture'
  | 'microphone-list'
  | 'click-region'
  | 'pointer-outside-press'
  | 'screen-capture-picker'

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
  /** The guard on Godot's start-without-Launch-Services activation is installed. */
  unbundledActivationGuarded: boolean
  /** Godot's start-without-Launch-Services activation was skipped during the launch. */
  unbundledActivationSkipped: boolean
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

export type NativeDesktopSignal =
  | 'global_hotkey'
  | 'microphone_permission_result'
  | 'app_activation_changed'
  | 'login_item_status_changed'
  | 'keychain_result'
  | 'window_space_placement'
  | 'window_wheel'
  | 'screen_capture_result'
  | 'screen_state_changed'
  | 'launch_finished'
  | 'microphone_capture_ready'
  | 'microphone_capture_started'
  | 'input_panel_changed'
  | 'input_panel_submitted'
  | 'input_panel_ended'
  | 'window_minimized_changed'

/** One Keychain request's outcome, from the keychain_result signal. */
export interface NativeKeychainResult extends NativeResult {
  operation: string
  found: boolean
  value: string | null
  deleted: boolean
  /**
   * The request ran without interaction and macOS would have had to ask the
   * user (errSecInteractionNotAllowed); no prompt was shown.
   */
  interactionRequired: boolean
}

/** What makes a native window see-through, read without a screen capture. */
export interface NativeWindowAppearance {
  /** NSWindow.isOpaque. */
  opaque: boolean
  /** Alpha of NSWindow.backgroundColor. */
  backgroundAlpha: number
  hasShadow: boolean
  /** NSWindow.alphaValue (the whole window's alpha). */
  alphaValue: number
  /** The content view layer's opaque flag; null without a layer. */
  layerOpaque: boolean | null
}

/**
 * Where the add-on stands with placing an all-Spaces window on the active
 * Space (macOS): `pending` while it retries, `placed` once it got there after
 * at least one retry, `recreate` when it asks for a new native window (see
 * DesktopWindow), `failed` when macOS kept the window off the active Space.
 */
export type NativeSpacePlacementStatus = 'idle' | 'pending' | 'placed' | 'recreate' | 'failed'

/** One window's placement, as the window_space_placement signal reports it. */
export interface NativeSpacePlacementResult {
  status: NativeSpacePlacementStatus
  /** Times the window was ordered in again in this placement. */
  attempts: number
  /** The app switched to the accessory policy for the placement. */
  accessorySwitch: boolean
}

/** A window's placement with its current state (getWindowSpacePlacement). */
export interface NativeWindowSpacePlacement extends NativeSpacePlacementResult {
  allSpaces: boolean
  onActiveSpace: boolean
  /** The temporary accessory switch is on now. */
  switchActive: boolean
}

/** The members of the `VueGodotDesktop` singleton (Dictionary results stay `unknown`). */
interface VueGodotDesktopSingleton {
  get_version(): string
  get_platform(): string
  get_computer_name(): string
  get_supported_features(): unknown
  set_window_all_spaces(handle: number, enabled: boolean): boolean
  get_window_all_spaces(handle: number): boolean
  order_out_window(handle: number): boolean
  order_front_window(handle: number, makeKey: boolean): boolean
  is_window_on_screen(handle: number): boolean
  set_window_nonactivating(handle: number, enabled: boolean): boolean
  is_window_on_active_space(handle: number): boolean
  is_window_nonactivating(handle: number): boolean
  get_window_number(handle: number): number
  get_window_appearance(handle: number): unknown
  get_window_space_placement(handle: number): unknown
  /** Windows (feature click-region). */
  set_window_click_region?(handle: number, enabled: boolean, points: unknown): boolean
  /** Windows (feature pointer-outside-press). */
  is_pointer_pressed_outside_app?(): boolean
  /** Add-on 0.0.3+ (feature wheel-phases). */
  set_window_wheel_events?(handle: number, enabled: boolean): boolean
  /** Add-on 0.0.3+ (feature anchored-resize). */
  set_window_size_anchored?(
    handle: number,
    width: number,
    height: number,
    anchorX: number,
    anchorY: number,
    keepOnScreen: boolean,
  ): unknown
  prepare_all_spaces_show(): boolean
  set_window_recreatable(handle: number, enabled: boolean): boolean
  set_activation_policy(policy: string): boolean
  get_activation_policy(): string
  activate_app(): unknown
  is_app_active(): boolean
  set_app_nap_suppressed(suppressed: boolean): boolean
  is_app_nap_suppressed(): boolean
  yield_focus(): boolean
  begin_keyboard_input(handle: number): unknown
  end_keyboard_input(handle: number, restorePreviousApp: boolean): unknown
  /** Add-on 0.0.5+ (feature nonactivating-input-panel). */
  begin_input_panel?(handle: number, options: Record<string, unknown>): unknown
  update_input_panel?(session: number, handle: number, options: Record<string, unknown>): boolean
  end_input_panel?(session: number): boolean
  /** Add-on 0.0.6+ (feature tray-template-icon). */
  set_status_indicator_template?(options: Record<string, unknown>): unknown
  finish_launch(): unknown
  get_launch_info(): unknown
  /** Name and executable: Windows only (feature launch-at-login there). */
  login_item_status(name?: string, executable?: string): unknown
  login_item_set(enabled: boolean, name?: string, executable?: string): unknown
  hotkey_register(key: string, modifiers: number): unknown
  /** Add-on 0.0.3+. */
  hotkey_check?(key: string, modifiers: number): unknown
  hotkey_unregister(id: number): boolean
  hotkey_count(): number
  keychain_get_async(service: string, account: string, allowInteraction?: boolean): number
  keychain_set_async(service: string, account: string, secret: string, allowInteraction?: boolean): number
  keychain_delete_async(service: string, account: string, allowInteraction?: boolean): number
  microphone_status(): string
  microphone_request(): unknown
  /** Add-on 0.0.4+ (feature microphone-capture). */
  microphone_capture_start?(options: Record<string, unknown>): unknown
  microphone_capture_stop?(): boolean
  microphone_capture_drain?(session: number): unknown
  microphone_capture_state?(): unknown
  /** Feature microphone-list. */
  microphone_devices?(): unknown
  /** Add-on 0.0.3+ (feature screen-state). */
  get_screen_state?(): unknown
  /** Add-on 0.0.3+ (feature screen-capture). */
  screen_capture_status?(): unknown
  screen_capture_request?(): unknown
  screen_capture_async?(options: Record<string, unknown>): number
  screen_capture_release?(): void
  /** Windows (feature screen-capture-picker). */
  screen_capture_pick?(owner: number): boolean
  readonly global_hotkey: unknown
  readonly microphone_permission_result: unknown
  readonly app_activation_changed: unknown
  readonly login_item_status_changed: unknown
  readonly keychain_result: unknown
  readonly window_space_placement: unknown
  readonly window_wheel?: unknown
  readonly screen_capture_result?: unknown
  readonly screen_state_changed?: unknown
  /** Add-on 0.0.4+. */
  readonly launch_finished?: unknown
  readonly microphone_capture_ready?: unknown
  readonly microphone_capture_started?: unknown
  readonly input_panel_changed?: unknown
  readonly input_panel_submitted?: unknown
  readonly input_panel_ended?: unknown
  readonly window_minimized_changed?: unknown
}

function isDesktopSingleton(value: unknown): value is VueGodotDesktopSingleton {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return typeof record['get_version'] === 'function' && typeof record['get_supported_features'] === 'function'
}

let cached: VueGodotDesktopSingleton | null | undefined
let warnedOldRuntime = false

function singleton(): VueGodotDesktopSingleton | null {
  if (cached !== undefined) return cached
  cached = null
  try {
    const value: unknown = (godot as unknown as Record<string, unknown>)[NATIVE_DESKTOP_SINGLETON]
    if (isDesktopSingleton(value)) cached = value
    else if (godot.Engine.has_singleton(NATIVE_DESKTOP_SINGLETON) && !warnedOldRuntime) {
      // Loaded, but this runtime (GodotJS 0.0.1) does not export extension singletons.
      warnedOldRuntime = true
      console.warn(
        `[vue-godot/desktop] ${NATIVE_DESKTOP_SINGLETON} is loaded, but this JavaScript runtime does not export it ` +
          'from the godot module; @vue-godot/desktop needs godot-js-runtime 0.1.0 or newer.',
      )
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

/** Run `use` on the singleton; `undefined` without the add-on. */
function withNative<T>(use: (desktop: VueGodotDesktopSingleton) => T): T | undefined {
  const target = singleton()
  return target ? use(target) : undefined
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
    const value = withNative((desktop) => desktop.get_version())
    return value === undefined ? null : String(value)
  },
  platform(): string {
    const value = withNative((desktop) => desktop.get_platform())
    return value === undefined ? 'missing-plugin' : String(value)
  },
  /** User-visible computer name; '' when unknown or without the add-on. */
  computerName(): string {
    const value = withNative((desktop) => desktop.get_computer_name())
    return value === undefined || value === null ? '' : String(value)
  },
  features(): ReadonlySet<NativeDesktopFeature> {
    if (featureCache) return featureCache
    const names = packedStringArrayToStrings(withNative((desktop) => desktop.get_supported_features()))
    featureCache = new Set(names as NativeDesktopFeature[])
    return featureCache
  },
  hasFeature(feature: NativeDesktopFeature): boolean {
    return this.features().has(feature)
  },

  setWindowAllSpaces(handle: number, enabled: boolean): boolean {
    return withNative((desktop) => desktop.set_window_all_spaces(handle, enabled)) === true
  },
  getWindowAllSpaces(handle: number): boolean {
    return withNative((desktop) => desktop.get_window_all_spaces(handle)) === true
  },
  orderOutWindow(handle: number): boolean {
    return withNative((desktop) => desktop.order_out_window(handle)) === true
  },
  orderFrontWindow(handle: number, makeKey: boolean): boolean {
    return withNative((desktop) => desktop.order_front_window(handle, makeKey)) === true
  },
  isWindowOnScreen(handle: number): boolean {
    return withNative((desktop) => desktop.is_window_on_screen(handle)) === true
  },
  setWindowNonactivating(handle: number, enabled: boolean): boolean {
    return withNative((desktop) => desktop.set_window_nonactivating(handle, enabled)) === true
  },
  /** NSWindow.isOnActiveSpace: the window is shown on the Space the user sees. */
  isWindowOnActiveSpace(handle: number): boolean {
    return withNative((desktop) => desktop.is_window_on_active_space(handle)) === true
  },
  /** The window does not activate the app when clicked (see setWindowNonactivating). */
  isWindowNonactivating(handle: number): boolean {
    return withNative((desktop) => desktop.is_window_nonactivating(handle)) === true
  },
  /** NSWindow.windowNumber: the window list's kCGWindowNumber; 0 without a native window. */
  getWindowNumber(handle: number): number {
    return Number(withNative((desktop) => desktop.get_window_number(handle)) ?? 0)
  },
  /** isOpaque, background alpha, shadow and layer flag of the native window; null if there is none. */
  getWindowAppearance(handle: number): NativeWindowAppearance | null {
    const value = withNative((desktop) => desktop.get_window_appearance(handle))
    if (!readBoolean(value, 'found')) return null
    const layer = readField(value, 'layer_opaque')
    return {
      opaque: readBoolean(value, 'opaque'),
      backgroundAlpha: readNumber(value, 'background_alpha'),
      hasShadow: readBoolean(value, 'has_shadow'),
      alphaValue: readNumber(value, 'alpha_value'),
      layerOpaque: typeof layer === 'boolean' ? layer : null,
    }
  },
  /**
   * Before Godot makes a new all-Spaces window (macOS): switch to the accessory
   * policy for its placement while the app has the regular policy and is not
   * active, because macOS decides at the first order-in whether a window may
   * join another app's full-screen Space. True while that switch is on.
   */
  prepareAllSpacesShow(): boolean {
    return withNative((desktop) => desktop.prepare_all_spaces_show()) === true
  },
  /**
   * The app can make this native window anew (DesktopWindow does for every
   * window but the main one): only such a window gets the new native window
   * of a placement ("recreate").
   */
  setWindowRecreatable(handle: number, enabled: boolean): boolean {
    return withNative((desktop) => desktop.set_window_recreatable(handle, enabled)) === true
  },
  /** Report the window's scroll and magnify events as window_wheel (feature wheel-phases). */
  setWindowWheelEvents(handle: number, enabled: boolean): boolean {
    return withNative((desktop) => desktop.set_window_wheel_events?.(handle, enabled)) === true
  },
  /**
   * Content size in points with the anchor (fractions from the top-left)
   * kept in place, in one frame change (feature anchored-resize).
   */
  setWindowSizeAnchored(
    handle: number,
    size: { width: number; height: number },
    anchor: { x: number; y: number },
    keepOnScreen: boolean,
  ): NativeResult {
    const value = withNative((desktop) =>
      desktop.set_window_size_anchored?.(handle, size.width, size.height, anchor.x, anchor.y, keepOnScreen),
    )
    return result(value)
  },
  /** How the add-on placed an all-Spaces window on the active Space; null without a native window. */
  getWindowSpacePlacement(handle: number): NativeWindowSpacePlacement | null {
    const value = withNative((desktop) => desktop.get_window_space_placement(handle))
    if (!readBoolean(value, 'found')) return null
    return {
      ...readSpacePlacementResult(value),
      allSpaces: readBoolean(value, 'all_spaces'),
      onActiveSpace: readBoolean(value, 'on_active_space'),
      switchActive: readBoolean(value, 'switch_active'),
    }
  },

  setActivationPolicy(policy: NativeActivationPolicy): boolean {
    return withNative((desktop) => desktop.set_activation_policy(policy)) === true
  },
  getActivationPolicy(): NativeActivationPolicy | 'unsupported' {
    const value = String(withNative((desktop) => desktop.get_activation_policy()) ?? 'unsupported')
    return value === 'regular' || value === 'accessory' || value === 'prohibited' ? value : 'unsupported'
  },
  activateApp(): NativeResult & { wasActive: boolean } {
    const value = withNative((desktop) => desktop.activate_app())
    return { ...result(value), wasActive: readBoolean(value, 'was_active') }
  },
  isAppActive(): boolean {
    return withNative((desktop) => desktop.is_app_active()) === true
  },
  setAppNapSuppressed(suppressed: boolean): boolean {
    return withNative((desktop) => desktop.set_app_nap_suppressed(suppressed)) === true
  },
  isAppNapSuppressed(): boolean {
    return withNative((desktop) => desktop.is_app_nap_suppressed()) === true
  },
  yieldFocus(): boolean {
    return withNative((desktop) => desktop.yield_focus()) === true
  },
  beginKeyboardInput(handle: number): NativeResult & { returnApp: string } {
    const value = withNative((desktop) => desktop.begin_keyboard_input(handle))
    return { ...result(value), returnApp: readString(value, 'return_app') }
  },
  endKeyboardInput(handle: number, restorePreviousApp: boolean): NativeResult & { restored: boolean; app: string } {
    const value = withNative((desktop) => desktop.end_keyboard_input(handle, restorePreviousApp))
    return { ...result(value), restored: readBoolean(value, 'restored'), app: readString(value, 'app') }
  },
  beginInputPanel(handle: number, options: Record<string, unknown>): NativeResult & { session: number } {
    const value = withNative((desktop) => desktop.begin_input_panel?.(handle, options))
    return { ...result(value), session: readNumber(value, 'session') }
  },
  updateInputPanel(session: number, handle: number, options: Record<string, unknown>): boolean {
    return withNative((desktop) => desktop.update_input_panel?.(session, handle, options)) === true
  },
  endInputPanel(session: number): boolean {
    return withNative((desktop) => desktop.end_input_panel?.(session)) === true
  },
  setStatusIndicatorTemplate(options: {
    template: boolean
    tooltip?: string
    rect?: { x: number; y: number; width: number; height: number }
    scale?: number
    displayScale?: number
  }): NativeResult & { widthPt: number; heightPt: number } {
    const payload: Record<string, unknown> = { template: options.template }
    if (options.tooltip !== undefined) payload['tooltip'] = options.tooltip
    if (options.scale !== undefined) payload['scale'] = options.scale
    if (options.displayScale !== undefined) payload['display_scale'] = options.displayScale
    if (options.rect) {
      payload['x'] = options.rect.x
      payload['y'] = options.rect.y
      payload['width'] = options.rect.width
      payload['height'] = options.rect.height
    }
    const value = withNative((desktop) => desktop.set_status_indicator_template?.(payload))
    return {
      ...result(value),
      widthPt: readNumber(value, 'width_pt'),
      heightPt: readNumber(value, 'height_pt'),
    }
  },
  finishLaunch(): NativeLaunchInfo {
    return launchInfo(withNative((desktop) => desktop.finish_launch()))
  },
  launchInfo(): NativeLaunchInfo {
    return launchInfo(withNative((desktop) => desktop.get_launch_info()))
  },

  // `entry`: Windows only; an add-on for macOS may not take the arguments.
  loginItemStatus(entry?: NativeLoginEntry): NativeResult & { status: NativeLoginItemStatus } {
    const value = withNative((desktop) =>
      entry ? desktop.login_item_status(entry.name, entry.executable) : desktop.login_item_status(),
    )
    return { ...result(value), status: loginStatus(readString(value, 'status', 'unsupported')) }
  },
  setLoginItem(enabled: boolean, entry?: NativeLoginEntry): NativeResult & { status: NativeLoginItemStatus } {
    const value = withNative((desktop) =>
      entry ? desktop.login_item_set(enabled, entry.name, entry.executable) : desktop.login_item_set(enabled),
    )
    return { ...result(value), status: loginStatus(readString(value, 'status', 'unsupported')) }
  },

  registerHotkey(key: string, modifiers: number): NativeResult & { id: number } {
    const value = withNative((desktop) => desktop.hotkey_register(key, modifiers))
    return { ...result(value), id: readNumber(value, 'id') }
  },
  /** Whether a hotkey could work, without registering it; null with an add-on that cannot tell. */
  checkHotkey(key: string, modifiers: number): NativeResult | null {
    const value = withNative((desktop) => (desktop.hotkey_check ? desktop.hotkey_check(key, modifiers) : undefined))
    return value === undefined ? null : result(value)
  },
  unregisterHotkey(id: number): boolean {
    return withNative((desktop) => desktop.hotkey_unregister(id)) === true
  },
  hotkeyCount(): number {
    return Number(withNative((desktop) => desktop.hotkey_count()) ?? 0)
  },

  // Keychain calls return a request id at once (0: not available) and answer
  // with keychain_result(id, result) on a later main-loop iteration.
  // allowInteraction false (add-on 0.0.4+, keychain-interaction-control): a
  // request that would need a prompt answers interaction_required instead.
  // An older add-on takes no third argument; callers check the feature.
  keychainGetAsync(service: string, account: string, allowInteraction = true): number {
    return Number(
      withNative((desktop) =>
        allowInteraction ? desktop.keychain_get_async(service, account) : desktop.keychain_get_async(service, account, false),
      ) ?? 0,
    )
  },
  keychainSetAsync(service: string, account: string, secret: string, allowInteraction = true): number {
    return Number(
      withNative((desktop) =>
        allowInteraction ? desktop.keychain_set_async(service, account, secret) : desktop.keychain_set_async(service, account, secret, false),
      ) ?? 0,
    )
  },
  keychainDeleteAsync(service: string, account: string, allowInteraction = true): number {
    return Number(
      withNative((desktop) =>
        allowInteraction ? desktop.keychain_delete_async(service, account) : desktop.keychain_delete_async(service, account, false),
      ) ?? 0,
    )
  },

  microphoneStatus(): NativePermissionState {
    return permissionState(withNative((desktop) => desktop.microphone_status()))
  },
  microphoneRequest(): NativeResult & { status: NativePermissionState; pending: boolean } {
    const value = withNative((desktop) => desktop.microphone_request())
    return { ...result(value), status: permissionState(readField(value, 'status')), pending: readBoolean(value, 'pending') }
  },

  // Screen capture: the status needs no prompt; a picture answers with
  // screen_capture_result(id, result) (request id 0: not possible here).
  screenCaptureStatus(): NativeScreenCaptureStatus {
    return screenCaptureStatus(withNative((desktop) => desktop.screen_capture_status?.()))
  },
  screenCaptureRequest(): NativeScreenCaptureStatus {
    return screenCaptureStatus(withNative((desktop) => desktop.screen_capture_request?.()))
  },
  screenCaptureAsync(options: Record<string, unknown>): number {
    return Number(withNative((desktop) => desktop.screen_capture_async?.(options)) ?? 0)
  },
  microphoneCaptureStart(options: Record<string, unknown>): unknown {
    return withNative((desktop) => desktop.microphone_capture_start?.(options))
  },
  microphoneCaptureStop(): boolean {
    return withNative((desktop) => desktop.microphone_capture_stop?.()) === true
  },
  // Everything ready for `session`, in order: blocks and events.
  microphoneCaptureDrain(session: number): unknown {
    return withNative((desktop) => desktop.microphone_capture_drain?.(session))
  },
  microphoneCaptureState(): unknown {
    return withNative((desktop) => desktop.microphone_capture_state?.())
  },
  // The standard one first. Opens none and asks for nothing.
  microphoneDevices(): MicrophoneDescription[] {
    const devices = toList(withNative((desktop) => desktop.microphone_devices?.()))
    return devices.map((device) => ({ id: readString(device, 'id'), name: readString(device, 'name') }))
  },
  screenState(): unknown {
    return withNative((desktop) => desktop.get_screen_state?.())
  },
  screenCapturePick(owner: number): boolean {
    return withNative((desktop) => desktop.screen_capture_pick?.(owner)) === true
  },
  /** `points`: a PackedVector2Array in window pixels; empty: no input at all. */
  setWindowClickRegion(handle: number, enabled: boolean, points: unknown): boolean {
    return withNative((desktop) => desktop.set_window_click_region?.(handle, enabled, points)) === true
  },
  isPointerPressedOutsideApp(): boolean {
    return withNative((desktop) => desktop.is_pointer_pressed_outside_app?.()) === true
  },
  screenCaptureRelease(): void {
    withNative((desktop) => desktop.screen_capture_release?.())
  },

  /** The add-on has this signal (newer add-ons add signals). */
  hasSignal(signal: NativeDesktopSignal): boolean {
    const target = singleton()
    return target ? (target as unknown as Record<string, unknown>)[signal] !== undefined : false
  },

  /** Connect to a native signal; returns a disconnect function. */
  connect(signal: NativeDesktopSignal, handler: (...args: never[]) => void): () => void {
    const target = singleton()
    return target ? connectSignal(target[signal], handler) : () => undefined
  },
}

/** Read the Dictionary that keychain_result carries. */
export function readKeychainResult(value: unknown): NativeKeychainResult {
  const found = readBoolean(value, 'found')
  return {
    ...result(value),
    operation: readString(value, 'operation'),
    found,
    value: found ? readString(value, 'value') : null,
    deleted: readBoolean(value, 'deleted'),
    interactionRequired: readBoolean(value, 'interaction_required'),
  }
}

/** The Windows Run entry; an empty executable means this program. */
export interface NativeLoginEntry {
  name: string
  executable: string
}

export interface NativeScreenCaptureStatus {
  supported: boolean
  granted: boolean
  /** The system's picker is open (Windows). */
  selecting: boolean
  /** This run asked for the permission. */
  requested: boolean
}

function screenCaptureStatus(value: unknown): NativeScreenCaptureStatus {
  return {
    supported: readBoolean(value, 'supported'),
    granted: readBoolean(value, 'granted'),
    selecting: readBoolean(value, 'selecting'),
    requested: readBoolean(value, 'requested'),
  }
}

/** One scroll or magnify event, from the window_wheel signal. */
export interface NativeWheelInfo {
  kind: 'scroll' | 'magnify'
  /** Lines (scroll without precise deltas), points (precise), unused for magnify. */
  dx: number
  dy: number
  precise: boolean
  magnification: number
  phase: string
  momentum: string
  inverted: boolean
  shift: boolean
  ctrl: boolean
  alt: boolean
  meta: boolean
  /** Points from the top-left of the window content (window/wheel.ts scales to Godot's pixels). */
  x: number
  y: number
}

/** Read the Dictionary that window_wheel carries. */
export function readWheelInfo(value: unknown): NativeWheelInfo {
  return {
    kind: readString(value, 'kind') === 'magnify' ? 'magnify' : 'scroll',
    dx: readNumber(value, 'dx'),
    dy: readNumber(value, 'dy'),
    precise: readBoolean(value, 'precise'),
    magnification: readNumber(value, 'magnification'),
    phase: readString(value, 'phase', 'none'),
    momentum: readString(value, 'momentum', 'none'),
    inverted: readBoolean(value, 'inverted'),
    shift: readBoolean(value, 'shift'),
    ctrl: readBoolean(value, 'ctrl'),
    alt: readBoolean(value, 'alt'),
    meta: readBoolean(value, 'meta'),
    x: readNumber(value, 'x'),
    y: readNumber(value, 'y'),
  }
}

/** Read the Dictionary that window_space_placement carries. */
export function readSpacePlacementResult(value: unknown): NativeSpacePlacementResult {
  const status = readString(value, 'status')
  return {
    status:
      status === 'pending' || status === 'placed' || status === 'recreate' || status === 'failed' ? status : 'idle',
    attempts: readNumber(value, 'attempts'),
    accessorySwitch: readBoolean(value, 'accessory_switch'),
  }
}

function launchInfo(value: unknown): NativeLaunchInfo {
  return {
    ok: readBoolean(value, 'ok'),
    launchInBackground: readBoolean(value, 'launch_in_background'),
    finished: readBoolean(value, 'finished'),
    prohibitedAtLaunch: readBoolean(value, 'prohibited_at_launch'),
    becameActiveAtLaunch: readBoolean(value, 'became_active_at_launch'),
    yieldedAtLaunch: readBoolean(value, 'yielded_at_launch'),
    unbundledActivationGuarded: readBoolean(value, 'unbundled_activation_guarded'),
    unbundledActivationSkipped: readBoolean(value, 'unbundled_activation_skipped'),
    previousApp: readString(value, 'previous_app'),
    activationPolicy: readString(value, 'activation_policy', 'unsupported'),
    exported: readBoolean(value, 'exported'),
  }
}

/** Map the add-on's status text to a typed status (unknown text: 'unsupported'). */
export function loginStatus(value: string): NativeLoginItemStatus {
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
