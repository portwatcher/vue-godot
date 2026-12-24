// The add-on's project settings, as exported with the app. The export plugin
// (addon/vuegodot_android/plugin.gd) writes them into the manifest.
import { ProjectSettings } from 'godot'
import { packedStringArrayToStrings } from '@vue-godot/device'

export interface DeepLinkSettings {
  /** Custom schemes, without "://". */
  schemes: string[]
  /** Hosts of https App Links, each with an optional path prefix. */
  hosts: string[]
}

function readStrings(name: string): string[] {
  const value: unknown = ProjectSettings.get_setting(name)
  return value === null || value === undefined ? [] : packedStringArrayToStrings(value)
}

export function readDeepLinkSettings(): DeepLinkSettings {
  return {
    schemes: readStrings('vue_godot_android/deep_links/schemes'),
    hosts: readStrings('vue_godot_android/deep_links/hosts'),
  }
}

/** Can Android open the app with an address that starts with `prefix`? */
export function isDeepLinkConfigured(prefix: string, settings: DeepLinkSettings): boolean {
  const parts = /^([a-z][a-z0-9+.-]*):(?:\/\/([^/?#]*))?([^?#]*)/i.exec(prefix)
  if (!parts) return false
  const scheme = parts[1].toLowerCase()
  if (settings.schemes.includes(scheme)) return true
  if (scheme !== 'https') return false
  const host = (parts[2] ?? '').toLowerCase()
  return settings.hosts.some((entry) => {
    const slash = entry.indexOf('/')
    const entryHost = slash < 0 ? entry : entry.slice(0, slash)
    const entryPath = slash < 0 ? '' : entry.slice(slash)
    return entryHost === host && parts[3].startsWith(entryPath)
  })
}

/** Services that are off until the project turns them on. */
export type AndroidService = 'camera' | 'microphone' | 'network_state' | 'notifications'

export function serviceSetting(service: AndroidService): string {
  return `vue_godot_android/services/${service}`
}

export function isServiceOn(service: AndroidService): boolean {
  return ProjectSettings.get_setting(serviceSetting(service)) === true
}
