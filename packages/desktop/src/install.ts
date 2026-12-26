// installDesktop(): connect the desktop layer to the device registry.
import { ProjectSettings } from 'godot'
import { deviceCapabilities, registerDeviceCapability } from '@vue-godot/device'
import type { DeviceCapabilityStatus, PermissionAdapter } from '@vue-godot/device'
import { DESKTOP_FEATURES, getDesktopFeatureStatus, getDesktopFeatureStatuses } from './features.js'
import type { DesktopFeature } from './features.js'
import { nativeDesktop } from './native/bridge.js'
import { finishBackgroundLaunch } from './platform/app.js'
import { createDesktopFilesAdapter } from './platform/files.js'
import type { DesktopFilesOptions } from './platform/files.js'
import { unregisterAllGlobalHotkeys } from './platform/hotkey.js'
import { createDesktopMediaDevicesAdapter, createMicrophoneCaptureAdapter } from './platform/microphone-adapter.js'
import { createMicrophonePermissionAdapter } from './platform/permissions.js'
import { createFileSecureStorageAdapter } from './platform/file-secure-storage.js'
import type { FileSecureStorageOptions } from './platform/file-secure-storage.js'
import { DESKTOP_PLUGIN_NAME, createKeychainSecureStorageAdapter } from './platform/secure-storage.js'
import { scheduler } from './utils/scheduler.js'

export interface InstallDesktopOptions {
  /** Keychain service (or file name) for the secure-storage adapter. Default: the project name. */
  secureStorageService?: string
  /** Register a device secure-storage adapter. Default true where supported. */
  secureStorage?: boolean
  /**
   * `keychain` (default): the macOS Keychain, where the add-on has it.
   * `file`: a file in the user data directory, modes 0700/0600, on every
   * platform; it never calls the Keychain (see "Secure storage in a file").
   */
  secureStorageBackend?: 'keychain' | 'file'
  /** Options of the file backend (directory, wide-mode policy). */
  secureStorageFile?: FileSecureStorageOptions
  /** Fail a Keychain request with reason `timeout` after this many ms (0: no limit). Default 60 000. */
  secureStorageTimeoutMs?: number
  /**
   * false: a Keychain request that would need the "allow access" prompt fails
   * with reason `interaction-required` and shows nothing. Default true.
   */
  secureStorageAllowPrompt?: boolean
  /** Register the microphone permission adapter. Default true where supported. */
  microphonePermission?: boolean
  /**
   * Register the microphone for `startMicrophoneCapture()` of `@vue-godot/device` and for
   * `navigator.mediaDevices.getUserMedia({ audio: true })`. A media adapter that the app
   * registered before stays. Default true where supported.
   */
  microphoneCapture?: boolean
  /**
   * Register the file dialogs of the system for `pickFiles()` and `saveFile()` of
   * `@vue-godot/device/files`. An object sets their titles. Default true where supported.
   */
  files?: boolean | DesktopFilesOptions
}

export interface DesktopInstallation {
  readonly nativeVersion: string | null
  statuses(): Record<DesktopFeature, DeviceCapabilityStatus>
  uninstall(): void
}

let installation: DesktopInstallation | null = null

function defaultService(): string {
  try {
    return String(ProjectSettings.get_setting('application/config/name', 'vue-godot-app'))
  } catch {
    return 'vue-godot-app'
  }
}

/**
 * Register the desktop features with `@vue-godot/device` (so
 * `isSupported('tray')` and friends work), the Keychain as the
 * `secure-storage` adapter and the microphone permission adapter. Idempotent.
 */
export function installDesktop(options: InstallDesktopOptions = {}): DesktopInstallation {
  if (installation) return installation
  const cleanups: Array<() => void> = []
  for (const feature of DESKTOP_FEATURES) {
    if (feature === 'secure-storage') continue
    cleanups.push(
      registerDeviceCapability({
        capability: feature,
        pluginName: DESKTOP_PLUGIN_NAME,
        getStatus: () => getDesktopFeatureStatus(feature),
      }),
    )
  }
  if (options.secureStorage !== false && options.secureStorageBackend === 'file') {
    const adapter = createFileSecureStorageAdapter(options.secureStorageService ?? defaultService(), options.secureStorageFile)
    cleanups.push(registerDeviceCapability(adapter))
  } else if (options.secureStorage !== false && nativeDesktop.hasFeature('secure-storage')) {
    const adapter = createKeychainSecureStorageAdapter(options.secureStorageService ?? defaultService(), {
      timeoutMs: options.secureStorageTimeoutMs,
      allowPrompt: options.secureStorageAllowPrompt,
    })
    cleanups.push(registerDeviceCapability(adapter))
  }
  if (options.microphonePermission !== false && nativeDesktop.hasFeature('microphone-permission')) {
    const previous = deviceCapabilities.getAdapter('permissions') as PermissionAdapter | null
    const adapter = createMicrophonePermissionAdapter(previous && typeof previous.queryPermission === 'function' ? previous : null)
    const unregister = registerDeviceCapability(adapter)
    cleanups.push(() => {
      unregister()
      if (previous) registerDeviceCapability(previous)
    })
  }
  if (options.microphoneCapture !== false && nativeDesktop.hasFeature('microphone-capture')) {
    cleanups.push(registerDeviceCapability(createMicrophoneCaptureAdapter()))
    if (!deviceCapabilities.getAdapter('media-devices')) {
      cleanups.push(registerDeviceCapability(createDesktopMediaDevicesAdapter()))
    }
  }
  if (options.files !== false && !deviceCapabilities.getAdapter('files')) {
    cleanups.push(registerDeviceCapability(createDesktopFilesAdapter(typeof options.files === 'object' ? options.files : {})))
  }
  // End a background launch once the first frames are drawn.
  if (nativeDesktop.hasFeature('launch-in-background')) {
    cleanups.push(scheduler().after(300, () => finishBackgroundLaunch()))
  }
  installation = {
    nativeVersion: nativeDesktop.version(),
    statuses: getDesktopFeatureStatuses,
    uninstall() {
      unregisterAllGlobalHotkeys()
      for (const cleanup of cleanups.splice(0).reverse()) cleanup()
      installation = null
    },
  }
  return installation
}
