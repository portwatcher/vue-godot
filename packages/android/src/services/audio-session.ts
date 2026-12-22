import type { AudioFocus, AudioFocusState, AudioRoute, AudioSessionAdapter } from '@vue-godot/device'
import { readNumber } from '@vue-godot/device/native'
import { ANDROID_PLUGIN_NAME, nativeAndroid } from '../native/bridge.js'
import { createSubscribers } from '../native/subscribers.js'
import { androidStatus } from '../status.js'
import type { AndroidServicePart } from './part.js'

export function createAndroidAudioSession(): AndroidServicePart {
  let nextId = 1
  const focuses = new Map<number, (state: AudioFocusState) => void>()
  const routes = createSubscribers<AudioRoute>((on) => nativeAndroid.watchAudioRoute(on))

  const adapter: AudioSessionAdapter = {
    capability: 'audio-session',
    pluginName: ANDROID_PLUGIN_NAME,
    getStatus: () => androidStatus('audio-session'),
    async requestFocus({ usage, mayDuck = false }) {
      const id = nextId++
      if (!nativeAndroid.requestAudioFocus(id, usage === 'voice-chat', mayDuck)) return null
      const changes = createSubscribers<AudioFocusState>()
      let state: AudioFocusState = 'gained'
      const release = () => {
        if (focuses.delete(id)) nativeAndroid.releaseAudioFocus(id)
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
    readOutput: () => nativeAndroid.readAudioOutput(),
    subscribeRoute: (handler) => routes.add(handler),
  }
  return {
    adapter,
    events: {
      'audio-focus': (data) => focuses.get(readNumber(data, 'id'))?.(nativeAndroid.readFocusState(data)),
      'audio-route': (data) => routes.emit(nativeAndroid.readAudioRoute(data)),
    },
  }
}
