// The add-on's project settings, as exported with the app. The export plugin
// (addon/vuegodot_android/plugin.gd) writes them into the manifest.
import { ProjectSettings } from 'godot'
import { packedStringArrayToStrings } from '@vue-godot/device'
import type { DeepLinkSettings, MobileService } from '@vue-godot/device/mobile'

const LINKS = 'vue_godot_android/deep_links'

function readStrings(name: string): string[] {
  const value: unknown = ProjectSettings.get_setting(name)
  return value === null || value === undefined ? [] : packedStringArrayToStrings(value)
}

export function readDeepLinkSettings(): DeepLinkSettings {
  return { schemes: readStrings(`${LINKS}/schemes`), hosts: readStrings(`${LINKS}/hosts`) }
}

export const DEEP_LINK_HELP = `set ${LINKS}/schemes or ${LINKS}/hosts`

export function serviceSetting(service: MobileService): string {
  return `vue_godot_android/services/${service}`
}

export function isServiceOn(service: MobileService): boolean {
  return ProjectSettings.get_setting(serviceSetting(service)) === true
}
