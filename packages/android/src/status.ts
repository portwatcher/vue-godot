import type { DeviceCapabilityState, DeviceCapabilityStatus } from '@vue-godot/device'
import { ANDROID_PLUGIN_NAME, nativeAndroid } from './native/bridge.js'
import { readDeepLinkSettings } from './settings.js'

export const ANDROID_FEATURES = ['browser-session', 'deep-links', 'secure-storage', 'insets', 'back'] as const

export type AndroidFeature = (typeof ANDROID_FEATURES)[number]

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
  return { capability, state: 'supported', pluginName: ANDROID_PLUGIN_NAME }
}

export function androidStatuses(): Record<AndroidFeature, DeviceCapabilityStatus> {
  const statuses = {} as Record<AndroidFeature, DeviceCapabilityStatus>
  for (const feature of ANDROID_FEATURES) statuses[feature] = androidStatus(feature)
  return statuses
}
