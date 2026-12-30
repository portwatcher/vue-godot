import { createDeviceCapabilityError } from '@vue-godot/device'
import type { DeviceCapabilityError, DeviceCapabilityErrorCode } from '@vue-godot/device'
import { nativeDesktop } from '../native/bridge.js'
import { currentDesktopPlatform } from './os.js'

/** Features that the add-on implements on Windows too. */
const WINDOWS_FEATURES: ReadonlySet<string> = new Set([
  'real-hide',
  'global-hotkey',
  'launch-at-login',
  'microphone-permission',
  'microphone-capture',
  'screen-state',
  'screen-capture',
])

/** Features that the add-on implements on Linux too; those of windows and keys only on an X server. */
const LINUX_FEATURES: ReadonlySet<string> = new Set(['real-hide', 'global-hotkey', 'microphone-permission', 'microphone-capture', 'screen-state'])

function isImplemented(capability: string): boolean {
  switch (currentDesktopPlatform()) {
    case 'macos':
      return true
    case 'windows':
      return WINDOWS_FEATURES.has(capability)
    case 'linux':
      return LINUX_FEATURES.has(capability)
    default:
      return false
  }
}

/** The error for a feature of the native add-on that is not available. */
export function nativeFeatureError(capability: string, code?: DeviceCapabilityErrorCode, message?: string): DeviceCapabilityError {
  if (code) return createDeviceCapabilityError(code, capability, message ? { message } : {})
  const platform = currentDesktopPlatform()
  if (isImplemented(capability) && !nativeDesktop.isAvailable()) {
    return createDeviceCapabilityError('missing-plugin', capability, {
      message: `"${capability}" needs the vuegodot_desktop add-on (addons/vuegodot_desktop). Run \`vue-godot integrate --desktop\`.`,
    })
  }
  return createDeviceCapabilityError('unsupported-platform', capability, {
    message: `"${capability}" is not available on ${platform} with this version of @vue-godot/desktop.`,
  })
}
