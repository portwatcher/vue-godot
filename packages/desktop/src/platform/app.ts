// Application-level desktop behaviour: Dock icon (accessory mode), bringing
// the app to the front, handing the focus back, launch in the background.
import { DisplayServer } from 'godot'
import { nativeDesktop } from '../native/bridge.js'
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
