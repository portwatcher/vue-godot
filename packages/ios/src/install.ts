import { createMobileInstaller } from '@vue-godot/device/mobile'
import { deepLinks, isServiceOn, native, SCHEMES_SETTING } from './native.js'

export const IOS_PLUGIN_NAME = 'vuegodot_ios'

const EXPORT_OPTIONS = {
  camera: 'privacy/camera_usage_description',
  microphone: 'privacy/microphone_usage_description',
}

/**
 * Connect the vuegodot_ios add-on to `@vue-godot/device`. Call it once, before
 * the app mounts. On other platforms it registers nothing. Idempotent.
 */
export const installIos = createMobileInstaller({
  os: 'iOS',
  packageName: '@vue-godot/ios',
  pluginName: IOS_PLUGIN_NAME,
  native,
  setup: {
    readDeepLinks: deepLinks,
    isServiceOn,
    serviceHelp: (service) =>
      service === 'camera' || service === 'microphone'
        ? `write the reason that iOS shows to the user into ${EXPORT_OPTIONS[service]} of the export preset`
        : 'nothing is missing',
    deepLinkHelp: `set ${SCHEMES_SETTING}, enable addons/${IOS_PLUGIN_NAME} in Project Settings > Plugins`,
    customSchemesOnly: true,
    pluginHelp: `put addons/${IOS_PLUGIN_NAME} with its built libraries into the project and export again.`,
  },
})
