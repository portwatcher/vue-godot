// Takes the waiting events of the add-on and hands them out in order.
import type { MobileDescription } from '../platform.js'

export type NativeEventHandler = (data: unknown) => void

export interface NativeEventSource {
  on(type: string, handler: NativeEventHandler): void
  /** Start to receive; events that came before this call are handed out now. */
  start(): void
  stop(): void
}

export function createNativeEventSource({ native, packageName }: MobileDescription): NativeEventSource {
  const handlers = new Map<string, NativeEventHandler>()
  let disconnect: (() => void) | null = null

  const drain = () => {
    const { events, dropped } = native.takeEvents()
    if (dropped > 0) {
      console.warn(`[${packageName}] ${dropped} native event(s) were dropped: the app did not run for too long.`)
    }
    for (const { type, data } of events) {
      try {
        handlers.get(type)?.(data)
      } catch (error) {
        // One failing listener must not cost the events after it.
        console.error(`[${packageName}] A "${type}" listener failed:`, error)
      }
    }
  }

  return {
    on(type, handler) {
      handlers.set(type, handler)
    },
    start() {
      disconnect ??= native.onEventsPending(drain)
      drain()
    },
    stop() {
      disconnect?.()
      disconnect = null
    },
  }
}
