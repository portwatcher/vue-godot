import { createDeviceCapabilityError } from '@vue-godot/device'
import type { DeviceCapabilityError, DeviceCapabilityErrorCode } from '@vue-godot/device'
import { nativeDesktop } from '../native/bridge.js'
import { currentDesktopPlatform } from './os.js'

/** The error for a feature the native add-on implements on macOS only. */
export function nativeFeatureError(capability: string, code?: DeviceCapabilityErrorCode, message?: string): DeviceCapabilityError {
  if (code) return createDeviceCapabilityError(code, capability, message ? { message } : {})
  const platform = currentDesktopPlatform()
  if (platform === 'macos' && !nativeDesktop.isAvailable()) {
    return createDeviceCapabilityError('missing-plugin', capability, {
      message: `"${capability}" needs the vuegodot_desktop add-on (addons/vuegodot_desktop). Run \`vue-godot integrate --desktop\`.`,
    })
  }
  return createDeviceCapabilityError('unsupported-platform', capability, {
    message: `"${capability}" is not available on ${platform} with this version of @vue-godot/desktop.`,
  })
}
