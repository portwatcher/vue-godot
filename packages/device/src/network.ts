// The network connection, as the system reports it.
import { isNetworkAdapter } from './adapterGuards.js'
import type {
  DeviceSubscription,
  NetworkAdapter,
  NetworkState,
} from './adapters.js'
import { registeredAdapter } from './utils/adapterAccess.js'

export type { NetworkState } from './adapters.js'

export function getRegisteredNetworkAdapter(): NetworkAdapter | null {
  return registeredAdapter('network', isNetworkAdapter)
}

/** null where the platform does not say. */
export function getNetworkState(): NetworkState | null {
  return getRegisteredNetworkAdapter()?.readNetwork() ?? null
}

export function onNetworkChange(
  handler: (state: NetworkState) => void,
): DeviceSubscription | null {
  return getRegisteredNetworkAdapter()?.subscribeNetwork(handler) ?? null
}
