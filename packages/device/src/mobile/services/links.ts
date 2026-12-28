import type { MobilePlatform } from '../platform.js'
import type { DeepLinkAdapter, NativeOpenUrlEvent, NativeOpenUrlHandler } from '../../index.js'

/** Links that wait for the first onOpenUrl() handler. */
const MAX_WAITING_LINKS = 16

export interface MobileLinks {
  adapter: DeepLinkAdapter
  /** Hand a link to the app, or keep it until a handler is there. */
  deliver(url: string, source: string): void
}

export function createLinks({ native, status, pluginName }: MobilePlatform): MobileLinks {
  const handlers = new Set<NativeOpenUrlHandler>()
  const waiting: NativeOpenUrlEvent[] = []
  let initialUrl: string | null | undefined

  return {
    adapter: {
      capability: 'deep-links',
      pluginName,
      getStatus: () => status('deep-links'),
      getInitialUrl() {
        if (initialUrl === undefined) initialUrl = native.takeInitialUrl()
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
