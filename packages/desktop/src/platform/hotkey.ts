// System-wide hotkeys with press and release events (push-to-talk).
// macOS: Carbon RegisterEventHotKey through the add-on, no Accessibility or
// Input Monitoring permission. Since macOS 15 a hotkey needs Cmd or Ctrl.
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

export function registerGlobalHotkey(accelerator: string, hotkeyHandlers: GlobalHotkeyHandlers): GlobalHotkey {
  if (!nativeDesktop.hasFeature('global-hotkey')) throw nativeFeatureError('global-hotkey')
  const parsed = parseAccelerator(accelerator, currentDesktopPlatform() === 'macos')
  const mask = modifierMask(parsed.modifiers)
  if ((mask & (2 | 8)) === 0) {
    throw nativeFeatureError(
      'global-hotkey',
      'unsupported-platform',
      `Global hotkey "${accelerator}" needs Cmd or Ctrl: macOS refuses hotkeys with only Option or Shift.`,
    )
  }
  const result = nativeDesktop.registerHotkey(parsed.key, mask)
  if (!result.ok) {
    throw nativeFeatureError(
      'global-hotkey',
      'unsupported-platform',
      `Global hotkey "${accelerator}" could not be registered: ${result.error}${result.code ? ` (${result.code})` : ''}.`,
    )
  }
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
