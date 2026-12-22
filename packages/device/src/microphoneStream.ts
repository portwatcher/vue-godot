// getUserMedia({ audio }) for platforms with a microphone capture adapter.
import type {
  DeviceMediaConstraints,
  DeviceMediaStream,
  MediaDevicesAdapter,
} from './adapters.js'
import { createDeviceCapabilityError } from './errors.js'
import { startMicrophoneCapture } from './microphoneCapture.js'
import { queryDevicePermission, requestDevicePermission } from './permissions.js'
import type { DeviceCapabilityStatus } from './types.js'

let nextId = 1

/** The value of `x`, `{ exact: x }` or `{ ideal: x }`. */
function wanted(constraint: unknown): unknown {
  if (typeof constraint !== 'object' || constraint === null) return constraint
  const { exact, ideal } = constraint as { exact?: unknown; ideal?: unknown }
  return exact ?? ideal
}

function firstBoolean(...values: unknown[]): boolean | undefined {
  return values.find((value): value is boolean => typeof value === 'boolean')
}

async function openMicrophone({ audio, video }: DeviceMediaConstraints): Promise<DeviceMediaStream> {
  if (video || !audio) {
    throw createDeviceCapabilityError('unsupported-platform', 'media-devices', {
      message: 'Only { audio } is supported here, not a camera.',
    })
  }
  // As in a browser, the user is asked now if necessary.
  let permission = await queryDevicePermission('microphone')
  if (permission === 'prompt') permission = await requestDevicePermission('microphone')
  if (permission === 'denied' || permission === 'prompt') {
    throw createDeviceCapabilityError('permission-denied', 'media-devices', {
      message: 'The user has not allowed the microphone.',
    })
  }

  const constraints = typeof audio === 'object' ? audio : {}
  const sampleRate = wanted(constraints.sampleRate)
  const ended = new Set<() => void>()
  const capture = await startMicrophoneCapture({
    ...(typeof sampleRate === 'number' ? { sampleRate } : {}),
    voiceProcessing: firstBoolean(wanted(constraints.echoCancellation), wanted(constraints.noiseSuppression)),
    onEnd() {
      for (const handler of [...ended]) handler()
    },
  })
  const id = nextId++
  const track = {
    id: `microphone-track-${id}`,
    kind: 'audio' as const,
    label: 'Microphone',
    stop: () => capture.stop(),
    setEnabled: (enabled: boolean) => capture.setMuted(!enabled),
    subscribeEnded(handler: () => void) {
      ended.add(handler)
      return { disconnect: () => void ended.delete(handler) }
    },
    getSettings: () => ({
      sampleRate: capture.sampleRate,
      channelCount: 1,
      echoCancellation: capture.echoCancellation,
      noiseSuppression: capture.noiseSuppression,
    }),
    connectAudio: capture.connect,
  }
  return { id: `microphone-stream-${id}`, getTracks: () => [track] }
}

/**
 * A MediaDevicesAdapter over the registered microphone capture and permission
 * adapters. `getStatus` must not count a permission that the user can still give.
 */
export function createMicrophoneMediaDevicesAdapter(
  pluginName: string,
  getStatus: () => DeviceCapabilityStatus<'media-devices'>,
): MediaDevicesAdapter {
  return { capability: 'media-devices', pluginName, getStatus, getUserMedia: openMicrophone }
}
