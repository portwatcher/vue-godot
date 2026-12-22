// Application-level desktop behaviour: Dock icon (accessory mode), bringing
// the app to the front, handing the focus back, launch in the background.
import { DisplayServer } from 'godot'
import { nativeDesktop } from '../native/bridge.js'
import { scheduler } from '../utils/scheduler.js'
import type { NativeLaunchInfo } from '../native/bridge.js'
import { nativeFeatureError } from './errors.js'

/**
 * Accessory mode: no Dock icon and no menu bar (macOS). It can change while
 * the app runs. Throws `unsupported-platform` elsewhere.
 */
export function setAccessoryMode(enabled: boolean): void {
  if (!nativeDesktop.hasFeature('accessory-mode')) throw nativeFeatureError('accessory-mode')
  if (!nativeDesktop.setActivationPolicy(enabled ? 'accessory' : 'regular')) {
    throw nativeFeatureError('accessory-mode', 'unsupported-platform', 'The system refused the activation policy.')
  }
}

export function isAccessoryMode(): boolean {
  return nativeDesktop.hasFeature('accessory-mode') && nativeDesktop.getActivationPolicy() === 'accessory'
}

export interface ActivateAppResult {
  /** The way the request was made. */
  method: 'native' | 'display-server'
  wasActive: boolean
}

/**
 * Bring the app to the front, for example after a browser sign-in. On macOS
 * the add-on asks for activation and, in an exported app, falls back to
 * Launch Services (the same path as a Dock click) when macOS 14+ refuses a
 * background self-activation. Elsewhere Godot's `window_move_to_foreground()`.
 */
export function activateApp(windowId = 0): ActivateAppResult {
  if (nativeDesktop.hasFeature('activate-app')) {
    const result = nativeDesktop.activateApp()
    return { method: 'native', wasActive: result.wasActive }
  }
  DisplayServer.window_move_to_foreground(windowId)
  return { method: 'display-server', wasActive: false }
}

export function isAppActive(): boolean {
  if (nativeDesktop.hasFeature('activate-app')) return nativeDesktop.isAppActive()
  try {
    return DisplayServer.window_is_focused(0)
  } catch {
    return false
  }
}

/** Give the focus back to the app that was in front before this one (macOS). */
export function yieldAppFocus(): boolean {
  return nativeDesktop.hasFeature('activate-app') ? nativeDesktop.yieldFocus() : false
}

/**
 * A mouse button is down over another program now: close an own popup then.
 * Windows, where Godot sees such a press only while one of the app's windows
 * has the focus; false elsewhere (Godot reports the press itself).
 */
export function isPointerPressedOutsideApp(): boolean {
  return nativeDesktop.hasFeature('pointer-outside-press') && nativeDesktop.isPointerPressedOutsideApp()
}

/** Subscribe to app activation changes (macOS). Returns an unsubscribe function. */
export function onAppActivationChange(handler: (active: boolean) => void): () => void {
  return nativeDesktop.connect('app_activation_changed', (active) => handler(active === true))
}

/**
 * End the launch phase of `vue_godot_desktop/macos/launch_in_background`: the
 * app gets its configured activation policy without taking the focus.
 * `installDesktop()` calls it after the first frames.
 */
export function finishBackgroundLaunch(): NativeLaunchInfo | null {
  return nativeDesktop.hasFeature('launch-in-background') ? nativeDesktop.finishLaunch() : null
}

export function getLaunchInfo(): NativeLaunchInfo | null {
  return nativeDesktop.isAvailable() ? nativeDesktop.launchInfo() : null
}

/**
 * Mouse and wheel input reaches the app's windows. During a background launch
 * (`vue_godot_desktop/macos/launch_in_background`) the app has the prohibited
 * policy and macOS delivers none, until `finishBackgroundLaunch()` (which
 * `installDesktop()` calls after the first frames) or the add-on's own 5 s
 * limit. Show a window that takes input (a pet) only once this is true.
 */
export function isDesktopInputReady(): boolean {
  if (!nativeDesktop.hasFeature('launch-in-background')) return true
  const info = nativeDesktop.launchInfo()
  return !info.launchInBackground || info.finished
}

/**
 * Resolves once isDesktopInputReady(): at once when it already is; then on the
 * add-on's launch_finished signal (0.0.4+), with an older add-on by a check
 * every 250 ms (at most 6 s, the add-on ends a launch after 5 s). With an
 * older add-on and no way to wait (no SceneTree and no setTimeout) it
 * resolves at once rather than never.
 */
export function whenDesktopInputReady(): Promise<void> {
  if (isDesktopInputReady()) return Promise.resolve()
  const signal = nativeDesktop.hasSignal('launch_finished')
  if (!signal && !scheduler().canSchedule()) return Promise.resolve()
  return new Promise((resolve) => {
    let done = false
    const cleanups: Array<() => void> = []
    const finish = () => {
      if (done) return
      done = true
      for (const cleanup of cleanups.splice(0)) cleanup()
      resolve()
    }
    if (signal) cleanups.push(nativeDesktop.connect('launch_finished', finish))
    let waited = 0
    const check = () => {
      if (done) return
      waited += 250
      if (isDesktopInputReady() || waited >= 6000) finish()
      else cleanups.push(scheduler().after(250, check))
    }
    cleanups.push(scheduler().after(250, check))
  })
}
