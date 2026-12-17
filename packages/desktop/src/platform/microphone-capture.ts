// Microphone capture between an explicit start and stop (macOS, add-on 0.0.4+,
// feature `microphone-capture`). An app that keeps Godot's
// `audio/driver/enable_input` off gets no microphone prompt at engine start.
// The capture never asks for the permission itself: the app calls
// `requestMicrophonePermission()` after a user action, and the capture opens
// the device only with the permission.
//
// The add-on captures with AVAudioEngine off the main thread, mixes to mono,
// cuts blocks of `blockMs` and measures their level; each block arrives as a
// Godot PackedVector2Array (the mono sample in x and y), made once in the
// add-on, ready for a consumer that takes stereo frames (for example an SDK's
// `push_voice_audio(frames, mix_rate)`) without a copy in JavaScript.
import { DeviceCapabilityError } from '@vue-godot/device'
import { nativeDesktop } from '../native/bridge.js'
import { flatComponents } from '../utils/packed.js'
import { readBoolean, readField, readNumber, readString } from '../utils/variant.js'
import { holdAwake } from '../utils/wake.js'
import { getMicrophonePermission } from './permissions.js'

export interface MicrophoneLevel {
  /** Root mean square of the block, 0..1. */
  rms: number
  /** Largest absolute sample, 0..1. */
  peak: number
}

export interface MicrophoneBlock {
  /** Godot PackedVector2Array of `frameCount` frames, the mono sample in x and y. Pass it on as it is. */
  frames: unknown
  /** The device's sample rate (no resampling). */
  sampleRate: number
  frameCount: number
  level: MicrophoneLevel
  /** The mono samples as a Float32Array (a copy, made on demand). */
  samples(): Float32Array
}

export interface MicrophoneDevice {
  name: string
  sampleRate: number
  channels: number
  blockFrames: number
}

/**
 * - `not-determined`: the permission was never asked; nothing was shown and the
 *   device was not opened. Call `requestMicrophonePermission()` after a user action.
 * - `not-granted`: the microphone permission was refused (the device was not opened).
 * - `no-device`: no input device.
 * - `device-lost`: the device went away and no default input is left (the capture stopped).
 * - `start-failed`: AVAudioEngine did not start (`status` has its error code).
 * - `unsupported`: not macOS with add-on 0.0.4+.
 */
export type MicrophoneCaptureFailureReason =
  | 'not-determined'
  | 'not-granted'
  | 'no-device'
  | 'device-lost'
  | 'start-failed'
  | 'unsupported'

export class MicrophoneCaptureError extends DeviceCapabilityError {
  readonly reason: MicrophoneCaptureFailureReason
  readonly status: number

  constructor(reason: MicrophoneCaptureFailureReason, status: number, message: string) {
    super(reason === 'not-granted' || reason === 'not-determined' ? 'permission-denied' : 'unsupported-platform', 'microphone-capture', {
      message,
    })
    this.name = 'MicrophoneCaptureError'
    this.reason = reason
    this.status = status
    Object.setPrototypeOf(this, MicrophoneCaptureError.prototype)
  }
}

export function isMicrophoneCaptureError(value: unknown): value is MicrophoneCaptureError {
  return value instanceof MicrophoneCaptureError
}

export interface MicrophoneCaptureOptions {
  /** Block length in milliseconds (5–200). Default 20. */
  blockMs?: number
  /**
   * Apple's voice processing (echo cancellation, noise suppression, automatic
   * gain). Default false; see the README before turning it on.
   */
  voiceProcessing?: boolean
  onBlock: (block: MicrophoneBlock) => void
  /** The capture stopped by itself (`device-lost`) or a restart failed. */
  onError?: (error: MicrophoneCaptureError) => void
  /** The default input device changed; the capture goes on with the new one. */
  onDeviceChange?: (device: MicrophoneDevice) => void
}

export interface MicrophoneCapture {
  readonly running: boolean
  readonly device: MicrophoneDevice
  /** Stop and release the device (the microphone indicator goes off). */
  stop(): void
}

function failureMessage(reason: MicrophoneCaptureFailureReason, status: number): string {
  switch (reason) {
    case 'not-determined':
      return 'The microphone permission was never asked: call requestMicrophonePermission() after a user action. Nothing was shown and the device was not opened.'
    case 'not-granted':
      return 'Microphone capture needs the microphone permission; the device was not opened.'
    case 'no-device':
      return 'There is no microphone input device.'
    case 'device-lost':
      return 'The microphone went away and no default input device is left.'
    case 'unsupported':
      return 'Microphone capture needs macOS and the vuegodot_desktop add-on 0.0.4 or newer.'
    default:
      return `The microphone capture did not start${status ? ` (${status})` : ''}.`
  }
}

