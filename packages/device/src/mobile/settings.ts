export interface DeepLinkSettings {
  /** Custom schemes, without "://". */
  schemes: string[]
  /** Hosts of https links that open the app, each with an optional path prefix. */
  hosts: string[]
}

/** Services that are off until the project turns them on. */
export type MobileService = 'camera' | 'microphone' | 'network_state' | 'notifications' | 'push' | 'video'

/** Can the phone open the app with an address that starts with `prefix`? */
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
