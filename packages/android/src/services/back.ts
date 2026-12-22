import type { BackAdapter, NativeBackEvent } from '@vue-godot/device'
import { readNumber, readString } from '@vue-godot/device/native'
import { ANDROID_PLUGIN_NAME, nativeAndroid } from '../native/bridge.js'
import { createSubscribers } from '../native/subscribers.js'
import { androidStatus } from '../status.js'
import type { AndroidServicePart } from './part.js'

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

export function createAndroidBack(): AndroidServicePart {
  const requests = createSubscribers<NativeBackEvent>((on) => nativeAndroid.setBackEnabled(on))
  const adapter: BackAdapter = {
    capability: 'back',
    pluginName: ANDROID_PLUGIN_NAME,
    getStatus: () => androidStatus('back'),
    subscribeBack(handler) {
      const subscription = requests.add(handler)
      return () => subscription.disconnect()
    },
    leaveApp: () => nativeAndroid.leaveApp(),
  }
  const handleEvent = (data: unknown) => requests.emit(readBackEvent(data))
  return { adapter, events: { back: handleEvent, 'back-progress': handleEvent } }
}
