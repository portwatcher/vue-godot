import type { MotionSensorsAdapter } from '@vue-godot/device'
import { ANDROID_PLUGIN_NAME, nativeAndroid } from '../native/bridge.js'
import { androidStatus } from '../status.js'
import type { AndroidServicePart } from './part.js'

const adapter: MotionSensorsAdapter = {
  capability: 'sensors',
  pluginName: ANDROID_PLUGIN_NAME,
  getStatus: () => androidStatus('sensors'),
  startSensor: (kind, hz) => nativeAndroid.startSensor(kind, hz),
  readSensor: (kind) => nativeAndroid.readSensor(kind),
  stopSensor: (kind) => nativeAndroid.stopSensor(kind),
}

export const androidSensors: AndroidServicePart = { adapter }
