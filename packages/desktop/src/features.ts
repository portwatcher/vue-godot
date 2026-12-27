// Per-feature support status, in the device package's status shape.
import { DisplayServer } from 'godot'
import type { DeviceCapabilityStatus } from '@vue-godot/device'
import { nativeDesktop } from './native/bridge.js'
import { nativeFeatureError } from './platform/errors.js'
import { getDeviceNameInfo } from './platform/device-name.js'
import { currentDesktopPlatform, isExportedApp } from './platform/os.js'
import { DESKTOP_PLUGIN_NAME } from './platform/secure-storage.js'
import { isTraySupported } from './tray/tray.js'
import { desktopSettingIssues, readDesktopSettings } from './window/settings.js'
import { displayServerName } from './window/screens.js'

export const DESKTOP_FEATURES = [
  'transparent-window',
  'always-on-top',
  'window-position',
  'window-drag',
  'mouse-passthrough',
  'tray',
  'all-spaces',
  'accessory-mode',
  'real-hide',
  'launch-in-background',
  'keyboard-input',
  'nonactivating-input-panel',
  'nonactivating-window',
  'activate-app',
  'launch-at-login',
  'global-hotkey',
  'secure-storage',
  'microphone-permission',
  'device-name',
  'keychain-interaction-control',
  'wheel-phases',
  'anchored-resize',
  'window-minimize-events',
  'tray-template-icon',
  'input-before-frame',
  'input-ends-pause',
  'screen-capture',
  'screen-state',
  'microphone-capture',
] as const

export type DesktopFeature = (typeof DESKTOP_FEATURES)[number]

const PASSTHROUGH_SERVERS = new Set(['macOS', 'Windows', 'X11', 'Wayland'])

/** Features that need no window: they work in a headless run too. */
const PROCESS_FEATURES = new Set<DesktopFeature>([
  'secure-storage',
  'keychain-interaction-control',
  'microphone-permission',
  'launch-at-login',
  'device-name',
  'screen-capture',
  'microphone-capture',
])

function supported(capability: DesktopFeature, pluginName?: string): DeviceCapabilityStatus {
  return pluginName ? { capability, state: 'supported', pluginName } : { capability, state: 'supported' }
}

function unsupported(capability: DesktopFeature, message: string): DeviceCapabilityStatus {
  return { capability, state: 'unsupported-platform', message }
}

function fromNative(capability: DesktopFeature): DeviceCapabilityStatus {
  if (nativeDesktop.hasFeature(capability as never)) return supported(capability, DESKTOP_PLUGIN_NAME)
  const error = nativeFeatureError(capability)
  return { capability, state: error.code, message: error.message }
}

export function getDesktopFeatureStatus(feature: DesktopFeature): DeviceCapabilityStatus {
  const server = displayServerName()
  const platform = currentDesktopPlatform()
  if ((server === 'headless' || server === '') && !PROCESS_FEATURES.has(feature)) {
    return unsupported(feature, 'No display server (headless run).')
  }
  switch (feature) {
    case 'transparent-window': {
      if (!DisplayServer.is_window_transparency_available()) {
        return unsupported(feature, 'The renderer or compositor gives no per-pixel transparency.')
      }
      const issue = desktopSettingIssues(readDesktopSettings(), { transparent: true }).find((entry) => entry.severity === 'error')
      return issue ? { capability: feature, state: 'export-misconfiguration', message: issue.message } : supported(feature)
    }
    case 'always-on-top':
    case 'window-position':
      return server === 'Wayland' ? unsupported(feature, 'Wayland does not let clients place windows or keep them on top.') : supported(feature)
    case 'window-drag':
      return DisplayServer.has_feature(DisplayServer.Feature.FEATURE_WINDOW_DRAG) ? supported(feature) : supported(feature)
    case 'mouse-passthrough':
      return PASSTHROUGH_SERVERS.has(server) ? supported(feature) : unsupported(feature, `No passthrough on ${server}.`)
    case 'tray':
      return isTraySupported() ? supported(feature) : unsupported(feature, `No status indicator on ${server}.`)
    case 'activate-app':
      return nativeDesktop.hasFeature('activate-app') ? supported(feature, DESKTOP_PLUGIN_NAME) : supported(feature)
    case 'launch-at-login':
      if (platform === 'linux') {
        return isExportedApp()
          ? supported(feature)
          : { capability: feature, state: 'export-misconfiguration', message: 'Launch at login works only in an exported app.' }
      }
      if (nativeDesktop.hasFeature('launch-at-login') && !isExportedApp()) {
        return {
          capability: feature,
          state: 'export-misconfiguration',
          message: 'Launch at login works only in an exported app (macOS: also signed), not in an editor run.',
          pluginName: DESKTOP_PLUGIN_NAME,
        }
      }
      return fromNative(feature)
    case 'device-name':
      try {
        getDeviceNameInfo()
        return platform === 'macos' ? supported(feature, DESKTOP_PLUGIN_NAME) : supported(feature)
      } catch (error) {
        const code = (error as { code?: DeviceCapabilityStatus['state'] }).code ?? 'unsupported-platform'
        return { capability: feature, state: code, message: error instanceof Error ? error.message : String(error) }
      }
    default:
      return fromNative(feature)
  }
}

export function getDesktopFeatureStatuses(): Record<DesktopFeature, DeviceCapabilityStatus> {
  const statuses = {} as Record<DesktopFeature, DeviceCapabilityStatus>
  for (const feature of DESKTOP_FEATURES) statuses[feature] = getDesktopFeatureStatus(feature)
  return statuses
}
