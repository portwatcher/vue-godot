import type { BackAdapter, NativeBackEvent } from '@vue-godot/device'
import { readNumber, readString } from '@vue-godot/device/native'
import { ANDROID_PLUGIN_NAME, nativeAndroid } from '../native/bridge.js'
import { androidStatus } from '../status.js'

export interface AndroidBack {
  adapter: BackAdapter
  handleEvent(data: unknown): void
}

function readBackEvent(data: unknown): NativeBackEvent {
  switch (readString(data, 'phase')) {
    case 'progress':
      return {
        type: 'progress',
        progress: readNumber(data, 'progress'),
        edge: readString(data, 'edge') === 'right' ? 'right' : 'left',
      }
    case 'cancel':
      return { type: 'cancel' }
    default:
      return { type: 'back' }
  }
}

export function createAndroidBack(): AndroidBack {
  const handlers = new Set<(event: NativeBackEvent) => void>()
  return {
    adapter: {
      capability: 'back',
      pluginName: ANDROID_PLUGIN_NAME,
      getStatus: () => androidStatus('back'),
      subscribeBack(handler) {
        const entry = (event: NativeBackEvent) => handler(event)
        handlers.add(entry)
        if (handlers.size === 1) nativeAndroid.setBackEnabled(true)
        return () => {
          if (handlers.delete(entry) && handlers.size === 0) nativeAndroid.setBackEnabled(false)
        }
      },
      leaveApp: () => nativeAndroid.leaveApp(),
    },
    handleEvent(data) {
      const event = readBackEvent(data)
      for (const handler of [...handlers]) handler(event)
    },
  }
}
