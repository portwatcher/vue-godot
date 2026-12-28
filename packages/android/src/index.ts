export { ANDROID_PLUGIN_NAME, installAndroid } from './install.js'
export { readDeepLinkSettings } from './settings.js'
export { isDeepLinkConfigured, MOBILE_FEATURES as ANDROID_FEATURES } from '@vue-godot/device/mobile'
export type {
  DeepLinkSettings,
  InstallMobileOptions as InstallAndroidOptions,
  MobileFeature as AndroidFeature,
  MobileInstallation as AndroidInstallation,
} from '@vue-godot/device/mobile'
