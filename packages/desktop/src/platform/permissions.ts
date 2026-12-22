// Microphone permission as a PermissionAdapter: AVCaptureDevice on macOS. On
// Windows the add-on reads the system's switch for desktop programs: `denied`
// when it is off, else `granted`; Windows has no prompt, so a request answers
// with the same status, and an app that wants a consent asks for it itself.
// Other names are passed to the adapter that was registered before, if any.
import type { DevicePermissionDescriptor, DevicePermissionState, PermissionAdapter } from '@vue-godot/device'
import { nativeDesktop } from '../native/bridge.js'
import type { NativePermissionState } from '../native/bridge.js'
import { nativeFeatureError } from './errors.js'
import { DESKTOP_PLUGIN_NAME } from './secure-storage.js'

export function getMicrophonePermission(): NativePermissionState {
  return nativeDesktop.hasFeature('microphone-permission') ? nativeDesktop.microphoneStatus() : 'unknown'
}

/**
 * Ask for microphone access. The app needs `NSMicrophoneUsageDescription`
 * (export option privacy/microphone_usage_description); without it the
 * request fails with export-misconfiguration instead of letting macOS end
 * the process.
 */
export function requestMicrophonePermission(): Promise<NativePermissionState> {
  if (!nativeDesktop.hasFeature('microphone-permission')) {
    return Promise.reject(nativeFeatureError('microphone-permission'))
  }
  return new Promise((resolve, reject) => {
    let settled = false
    const disconnect = nativeDesktop.connect('microphone_permission_result', (status) => {
      if (settled) return
      settled = true
      disconnect()
      const text = String(status)
      resolve(text === 'granted' || text === 'denied' || text === 'prompt' ? text : 'unknown')
    })
    const result = nativeDesktop.microphoneRequest()
    if (!result.ok) {
      settled = true
      disconnect()
      reject(
        result.error === 'missing-usage-description'
          ? nativeFeatureError(
              'microphone-permission',
              'export-misconfiguration',
              'NSMicrophoneUsageDescription is missing: set the macOS export option privacy/microphone_usage_description.',
            )
          : nativeFeatureError('microphone-permission', 'unsupported-platform', result.error),
      )
    }
  })
}

export function createMicrophonePermissionAdapter(previous: PermissionAdapter | null): PermissionAdapter {
  return {
    capability: 'permissions',
    pluginName: previous ? `${DESKTOP_PLUGIN_NAME}+${previous.pluginName}` : DESKTOP_PLUGIN_NAME,
    queryPermission(descriptor: DevicePermissionDescriptor): DevicePermissionState | Promise<DevicePermissionState> {
      if (descriptor.name === 'microphone' && nativeDesktop.hasFeature('microphone-permission')) {
        return getMicrophonePermission()
      }
      return previous ? previous.queryPermission(descriptor) : 'unknown'
    },
    requestPermission(descriptor: DevicePermissionDescriptor): DevicePermissionState | Promise<DevicePermissionState> {
      if (descriptor.name === 'microphone' && nativeDesktop.hasFeature('microphone-permission')) {
        return requestMicrophonePermission()
      }
      return previous?.requestPermission ? previous.requestPermission(descriptor) : 'unknown'
    },
  }
}
