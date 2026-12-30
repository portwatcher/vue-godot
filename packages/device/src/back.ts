// The back button and the back gesture.
import { Input, Key } from 'godot'
import { isBackAdapter } from './adapterGuards.js'
import type {
  BackAdapter,
  BackProgress,
  NativeBackEvent,
} from './adapters.js'
import { deviceCapabilities } from './registry.js'
import { onAppLifecycleEvent } from './system.js'
import { getRootWindow, scheduler } from './utils/scheduler.js'
import { connectSignal } from './utils/signals.js'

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

/** The same press can come from the adapter and from Godot within this time. */
const SAME_PRESS_MS = 500
/** A held key repeats sooner than this. A key whose release got lost works again after it. */
const KEY_REPEAT_MS = 2000

const entries: Entry[] = []
let stopListening: (() => void) | null = null
let gestureOwner: Entry | null = null
let lastRequest = 0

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

function isBackKeyDown(): boolean {
  try {
    return Input.is_key_pressed(Key.KEY_BACK)
  } catch {
    return false
  }
}

/** Godot's own back request, once for each press: it repeats the request while the key is held. */
function onGodotBack(handler: () => void): () => void {
  const root = getRootWindow()
  if (!root) return () => undefined
  let stopWatching: (() => void) | null = null
  const watchKey = () => {
    stopWatching = scheduler().nextFrame(() => {
      stopWatching = null
      if (isBackKeyDown() && Date.now() - lastRequest < KEY_REPEAT_MS) watchKey()
    })
  }
  // The signal, not DisplayServer's window callback: that one belongs to the root window.
  const disconnect = connectSignal(root.go_back_requested, () => {
    const now = Date.now()
    const repeated = stopWatching !== null && isBackKeyDown() && now - lastRequest < KEY_REPEAT_MS
    lastRequest = now
    if (repeated) return
    stopWatching?.()
    watchKey()
    handler()
  })
  // A handler that changes the screen can end this and start it anew while the key is still down.
  if (isBackKeyDown()) watchKey()
  return () => {
    disconnect()
    stopWatching?.()
    stopWatching = null
  }
}

/**
 * Android asks the adapter only where it does not send a key. Before Android 13, and after it
 * without the predictive back option of the manifest, Godot's view takes the key instead.
 */
function listenToBoth(adapter: BackAdapter): () => void {
  let last: { source: 'adapter' | 'godot'; time: number } | null = null
  const back = (source: 'adapter' | 'godot') => {
    const time = Date.now()
    if (last && last.source !== source && time - last.time < SAME_PRESS_MS) {
      last = null
      return
    }
    last = { source, time }
    dispatch({ type: 'back' })
  }
  const stopAdapter = adapter.subscribeBack((event) => {
    if (event.type === 'back') back('adapter')
    else dispatch(event)
  })
  const stopGodot = onGodotBack(() => back('godot'))
  return () => {
    stopAdapter()
    stopGodot()
  }
}

function listen(): () => void {
  const adapter = getRegisteredBackAdapter()
  if (adapter) return listenToBoth(adapter)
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
