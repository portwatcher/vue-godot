// Which app may play sound, and where the sound goes.
import { isAudioSessionAdapter } from './adapterGuards.js'
import type {
  AudioFocus,
  AudioFocusOptions,
  AudioRoute,
  AudioSessionAdapter,
  DeviceSubscription,
} from './adapters.js'
import { registeredAdapter, requireAdapter } from './utils/adapterAccess.js'

export type {
  AudioFocus,
  AudioFocusOptions,
  AudioFocusState,
  AudioRoute,
} from './adapters.js'

export function getRegisteredAudioSessionAdapter(): AudioSessionAdapter | null {
  return registeredAdapter('audio-session', isAudioSessionAdapter)
}

/**
 * Ask the system for the right to play. Other apps then pause or get quieter.
 * Returns null when the system refuses, for example during a call.
 */
export async function requestAudioFocus(
  options: AudioFocusOptions,
): Promise<AudioFocus | null> {
  const adapter = await requireAdapter('audio-session', isAudioSessionAdapter)
  return adapter.requestFocus(options)
}

/** null where the platform does not say. */
export function getAudioRoute(): AudioRoute | null {
  const output = getRegisteredAudioSessionAdapter()?.readOutput()
  return output ? { output, becomingNoisy: false } : null
}

/**
 * Called when the sound goes somewhere else. `becomingNoisy` means that
 * headphones were removed: pause, or the speaker goes on.
 */
export function onAudioRouteChange(
  handler: (route: AudioRoute) => void,
): DeviceSubscription | null {
  return getRegisteredAudioSessionAdapter()?.subscribeRoute(handler) ?? null
}
