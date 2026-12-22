import type { InsetsAdapter } from '@vue-godot/device'
import { ANDROID_PLUGIN_NAME, nativeAndroid } from '../native/bridge.js'
import { createSubscribers } from '../native/subscribers.js'
import { androidStatus } from '../status.js'
import type { AndroidServicePart } from './part.js'

export function createAndroidInsets(): AndroidServicePart {
  const changes = createSubscribers<void>()
  const adapter: InsetsAdapter = {
    capability: 'insets',
    pluginName: ANDROID_PLUGIN_NAME,
    getStatus: () => androidStatus('insets'),
    readInsets: () => nativeAndroid.readInsets(),
    subscribeInsets(handler) {
      const subscription = changes.add(handler)
      return () => subscription.disconnect()
    },
    setSystemBars({ style, navigationBar }) {
      nativeAndroid.setSystemBars(style, navigationBar !== false)
    },
  }
  return { adapter, events: { insets: () => changes.emit() } }
}
