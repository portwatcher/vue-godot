import type { DeviceCapabilityState, DeviceCapabilityStatus } from '@vue-godot/device'
import { ANDROID_PLUGIN_NAME, nativeAndroid } from './native/bridge.js'
import { isServiceOn, readDeepLinkSettings, serviceSetting } from './settings.js'
import type { AndroidService } from './settings.js'

export const ANDROID_FEATURES = [
  'browser-session',
  'deep-links',
  'secure-storage',
  'insets',
  'back',
  'files',
  'share',
  'permissions',
  'microphone-capture',
  'media-devices',
  'camera',
  'audio-session',
  'system',
  'network',
  'haptics',
  'sensors',
  'notifications',
] as const

export type AndroidFeature = (typeof ANDROID_FEATURES)[number]

/** Services that add a permission to the app: off until the project turns them on. */
const SERVICES: Partial<Record<AndroidFeature, { service: AndroidService; permission?: string }>> = {
  'microphone-capture': { service: 'microphone', permission: 'microphone' },
  // getUserMedia() asks for the permission itself.
  'media-devices': { service: 'microphone' },
  // openCamera() too.
  camera: { service: 'camera' },
  network: { service: 'network_state' },
  notifications: { service: 'notifications', permission: 'notifications' },
}

export function androidStatus<TFeature extends AndroidFeature>(capability: TFeature): DeviceCapabilityStatus<TFeature> {
  const problem = (state: DeviceCapabilityState, message: string) => ({ capability, state, message })
  if (!nativeAndroid.isAndroid()) {
    return problem('unsupported-platform', `"${capability}" of @vue-godot/android works only on Android.`)
  }
  if (!nativeAndroid.isAvailable()) {
    return problem(
      'missing-plugin',
      `"${capability}" needs the ${ANDROID_PLUGIN_NAME} add-on: enable addons/${ANDROID_PLUGIN_NAME} in Project Settings > Plugins and export with gradle_build/use_gradle_build. Run \`vue-godot doctor\`.`,
    )
  }
  if (capability === 'deep-links') {
    const { schemes, hosts } = readDeepLinkSettings()
    if (schemes.length + hosts.length === 0) {
      return problem(
        'export-misconfiguration',
        'No link opens this app: set vue_godot_android/deep_links/schemes or vue_godot_android/deep_links/hosts and export again.',
      )
    }
  }
  const needs = SERVICES[capability]
  if (needs && !isServiceOn(needs.service)) {
    return problem('export-misconfiguration', `"${capability}" is off: set ${serviceSetting(needs.service)}=true and export again.`)
  }
  if (needs?.permission && nativeAndroid.queryPermission(needs.permission) !== 'granted') {
    return problem('permission-denied', `The user has not allowed "${needs.permission}": call requestDevicePermission('${needs.permission}').`)
  }
  return { capability, state: 'supported', pluginName: ANDROID_PLUGIN_NAME }
}

export function androidStatuses(): Record<AndroidFeature, DeviceCapabilityStatus> {
  const statuses = {} as Record<AndroidFeature, DeviceCapabilityStatus>
  for (const feature of ANDROID_FEATURES) statuses[feature] = androidStatus(feature)
  return statuses
}
