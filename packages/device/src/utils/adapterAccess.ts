import type { DeviceCapabilityAdapter, DeviceCapabilityName } from '../types.js'
import { createDeviceCapabilityError } from '../errors.js'
import { deviceCapabilities, requireCapability } from '../registry.js'

export type AdapterGuard<TAdapter> = (value: unknown) => value is TAdapter

export function registeredAdapter<TAdapter extends DeviceCapabilityAdapter>(
  capability: DeviceCapabilityName,
  isAdapter: AdapterGuard<TAdapter>,
): TAdapter | null {
  const adapter: unknown = deviceCapabilities.getAdapter(capability)
  return isAdapter(adapter) ? adapter : null
}

/** The adapter when it can be used now; else a DeviceCapabilityError that says why. */
export async function requireAdapter<TAdapter extends DeviceCapabilityAdapter>(
  capability: DeviceCapabilityName,
  isAdapter: AdapterGuard<TAdapter>,
  missing?: string,
): Promise<TAdapter> {
  const adapter = registeredAdapter(capability, isAdapter)
  // A platform package can register only a status, to say why there is nothing.
  if (adapter || deviceCapabilities.getAdapter(capability)) {
    await requireCapability(capability)
  }
  if (!adapter) {
    throw createDeviceCapabilityError('missing-plugin', capability, {
      message: missing,
    })
  }
  return adapter
}