function reasonOf(error: string): MicrophoneCaptureFailureReason {
  switch (error) {
    case 'not-granted':
    case 'no-device':
    case 'device-lost':
    case 'unsupported':
      return error
    default:
      return 'start-failed'
  }
}

function deviceOf(value: unknown): MicrophoneDevice {
  return {
    name: readString(value, 'device'),
    sampleRate: readNumber(value, 'sample_rate'),
    channels: readNumber(value, 'channels'),
    blockFrames: readNumber(value, 'block_frames'),
  }
}

/** One block from the add-on's microphone_block Dictionary. */
export function readMicrophoneBlock(value: unknown): MicrophoneBlock {
  const frames = readField(value, 'frames')
  const frameCount = readNumber(value, 'frame_count')
  return {
    frames,
    sampleRate: readNumber(value, 'sample_rate'),
    frameCount,
    level: { rms: readNumber(value, 'rms'), peak: readNumber(value, 'peak') },
    samples() {
      const pairs = flatComponents(frames)
      const mono = new Float32Array(frameCount)
      if (pairs) for (let i = 0; i < frameCount && i * 2 < pairs.length; i++) mono[i] = pairs[i * 2]
      return mono
    },
  }
}

let current: { stop: () => void } | null = null

/**
 * Start capturing. Shows no prompt: rejects with `not-determined` when the
 * permission was never asked and with `not-granted` when it was refused,
 * without opening the device. One capture at a time: a new start stops the
 * running one.
 * While the capture runs the app is held awake (blocks arrive at their pace
 * also when the power policy would idle).
 */
export async function startMicrophoneCapture(options: MicrophoneCaptureOptions): Promise<MicrophoneCapture> {
  if (!nativeDesktop.hasFeature('microphone-capture')) {
    throw new MicrophoneCaptureError('unsupported', 0, failureMessage('unsupported', 0))
  }
  const permission = getMicrophonePermission()
  if (permission !== 'granted') {
    const reason = permission === 'prompt' ? 'not-determined' : 'not-granted'
    throw new MicrophoneCaptureError(reason, 0, failureMessage(reason, 0))
  }
  current?.stop()
  const started = nativeDesktop.microphoneCaptureStart({
    block_ms: Math.min(200, Math.max(5, options.blockMs ?? 20)),
    voice_processing: options.voiceProcessing === true,
  })
  if (!readBoolean(started, 'ok')) {
    const status = readNumber(started, 'code')
    const reason = reasonOf(readString(started, 'error'))
    throw new MicrophoneCaptureError(reason, status, failureMessage(reason, status))
  }
  const session = readNumber(started, 'session')
  let device = deviceOf(started)
  let running = true
  const release = holdAwake()
  const cleanups: Array<() => void> = [release]
  const end = () => {
    if (!running) return
    running = false
    for (const cleanup of cleanups.splice(0)) cleanup()
    if (current === capture) current = null
  }
  cleanups.push(
    nativeDesktop.connect('microphone_block', (id: unknown, value: unknown) => {
      if (running && Number(id) === session) options.onBlock(readMicrophoneBlock(value))
    }),
  )
  cleanups.push(
    nativeDesktop.connect('microphone_capture_event', (id: unknown, value: unknown) => {
      if (!running || Number(id) !== session) return
      const event = readString(value, 'event')
      if (event === 'device-changed') {
        device = deviceOf(value)
        options.onDeviceChange?.(device)
        return
      }
      const reason: MicrophoneCaptureFailureReason = event === 'device-lost' ? 'device-lost' : reasonOf(readString(value, 'error'))
      const status = readNumber(value, 'code')
      end() // the add-on ended the session
      options.onError?.(new MicrophoneCaptureError(reason, status, failureMessage(reason, status)))
    }),
  )
  const capture: MicrophoneCapture & { stop: () => void } = {
    get running() {
      return running
    },
    get device() {
      return device
    },
    stop() {
      if (!running) return
      end()
      nativeDesktop.microphoneCaptureStop()
    },
  }
  current = capture
  return capture
}
