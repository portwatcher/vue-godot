import type { MotionSensorsAdapter } from '../../adapters.js'
import type { MobilePlatform } from '../platform.js'
import type { MobileServicePart } from './part.js'

export function createSensors({ native, status, pluginName }: MobilePlatform): MobileServicePart {
  const adapter: MotionSensorsAdapter = {
    capability: 'sensors',
    pluginName,
    getStatus: () => status('sensors'),
    startSensor: (kind, hz) => native.startSensor(kind, hz),
    readSensor: (kind) => native.readSensor(kind),
    stopSensor: (kind) => native.stopSensor(kind),
  }
  return { adapter }
}
