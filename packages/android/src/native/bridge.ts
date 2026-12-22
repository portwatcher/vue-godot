// Typed access to the singleton of the vuegodot_android add-on. This file is
// the only place that touches it.
//
// The methods and signals of an Android plugin are not members of its
// JavaScript object, so everything goes through call() and connect().
import { Callable, Engine, OS } from 'godot'
import {
  readBoolean,
  readField,
  readNumber,
  readString,
} from '@vue-godot/device/native'
import type {
  InsetEdges,
  NativeWindowInsets,
  SecureStorageOperation,
} from '@vue-godot/device'

export const ANDROID_PLUGIN_NAME = 'vuegodot_android'
const SINGLETON = 'VueGodotAndroid'

interface AndroidSingleton {
  call(method: string, ...args: ReadonlyArray<string | number | boolean>): unknown
  connect(signal: string, callable: Callable): unknown
  disconnect(signal: string, callable: Callable): unknown
}

/** One thing that happened on the Android side; `data` is a Dictionary. */
export interface NativeEvent {
  type: string
  data: unknown
}

export interface NativeEventBatch {
  events: NativeEvent[]
  /** Events lost because JavaScript did not take them in time. */
  dropped: number
}

export type NativeSecureStorageReply =
  | { id: number; ok: true; value: string | null }
  | { id: number; ok: false; reason: string; error: string }

function singleton(): AndroidSingleton | null {
  if (!Engine.has_singleton(SINGLETON)) return null
  return Engine.get_singleton(SINGLETON) as unknown as AndroidSingleton
}

function call(method: string, ...args: Array<string | number | boolean>): unknown {
  return singleton()?.call(method, ...args)
}

/** Read a Godot Array (or a JavaScript one, in tests). */
function readList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  const list = value as { size?: () => unknown; get_indexed?: (index: number) => unknown; get?: (index: number) => unknown } | null
  if (!list || typeof list.size !== 'function') return []
  const read = list.get_indexed ?? list.get
  if (typeof read !== 'function') return []
  return Array.from({ length: Number(list.size()) }, (_, index) => read.call(list, index))
}

function readEdges(value: unknown, name: string): InsetEdges {
  return {
    top: readNumber(value, `${name}Top`),
    right: readNumber(value, `${name}Right`),
    bottom: readNumber(value, `${name}Bottom`),
    left: readNumber(value, `${name}Left`),
  }
}

export const nativeAndroid = {
  isAndroid(): boolean {
    return String(OS.get_name()) === 'Android'
  },
  isAvailable(): boolean {
    return singleton() !== null
  },
  version(): string | null {
    const version = call('getAddonVersion')
    return typeof version === 'string' ? version : null
  },
  onEventsPending(handler: () => void): () => void {
    const target = singleton()
    if (!target) return () => undefined
    const callable = new Callable(Callable.create(handler))
    target.connect('events_pending', callable)
    return () => target.disconnect('events_pending', callable)
  },
  takeEvents(): NativeEventBatch {
    const batch = call('takeEvents')
    return {
      dropped: readNumber(batch, 'dropped'),
      events: readList(readField(batch, 'events')).map((data) => ({ type: readString(data, 'type'), data })),
    }
  },
  takeInitialUrl(): string | null {
    const url = call('takeInitialUrl')
    return typeof url === 'string' && url !== '' ? url : null
  },
  openPage(id: number, url: string, toolbarColor: string): void {
    call('openPage', id, url, toolbarColor)
  },
  requestSecureStorage(id: number, operation: SecureStorageOperation, store: string, item: string, value: string): void {
    call('secureStorage', id, operation, store, item, value)
  },
  readSecureStorageReply(data: unknown): NativeSecureStorageReply {
    const id = readNumber(data, 'id')
    if (!readBoolean(data, 'ok')) {
      return { id, ok: false, reason: readString(data, 'reason'), error: readString(data, 'error') }
    }
    return { id, ok: true, value: readBoolean(data, 'found') ? readString(data, 'value') : null }
  },
  readInsets(): NativeWindowInsets {
    const data = call('readInsets')
    return {
      statusBar: readNumber(data, 'statusBar'),
      navigationBar: readNumber(data, 'navigationBar'),
      cutout: readEdges(data, 'cutout'),
      safeArea: readEdges(data, 'safe'),
      keyboardTarget: readNumber(data, 'keyboard'),
      keyboardVisible: readBoolean(data, 'keyboardVisible'),
    }
  },
  setSystemBars(style: string, navigationBar: boolean): void {
    call('setSystemBars', style, navigationBar)
  },
  setBackEnabled(enabled: boolean): void {
    call('setBackEnabled', enabled)
  },
  leaveApp(): void {
    call('leaveApp')
  },
}
