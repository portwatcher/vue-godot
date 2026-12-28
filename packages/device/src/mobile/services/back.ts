import type { BackAdapter, NativeBackEvent } from '../../index.js'
import { readNumber, readString } from '../../native.js'
import { createSubscribers } from '../native/subscribers.js'
import type { MobilePlatform } from '../platform.js'
import type { MobileServicePart } from './part.js'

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

export function createBack({ native, status, pluginName }: MobilePlatform): MobileServicePart {
  const requests = createSubscribers<NativeBackEvent>((on) => native.setBackEnabled(on))
  const adapter: BackAdapter = {
    capability: 'back',
    pluginName,
    getStatus: () => status('back'),
    subscribeBack(handler) {
      const subscription = requests.add(handler)
      return () => subscription.disconnect()
    },
    leaveApp: () => native.leaveApp(),
  }
  const handleEvent = (data: unknown) => requests.emit(readBackEvent(data))
  return { adapter, events: { back: handleEvent, 'back-progress': handleEvent } }
}
