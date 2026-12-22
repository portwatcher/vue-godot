// The back button and the back gesture.
import { isBackAdapter } from './adapterGuards.js'
import type {
  BackAdapter,
  BackProgress,
  NativeBackEvent,
} from './adapters.js'
import { deviceCapabilities } from './registry.js'
import { onAppLifecycleEvent } from './system.js'

export type { BackProgress } from './adapters.js'

export interface BackOptions {
  /** The user is swiping; nothing is decided yet. Only the last registered handler gets it. */
  onProgress?: (progress: BackProgress) => void
  /** The user let go without going back. */
  onCancel?: () => void
}

export interface BackSubscription {
  disconnect(): void
}

interface Entry extends BackOptions {
  handler: () => boolean
}

const entries: Entry[] = []
let stopListening: (() => void) | null = null
let gestureOwner: Entry | null = null

export function getRegisteredBackAdapter(): BackAdapter | null {
  const adapter = deviceCapabilities.getAdapter('back')
  return isBackAdapter(adapter) ? adapter : null
}

function dispatch(event: NativeBackEvent): void {
  if (event.type === 'progress') {
    gestureOwner ??= entries[entries.length - 1] ?? null
    gestureOwner?.onProgress?.({ progress: event.progress, edge: event.edge })
    return
  }
  const owner = gestureOwner
  gestureOwner = null
  if (event.type === 'cancel') {
    owner?.onCancel?.()
    return
  }
  for (const entry of [...entries].reverse()) {
    if (entries.includes(entry) && entry.handler()) {
      if (owner && owner !== entry) owner.onCancel?.()
      return
    }
  }
  owner?.onCancel?.()
  leaveApp()
}

function listen(): () => void {
  const adapter = getRegisteredBackAdapter()
  if (adapter) return adapter.subscribeBack(dispatch)
  const subscription = onAppLifecycleEvent((event) => {
    if (event.type === 'back-request') dispatch({ type: 'back' })
  })
  return () => subscription?.disconnect()
}

/**
 * Handle the back action. The handler registered last is asked first; return
 * true when it is handled. When no handler takes it, the app leaves the
 * screen. While nothing is registered the system handles back itself.
 */
export function onBack(
  handler: () => boolean,
  options: BackOptions = {},
): BackSubscription {
  const entry: Entry = { handler, ...options }
  entries.push(entry)
  stopListening ??= listen()
  return {
    disconnect() {
      const index = entries.indexOf(entry)
      if (index < 0) return
      entries.splice(index, 1)
      if (gestureOwner === entry) gestureOwner = null
      if (entries.length > 0) return
      stopListening?.()
      stopListening = null
    },
  }
}

/** Put the app in the background without ending it. Returns false where that is not possible. */
export function leaveApp(): boolean {
  const adapter = getRegisteredBackAdapter()
  if (!adapter) return false
  adapter.leaveApp()
  return true
}
