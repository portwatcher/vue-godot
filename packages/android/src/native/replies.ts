import { readNumber } from '@vue-godot/device/native'
import type { NativeEventHandler } from './events.js'

export interface NativeReplies {
  /** Send a request with a new id; resolves with the add-on's answer. */
  request(send: (id: number) => void): Promise<unknown>
  handleEvent: NativeEventHandler
}

export function createNativeReplies(): NativeReplies {
  let nextId = 1
  const pending = new Map<number, (data: unknown) => void>()
  return {
    request: (send) =>
      new Promise((resolve) => {
        const id = nextId++
        pending.set(id, resolve)
        send(id)
      }),
    handleEvent(data) {
      const id = readNumber(data, 'id')
      const settle = pending.get(id)
      pending.delete(id)
      settle?.(data)
    },
  }
}

/** Runs one task after the other. */
export function createSerialQueue(): <TResult>(task: () => Promise<TResult>) => Promise<TResult> {
  let last: Promise<unknown> = Promise.resolve()
  return (task) => {
    const next = last.then(task, task)
    last = next.catch(() => undefined)
    return next
  }
}
