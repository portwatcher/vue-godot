import type { DeepLinkAdapter, NativeOpenUrlEvent, NativeOpenUrlHandler } from '@vue-godot/device'
import { ANDROID_PLUGIN_NAME, nativeAndroid } from '../native/bridge.js'
import { androidStatus } from '../status.js'

/** Links that wait for the first onOpenUrl() handler. */
const MAX_WAITING_LINKS = 16

export interface AndroidLinks {
  adapter: DeepLinkAdapter
  /** Hand a link to the app, or keep it until a handler is there. */
  deliver(url: string, source: string): void
}

export function createAndroidLinks(): AndroidLinks {
  const handlers = new Set<NativeOpenUrlHandler>()
  const waiting: NativeOpenUrlEvent[] = []
  let initialUrl: string | null | undefined

  return {
    adapter: {
      capability: 'deep-links',
      pluginName: ANDROID_PLUGIN_NAME,
      getStatus: () => androidStatus('deep-links'),
      getInitialUrl() {
        if (initialUrl === undefined) initialUrl = nativeAndroid.takeInitialUrl()
        return initialUrl
      },
      subscribeUrlOpen(handler) {
        const entry: NativeOpenUrlHandler = (event) => handler(event)
        handlers.add(entry)
        for (const event of waiting.splice(0)) entry(event)
        return () => {
          handlers.delete(entry)
        }
      },
    },
    deliver(url, source) {
      const event = { url, source }
      if (handlers.size === 0) {
        waiting.push(event)
        if (waiting.length > MAX_WAITING_LINKS) waiting.shift()
        return
      }
      for (const handler of [...handlers]) handler(event)
    },
  }
}
