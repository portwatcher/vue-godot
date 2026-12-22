import type { DeviceAdapter } from '@vue-godot/device'
import type { NativeEventHandler } from '../native/events.js'

/** What installAndroid() connects: an adapter, and the native events it listens to. */
export interface AndroidServicePart {
  adapter: DeviceAdapter
  events?: Record<string, NativeEventHandler>
}
