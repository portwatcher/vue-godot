import { createMobileNative } from '@vue-godot/device/mobile'
import type { DeepLinkSettings, MobileNative, MobileService } from '@vue-godot/device/mobile'
import { readBoolean, readString } from '@vue-godot/device/native'

export const SCHEMES_SETTING = 'vue_godot_ios/deep_links/schemes'

const shared = createMobileNative('iOS', 'VueGodotIos')

/** The scheme of the app itself in the prefixes; empty for a page that does not come back by one. */
function customScheme(prefixes: readonly string[]): string {
  const schemes = prefixes.map((prefix) => prefix.slice(0, prefix.indexOf(':')).toLowerCase())
  return schemes.find((scheme) => scheme !== '' && scheme !== 'https' && scheme !== 'http') ?? ''
}

export const native: MobileNative = {
  ...shared,
  /** iOS must know the scheme before it opens the page: only then does the link end the page. */
  openPage(id, url, toolbarColor, redirectPrefixes) {
    shared.call('openPage', id, url, toolbarColor, customScheme(redirectPrefixes))
  },
}

/** What the app was exported with: the Info.plist, not the project's settings. */
export function deepLinks(): DeepLinkSettings {
  // Links with https need a file on the site and a signed app; the add-on does not have them.
  const schemes = readString(shared.call('readExport'), 'schemes').split(',')
  return { schemes: schemes.filter((scheme) => scheme !== ''), hosts: [] }
}

export function isServiceOn(service: MobileService): boolean {
  if (service !== 'camera' && service !== 'microphone') return true
  return readBoolean(shared.call('readExport'), service)
}
