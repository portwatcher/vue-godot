import { createDeviceCapabilityError } from '@vue-godot/device'
import type { PermissionAdapter } from '@vue-godot/device'
import { createSerialQueue } from '@vue-godot/device/native'
import { ANDROID_PLUGIN_NAME, nativeAndroid } from '../native/bridge.js'
import { createNativeReplies } from '../native/replies.js'
import { isServiceOn, serviceSetting } from '../settings.js'
import type { AndroidService } from '../settings.js'
import { androidStatus } from '../status.js'
import type { AndroidServicePart } from './part.js'

function serviceOf(name: string): AndroidService | null {
  return name === 'camera' || name === 'microphone' || name === 'notifications' ? name : null
}

export function createAndroidPermissions(): AndroidServicePart {
  const replies = createNativeReplies()
  // Android shows one question at a time.
  const oneByOne = createSerialQueue()
  const adapter: PermissionAdapter = {
    capability: 'permissions',
    pluginName: ANDROID_PLUGIN_NAME,
    getStatus: () => androidStatus('permissions'),
    queryPermission({ name }) {
      const service = serviceOf(name)
      return service && isServiceOn(service) ? nativeAndroid.queryPermission(name) : 'unknown'
    },
    async requestPermission({ name }) {
      const service = serviceOf(name)
      if (!service) return 'unknown'
      if (!isServiceOn(service)) {
        // Android answers "no" without a question when the manifest does not name the permission.
        throw createDeviceCapabilityError('export-misconfiguration', 'permissions', {
          message: `The app cannot ask for "${name}": set ${serviceSetting(service)}=true and export again.`,
        })
      }
      return oneByOne(async () =>
        nativeAndroid.readPermission(await replies.request((id) => nativeAndroid.requestPermission(id, name))),
      )
    },
    openSettings: () => nativeAndroid.openAppSettings(),
  }
  return { adapter, events: { permission: replies.handleEvent } }
}
