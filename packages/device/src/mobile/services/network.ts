import { createDeviceCapabilityError } from '../../index.js'
import type { NetworkAdapter, NetworkState } from '../../index.js'
import { createSubscribers } from '../native/subscribers.js'
import type { MobilePlatform } from '../platform.js'
import type { MobileServicePart } from './part.js'

export function createNetwork({ native, status, pluginName }: MobilePlatform): MobileServicePart {
  /** Android ends the app when it reads the network without the permission. */
  const requireService = (): void => {
    const { state, message } = status('network')
    if (state !== 'supported') throw createDeviceCapabilityError(state, 'network', { message })
  }
  const changes = createSubscribers<NetworkState>((on) => native.watchNetwork(on))
  const adapter: NetworkAdapter = {
    capability: 'network',
    pluginName,
    getStatus: () => status('network'),
    readNetwork() {
      requireService()
      return native.readNetwork()
    },
    subscribeNetwork(handler) {
      requireService()
      return changes.add(handler)
    },
  }
  return { adapter, events: { network: (data) => changes.emit(native.readNetworkState(data)) } }
}
