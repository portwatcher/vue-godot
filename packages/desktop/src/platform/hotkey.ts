// System-wide hotkeys with press and release events (push-to-talk).
// macOS: Carbon RegisterEventHotKey through the add-on, no Accessibility or
// Input Monitoring permission. Since macOS 15 a hotkey needs Cmd or Ctrl.
// Windows: RegisterHotKey through the add-on; it reports only the press, so
// the add-on looks for the release every 20 ms while the hotkey is held.
// Linux: XGrabKey on an X server through the add-on. Wayland has none.
//
// Carbon answers noErr for a combination that an enabled macOS keyboard
// shortcut uses (Control+Space selects the previous input source when two or
// more are enabled); the system takes such a key and the hotkey never fires.
// The add-on (0.0.3+) checks the system shortcuts first and refuses them with
// reason `system-shortcut`, so that a refusal is never silent.
import { DeviceCapabilityError } from '@vue-godot/device'
import { nativeDesktop } from '../native/bridge.js'
import { modifierMask, parseAccelerator } from './accelerator.js'
import { nativeFeatureError } from './errors.js'
import { currentDesktopPlatform } from './os.js'

export interface GlobalHotkeyHandlers {
  onPress?: () => void
  onRelease?: () => void
}

export interface GlobalHotkey {
  readonly accelerator: string
  readonly id: number
  dispose(): void
}

/**
 * Why a hotkey cannot be registered:
 * - `needs-cmd-or-ctrl`: macOS 15+ refuses hotkeys with only Option or Shift.
 * - `unknown-key`: the add-on has no key code for the key.
 * - `system-shortcut`: an enabled macOS keyboard shortcut uses the combination
 *   (System Settings › Keyboard › Keyboard Shortcuts); the system would take the key.
 *   On Linux these are Ctrl+Alt+F1 to F12.
 * - `in-use`: the system refused it as registered already.
 * - `failed`: any other refusal; `status` has the system's code.
 */
export type GlobalHotkeyFailureReason = 'needs-cmd-or-ctrl' | 'unknown-key' | 'system-shortcut' | 'in-use' | 'failed'

/**
 * A refused hotkey. A DeviceCapabilityError (code `unsupported-platform`,
 * capability `global-hotkey`) with the reason and the accelerator.
 */
export class GlobalHotkeyError extends DeviceCapabilityError {
  readonly reason: GlobalHotkeyFailureReason
  readonly accelerator: string
  /** The macOS OSStatus, or the error code of Windows or the X server, 0 when there is none. */
  readonly status: number

  constructor(reason: GlobalHotkeyFailureReason, accelerator: string, status: number, message: string) {
    super('unsupported-platform', 'global-hotkey', { message })
    this.name = 'GlobalHotkeyError'
    this.reason = reason
    this.accelerator = accelerator
    this.status = status
    Object.setPrototypeOf(this, GlobalHotkeyError.prototype)
  }
}

export function isGlobalHotkeyError(value: unknown): value is GlobalHotkeyError {
  return value instanceof GlobalHotkeyError
}

export type GlobalHotkeyCheck =
  | { available: true }
  | { available: false; reason: GlobalHotkeyFailureReason; message: string }

const handlers = new Map<number, GlobalHotkeyHandlers>()
let disconnectSignal: (() => void) | null = null

function ensureDispatcher(): void {
  if (disconnectSignal) return
  disconnectSignal = nativeDesktop.connect('global_hotkey', (id, pressed) => {
    const entry = handlers.get(Number(id))
    if (!entry) return
    if (pressed === true) entry.onPress?.()
    else entry.onRelease?.()
  })
}

function nativeReason(error: string): GlobalHotkeyFailureReason {
  switch (error) {
    case 'unknown-key':
    case 'system-shortcut':
    case 'in-use':
      return error
    default:
      return 'failed'
  }
}

