import type { AudioFocus, AudioFocusState, AudioRoute, AudioSessionAdapter } from '../../index.js'
import { readNumber } from '../../native.js'
import { createSubscribers } from '../native/subscribers.js'
import type { MobilePlatform } from '../platform.js'
import type { MobileServicePart } from './part.js'

export function createAudioSession({ native, status, pluginName }: MobilePlatform): MobileServicePart {
  let nextId = 1
  const focuses = new Map<number, (state: AudioFocusState) => void>()
  const routes = createSubscribers<AudioRoute>((on) => native.watchAudioRoute(on))

  const adapter: AudioSessionAdapter = {
    capability: 'audio-session',
    pluginName,
    getStatus: () => status('audio-session'),
    async requestFocus({ usage, mayDuck = false }) {
      const id = nextId++
      if (!native.requestAudioFocus(id, usage === 'voice-chat', mayDuck)) return null
      const changes = createSubscribers<AudioFocusState>()
      let state: AudioFocusState = 'gained'
      const release = () => {
        if (focuses.delete(id)) native.releaseAudioFocus(id)
      }
      focuses.set(id, (next) => {
        state = next
        if (next === 'lost') release()
        changes.emit(next)
      })
      const focus: AudioFocus = {
        get state() {
          return state
        },
        onChange: (handler) => changes.add(handler),
        release() {
          state = 'lost'
          release()
        },
      }
      return focus
    },
    readOutput: () => native.readAudioOutput(),
    subscribeRoute: (handler) => routes.add(handler),
  }
  return {
    adapter,
    events: {
      'audio-focus': (data) => focuses.get(readNumber(data, 'id'))?.(native.readFocusState(data)),
      'audio-route': (data) => routes.emit(native.readAudioRoute(data)),
    },
  }
}
