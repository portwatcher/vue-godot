import type { InsetsAdapter } from '@vue-godot/device'
import { ANDROID_PLUGIN_NAME, nativeAndroid } from '../native/bridge.js'
import { androidStatus } from '../status.js'

export interface AndroidInsets {
  adapter: InsetsAdapter
  handleEvent(): void
}

export function createAndroidInsets(): AndroidInsets {
  const handlers = new Set<() => void>()
  return {
    adapter: {
      capability: 'insets',
      pluginName: ANDROID_PLUGIN_NAME,
      getStatus: () => androidStatus('insets'),
      readInsets: () => nativeAndroid.readInsets(),
      subscribeInsets(handler) {
        const entry = () => handler()
        handlers.add(entry)
        return () => {
          handlers.delete(entry)
        }
      },
      setSystemBars({ style, navigationBar }) {
        nativeAndroid.setSystemBars(style, navigationBar !== false)
      },
    },
    handleEvent() {
      for (const handler of [...handlers]) handler()
    },
  }
}
