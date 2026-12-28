import type { HapticsAdapter } from '../../adapters.js'
import type { MobilePlatform } from '../platform.js'
import type { MobileServicePart } from './part.js'

export function createHaptics({ native, status, pluginName }: MobilePlatform): MobileServicePart {
  const adapter: HapticsAdapter = {
    capability: 'haptics',
    pluginName,
    getStatus: () => status('haptics'),
    feedback: (kind) => native.hapticFeedback(kind),
  }
  return { adapter }
}
