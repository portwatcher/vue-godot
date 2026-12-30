import type { DeviceCapabilityState, DeviceCapabilityStatus } from '../types.js'
import type { MobileDescription } from './platform.js'
import type { MobileService } from './settings.js'

export const MOBILE_FEATURES = [
  'browser-session',
  'deep-links',
  'secure-storage',
  'insets',
  'back',
  'downloads',
  'files',
  'share',
  'permissions',
  'microphone-capture',
  'media-devices',
  'camera',
  'video',
  'audio-session',
  'system',
  'network',
  'haptics',
  'sensors',
  'notifications',
  'push',
] as const

export type MobileFeature = (typeof MOBILE_FEATURES)[number]

export type MobileStatus = <TFeature extends MobileFeature>(capability: TFeature) => DeviceCapabilityStatus<TFeature>

/** Services that need something from the export: off until the project turns them on. */
const SERVICES: Partial<Record<MobileFeature, { service: MobileService; permission?: string }>> = {
  'microphone-capture': { service: 'microphone', permission: 'microphone' },
  // getUserMedia() asks for the permission itself.
  'media-devices': { service: 'microphone' },
  // openCamera() too.
  camera: { service: 'camera' },
  // Android: the player is a library that the export adds.
  video: { service: 'video' },
  network: { service: 'network_state' },
  notifications: { service: 'notifications', permission: 'notifications' },
  // Android: Firebase is a library that the export adds.
  push: { service: 'push' },
}

export function createMobileStatus({ os, packageName, pluginName, native, setup }: MobileDescription): MobileStatus {
  return (capability) => {
    const problem = (state: DeviceCapabilityState, message: string) => ({ capability, state, message })
    if (!native.isPlatform()) {
      return problem('unsupported-platform', `"${capability}" of ${packageName} works only on ${os}.`)
    }
    if (!native.isAvailable()) {
      return problem('missing-plugin', `"${capability}" needs the ${pluginName} add-on: ${setup.pluginHelp}`)
    }
    if (capability === 'deep-links') {
      const { schemes, hosts } = setup.readDeepLinks()
      if (schemes.length + hosts.length === 0) {
        return problem('export-misconfiguration', `No link opens this app: ${setup.deepLinkHelp} and export again.`)
      }
    }
    const needs = SERVICES[capability]
    if (needs && !setup.isServiceOn(needs.service)) {
      return problem('export-misconfiguration', `"${capability}" is off: ${setup.serviceHelp(needs.service)} and export again.`)
    }
    if (needs?.permission && native.queryPermission(needs.permission) !== 'granted') {
      return problem('permission-denied', `The user has not allowed "${needs.permission}": call requestDevicePermission('${needs.permission}').`)
    }
    return { capability, state: 'supported', pluginName }
  }
}
