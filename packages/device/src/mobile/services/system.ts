import type { AppStateEvent, SystemAdapter } from '../../index.js'
import { createSubscribers } from '../native/subscribers.js'
import type { MobilePlatform } from '../platform.js'
import type { MobileServicePart } from './part.js'

export function createSystem({ native, status, pluginName }: MobilePlatform): MobileServicePart {
  const states = createSubscribers<AppStateEvent>()
  const adapter: SystemAdapter = {
    capability: 'system',
    pluginName,
    getStatus: () => status('system'),
    readLocales: () => native.readLocales(),
    readTimeZone: () => native.readTimeZone(),
    subscribeAppState: (handler) => states.add(handler),
  }
  return { adapter, events: { 'app-state': (data) => states.emit(native.readAppState(data)) } }
}
