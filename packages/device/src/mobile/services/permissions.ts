import { createDeviceCapabilityError } from '../../index.js'
import type { PermissionAdapter } from '../../index.js'
import { createSerialQueue } from '../../native.js'
import { createNativeReplies } from '../native/replies.js'
import type { MobileService } from '../settings.js'
import type { MobilePlatform } from '../platform.js'
import type { MobileServicePart } from './part.js'

function serviceOf(name: string): MobileService | null {
  return name === 'camera' || name === 'microphone' || name === 'notifications' ? name : null
}

export function createPermissions({ native, setup, status, pluginName }: MobilePlatform): MobileServicePart {
  const replies = createNativeReplies()
  // The phone shows one question at a time.
  const oneByOne = createSerialQueue()
  const adapter: PermissionAdapter = {
    capability: 'permissions',
    pluginName,
    getStatus: () => status('permissions'),
    queryPermission({ name }) {
      const service = serviceOf(name)
      return service && setup.isServiceOn(service) ? native.queryPermission(name) : 'unknown'
    },
    async requestPermission({ name }) {
      const service = serviceOf(name)
      if (!service) return 'unknown'
      if (!setup.isServiceOn(service)) {
        // Android answers "no" without a question, and iOS ends the app.
        throw createDeviceCapabilityError('export-misconfiguration', 'permissions', {
          message: `The app cannot ask for "${name}": ${setup.serviceHelp(service)} and export again.`,
        })
      }
      return oneByOne(async () =>
        native.readPermission(await replies.request((id) => native.requestPermission(id, name))),
      )
    },
    openSettings: () => native.openAppSettings(),
  }
  return { adapter, events: { permission: replies.handleEvent } }
}
