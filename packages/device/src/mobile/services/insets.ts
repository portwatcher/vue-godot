import type { InsetsAdapter } from '../../index.js'
import { createSubscribers } from '../native/subscribers.js'
import type { MobilePlatform } from '../platform.js'
import type { MobileServicePart } from './part.js'

export function createInsets({ native, status, pluginName }: MobilePlatform): MobileServicePart {
  const changes = createSubscribers<void>()
  const adapter: InsetsAdapter = {
    capability: 'insets',
    pluginName,
    getStatus: () => status('insets'),
    readInsets: () => native.readInsets(),
    subscribeInsets(handler) {
      const subscription = changes.add(handler)
      return () => subscription.disconnect()
    },
    setSystemBars({ style, navigationBar }) {
      native.setSystemBars(style, navigationBar !== false)
    },
  }
  return { adapter, events: { insets: () => changes.emit() } }
}