function failureMessage(accelerator: string, reason: GlobalHotkeyFailureReason, error: string, status: number): string {
  switch (reason) {
    case 'needs-cmd-or-ctrl':
      return `Global hotkey "${accelerator}" needs Cmd or Ctrl: macOS refuses hotkeys with only Option or Shift.`
    case 'system-shortcut':
      if (currentDesktopPlatform() === 'linux') {
        return `Global hotkey "${accelerator}" switches to another console on Linux: the X server takes the key, so the hotkey would never fire.`
      }
      return (
        `Global hotkey "${accelerator}" is a macOS keyboard shortcut that is turned on ` +
        '(System Settings › Keyboard › Keyboard Shortcuts; Control+Space selects the previous input source): ' +
        'the system takes the key, so the hotkey would never fire.'
      )
    default:
      return `Global hotkey "${accelerator}" could not be registered: ${error}${status ? ` (${status})` : ''}.`
  }
}

interface PreparedHotkey {
  key: string
  mask: number
}

function prepare(accelerator: string): PreparedHotkey | GlobalHotkeyError {
  const isMac = currentDesktopPlatform() === 'macos'
  const parsed = parseAccelerator(accelerator, isMac)
  const mask = modifierMask(parsed.modifiers)
  if (isMac && (mask & (2 | 8)) === 0) {
    return new GlobalHotkeyError('needs-cmd-or-ctrl', accelerator, 0, failureMessage(accelerator, 'needs-cmd-or-ctrl', '', 0))
  }
  return { key: parsed.key, mask }
}

function refusal(accelerator: string, error: string, status: number): GlobalHotkeyError {
  const reason = nativeReason(error)
  return new GlobalHotkeyError(reason, accelerator, status, failureMessage(accelerator, reason, error, status))
}

/**
 * Whether `accelerator` can work as a global hotkey, without registering it:
 * the Cmd-or-Ctrl rule and, with add-on 0.0.3+, the enabled macOS keyboard
 * shortcuts. Carbon's own refusals (`in-use`) show only at registration.
 * Throws a DeviceCapabilityError when the platform has no global hotkeys,
 * and a TypeError for an accelerator that does not parse.
 */
export function checkGlobalHotkey(accelerator: string): GlobalHotkeyCheck {
  if (!nativeDesktop.hasFeature('global-hotkey')) throw nativeFeatureError('global-hotkey')
  const prepared = prepare(accelerator)
  if (prepared instanceof GlobalHotkeyError) {
    return { available: false, reason: prepared.reason, message: prepared.message }
  }
  const checked = nativeDesktop.checkHotkey(prepared.key, prepared.mask)
  if (checked && !checked.ok) {
    const error = refusal(accelerator, checked.error, checked.code)
    return { available: false, reason: error.reason, message: error.message }
  }
  return { available: true }
}

/**
 * Register a system-wide hotkey. Throws a GlobalHotkeyError (with `reason`)
 * when the system would not deliver it, and a DeviceCapabilityError when the
 * platform has no global hotkeys.
 */
export function registerGlobalHotkey(accelerator: string, hotkeyHandlers: GlobalHotkeyHandlers): GlobalHotkey {
  if (!nativeDesktop.hasFeature('global-hotkey')) throw nativeFeatureError('global-hotkey')
  const prepared = prepare(accelerator)
  if (prepared instanceof GlobalHotkeyError) throw prepared
  const result = nativeDesktop.registerHotkey(prepared.key, prepared.mask)
  if (!result.ok) throw refusal(accelerator, result.error, result.code)
  ensureDispatcher()
  handlers.set(result.id, { ...hotkeyHandlers })
  let disposed = false
  return {
    accelerator,
    id: result.id,
    dispose() {
      if (disposed) return
      disposed = true
      handlers.delete(result.id)
      nativeDesktop.unregisterHotkey(result.id)
    },
  }
}

/** Unregister every hotkey this module registered (app shutdown). */
export function unregisterAllGlobalHotkeys(): void {
  for (const id of [...handlers.keys()]) {
    handlers.delete(id)
    nativeDesktop.unregisterHotkey(id)
  }
}

export function registeredGlobalHotkeyCount(): number {
  return nativeDesktop.isAvailable() ? nativeDesktop.hotkeyCount() : 0
}
