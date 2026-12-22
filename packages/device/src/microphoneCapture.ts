// The microphone as blocks of samples, for speech recognition and voice chat.
import { isMicrophoneCaptureAdapter } from './adapterGuards.js'
import type {
  MicrophoneCaptureAdapter,
  MicrophoneCaptureHandle,
  MicrophoneCaptureRequest,
} from './adapters.js'
import { registeredAdapter, requireAdapter } from './utils/adapterAccess.js'

export type {
  MicrophoneBlock,
  MicrophoneCaptureEnd,
  MicrophoneCaptureHandle,
} from './adapters.js'

/** The callbacks are required or optional as in MicrophoneCaptureRequest; the numbers have defaults. */
export type MicrophoneCaptureOptions = Pick<
  MicrophoneCaptureRequest,
  'onBlock' | 'onEnd'
> &
  Partial<Omit<MicrophoneCaptureRequest, 'onBlock' | 'onEnd'>>

export function getRegisteredMicrophoneCaptureAdapter(): MicrophoneCaptureAdapter | null {
  return registeredAdapter('microphone-capture', isMicrophoneCaptureAdapter)
}

function between(value: number | undefined, fallback: number, low: number, high: number): number {
  return Math.round(Math.min(high, Math.max(low, value ?? fallback)))
}

/**
 * Start to record. It never asks for the permission: ask with
 * `requestDevicePermission('microphone')` after an action of the user.
 * A new start ends the running capture.
 */
export async function startMicrophoneCapture(
  options: MicrophoneCaptureOptions,
): Promise<MicrophoneCaptureHandle> {
  const adapter = await requireAdapter('microphone-capture', isMicrophoneCaptureAdapter)
  const blockMs = between(options.blockMs, 20, 10, 200)
  return adapter.startCapture({
    sampleRate: options.sampleRate ?? 16000,
    blockMs,
    maxQueueMs: between(options.maxQueueMs, 1000, 2 * blockMs, 10000),
    voiceProcessing: options.voiceProcessing ?? true,
    keepWhileInactive: options.keepWhileInactive ?? false,
    onBlock: options.onBlock,
    onEnd: options.onEnd,
  })
}
