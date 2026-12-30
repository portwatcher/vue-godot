import type { DeviceAdapter } from '../../index.js'
import type { NativeEventHandler } from '../native/events.js'

/** What an installation connects: an adapter, and the native events it listens to. */
export interface MobileServicePart {
  adapter: DeviceAdapter
  events?: Record<string, NativeEventHandler>
}
