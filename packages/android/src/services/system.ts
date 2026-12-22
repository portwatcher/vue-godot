import type { AppStateEvent, SystemAdapter } from '@vue-godot/device'
import { ANDROID_PLUGIN_NAME, nativeAndroid } from '../native/bridge.js'
import { createSubscribers } from '../native/subscribers.js'
import { androidStatus } from '../status.js'
import type { AndroidServicePart } from './part.js'

export function createAndroidSystem(): AndroidServicePart {
  const states = createSubscribers<AppStateEvent>()
  const adapter: SystemAdapter = {
    capability: 'system',
    pluginName: ANDROID_PLUGIN_NAME,
    getStatus: () => androidStatus('system'),
    readLocales: () => nativeAndroid.readLocales(),
    subscribeAppState: (handler) => states.add(handler),
  }
  return { adapter, events: { 'app-state': (data) => states.emit(nativeAndroid.readAppState(data)) } }
}
