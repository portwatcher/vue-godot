import type { DeviceSubscription } from '@vue-godot/device'

export interface Subscribers<TValue> {
  add(handler: (value: TValue) => void): DeviceSubscription
  emit(value: TValue): void
}

/** Handlers of one event; `watch` says when the first comes and the last goes. */
export function createSubscribers<TValue>(watch: (on: boolean) => void = () => undefined): Subscribers<TValue> {
  const handlers = new Set<(value: TValue) => void>()
  return {
    add(handler) {
      // A wrapper, so that one function can subscribe twice.
      const entry = (value: TValue) => handler(value)
      handlers.add(entry)
      if (handlers.size === 1) watch(true)
      return {
        disconnect() {
          if (handlers.delete(entry) && handlers.size === 0) watch(false)
        },
      }
    },
    emit(value) {
      for (const handler of [...handlers]) handler(value)
    },
  }
}
