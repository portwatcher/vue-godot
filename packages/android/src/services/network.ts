import { createDeviceCapabilityError } from '@vue-godot/device'
import type { NetworkAdapter, NetworkState } from '@vue-godot/device'
import { ANDROID_PLUGIN_NAME, nativeAndroid } from '../native/bridge.js'
import { createSubscribers } from '../native/subscribers.js'
import { androidStatus } from '../status.js'
import type { AndroidServicePart } from './part.js'

/** Android ends the app when it reads the network without the permission. */
function requireService(): void {
  const { state, message } = androidStatus('network')
  if (state !== 'supported') throw createDeviceCapabilityError(state, 'network', { message })
}

export function createAndroidNetwork(): AndroidServicePart {
  const changes = createSubscribers<NetworkState>((on) => nativeAndroid.watchNetwork(on))
  const adapter: NetworkAdapter = {
    capability: 'network',
    pluginName: ANDROID_PLUGIN_NAME,
    getStatus: () => androidStatus('network'),
    readNetwork() {
      requireService()
      return nativeAndroid.readNetwork()
    },
    subscribeNetwork(handler) {
      requireService()
      return changes.add(handler)
    },
  }
  return { adapter, events: { network: (data) => changes.emit(nativeAndroid.readNetworkState(data)) } }
}
