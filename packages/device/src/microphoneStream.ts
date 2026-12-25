// getUserMedia({ audio }) for platforms with a microphone capture adapter.
import type {
  DeviceMediaConstraints,
  DeviceMediaDevice,
  DeviceMediaStream,
  MediaDevicesAdapter,
} from './adapters.js'
import { createDeviceCapabilityError, DeviceConstraintError } from './errors.js'
import { startMicrophoneCapture } from './microphoneCapture.js'
import { queryDevicePermission, requestDevicePermission } from './permissions.js'
import type { DeviceCapabilityStatus } from './types.js'

let nextId = 1

/** A microphone as the system knows it. */
export interface MicrophoneDescription {
  id: string
  name: string
}

/** The standard one first; null when the add-on is too old to know them. It neither asks the user nor opens a device. */
export type ListMicrophones = () => readonly MicrophoneDescription[] | null

/** The value of `x`, `{ exact: x }` or `{ ideal: x }`. */
function wanted(constraint: unknown): unknown {
  if (typeof constraint !== 'object' || constraint === null) return constraint
  const { exact, ideal } = constraint as { exact?: unknown; ideal?: unknown }
  return exact ?? ideal
}

/** Whether the app takes only microphones that are not the first one. An empty list asks for nothing, as in Chrome. */
function isForAnother(deviceId: unknown, standard: string): boolean {
  if (typeof deviceId !== 'object' || deviceId === null) return false
  const { exact } = deviceId as { exact?: unknown }
  if (exact === undefined) return false
  return Array.isArray(exact) ? exact.length > 0 && !exact.includes(standard) : exact !== standard
}

function firstBoolean(...values: unknown[]): boolean | undefined {
  return values.find((value): value is boolean => typeof value === 'boolean')
}

async function openMicrophone(
  { audio, video }: DeviceMediaConstraints,
  listMicrophones?: ListMicrophones,
): Promise<DeviceMediaStream> {
  if (video || !audio) {
    throw createDeviceCapabilityError('unsupported-platform', 'media-devices', {
      message: 'Only { audio } is supported here, not a camera.',
    })
  }
  const constraints = typeof audio === 'object' ? audio : {}
  // The one that the capture opens. Another one can take its place while a track runs.
  const standard = () => listMicrophones?.()?.[0]?.id
  if (constraints.deviceId !== undefined) {
    const id = standard()
    // Before the question to the user, as in Chrome.
    if (id !== undefined && isForAnother(constraints.deviceId, id)) {
      throw new DeviceConstraintError('deviceId', 'Only the standard microphone of the system can be opened, and it has another deviceId.')
    }
  }
  // As in a browser, the user is asked now if necessary.
  let permission = await queryDevicePermission('microphone')
  if (permission === 'prompt') permission = await requestDevicePermission('microphone')
  if (permission === 'denied' || permission === 'prompt') {
    throw createDeviceCapabilityError('permission-denied', 'media-devices', {
      message: 'The user has not allowed the microphone.',
    })
  }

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
    getSettings() {
      const deviceId = standard()
      return {
        sampleRate: capture.sampleRate,
        channelCount: 1,
        echoCancellation: capture.echoCancellation,
        noiseSuppression: capture.noiseSuppression,
        ...(deviceId === undefined ? {} : { deviceId }),
      }
    },
    connectAudio: capture.connect,
  }
  return { id: `microphone-stream-${id}`, getTracks: () => [track] }
}

/**
 * A MediaDevicesAdapter over the registered microphone capture and permission
 * adapters. `getStatus` must not count a permission that the user can still give.
 * Without `listMicrophones` the adapter has no `enumerateDevices()`.
 */
export function createMicrophoneMediaDevicesAdapter(
  pluginName: string,
  getStatus: () => DeviceCapabilityStatus<'media-devices'>,
  listMicrophones?: ListMicrophones,
): MediaDevicesAdapter {
  const adapter: MediaDevicesAdapter = {
    capability: 'media-devices',
    pluginName,
    getStatus,
    getUserMedia: (constraints) => openMicrophone(constraints, listMicrophones),
  }
  if (listMicrophones) {
    const describe = ({ id, name }: MicrophoneDescription): DeviceMediaDevice => ({ deviceId: id, kind: 'audioinput', label: name })
    adapter.enumerateDevices = async () => {
      const microphones = listMicrophones()
      if (!microphones) throw new Error(`The microphones need a newer version of the add-on ${pluginName}.`)
      return microphones.map(describe)
    }
  }
  return adapter
}
