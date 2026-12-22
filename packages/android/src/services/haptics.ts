import type { HapticsAdapter } from '@vue-godot/device'
import { ANDROID_PLUGIN_NAME, nativeAndroid } from '../native/bridge.js'
import { androidStatus } from '../status.js'
import type { AndroidServicePart } from './part.js'

const adapter: HapticsAdapter = {
  capability: 'haptics',
  pluginName: ANDROID_PLUGIN_NAME,
  getStatus: () => androidStatus('haptics'),
  feedback: (kind) => nativeAndroid.hapticFeedback(kind),
}

export const androidHaptics: AndroidServicePart = { adapter }
