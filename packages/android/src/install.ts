import { createMobileInstaller, createMobileNative } from '@vue-godot/device/mobile'
import { DEEP_LINK_HELP, isServiceOn, readDeepLinkSettings, serviceSetting } from './settings.js'

export const ANDROID_PLUGIN_NAME = 'vuegodot_android'

/**
 * Connect the vuegodot_android add-on to `@vue-godot/device`. Call it once,
 * before the app mounts. On other platforms it registers nothing. Idempotent.
 */
export const installAndroid = createMobileInstaller({
  os: 'Android',
  packageName: '@vue-godot/android',
  pluginName: ANDROID_PLUGIN_NAME,
  native: createMobileNative('Android', 'VueGodotAndroid'),
  setup: {
    readDeepLinks: readDeepLinkSettings,
    isServiceOn,
    serviceHelp: (service) => `set ${serviceSetting(service)}=true`,
    deepLinkHelp: DEEP_LINK_HELP,
    customSchemesOnly: false,
    pluginHelp: `enable addons/${ANDROID_PLUGIN_NAME} in Project Settings > Plugins and export with gradle_build/use_gradle_build. Run \`vue-godot doctor\`.`,
  },
})
