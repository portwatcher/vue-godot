// Microphone capture between an explicit start and stop (add-on feature
// `microphone-capture`: macOS with add-on 0.0.4+, and Windows). An app that keeps Godot's
// `audio/driver/enable_input` off gets no microphone prompt at engine start.
// The capture never asks for the permission itself: the app calls
// `requestMicrophonePermission()` after a user action, and the capture opens
// the device only with the permission.
//
// The add-on captures with AVAudioEngine off the main thread, mixes to mono,
// cuts blocks of `blockMs` and measures their level. The tap thread only
// queues blocks (at most `maxQueueMs` of them; when the app does not read in
// time, for example while a tray menu is open and the main loop does not run,
// the oldest are dropped and counted). One `microphone_capture_ready` signal
// wakes this module, which reads everything ready in order: blocks, each as a
// Godot PackedVector2Array (the mono sample in x and y) made once in the
// add-on, ready for a consumer that takes stereo frames (for example an SDK's
// `push_voice_audio(frames, mix_rate)`) without a copy in JavaScript, and
// device events between them. On Windows the add-on uses the wave input at
// 16 kHz mono; `voiceProcessing` has no effect and no device change is reported.
import { DeviceCapabilityError } from '@vue-godot/device'
import { nativeDesktop } from '../native/bridge.js'
import { toList } from '../utils/collections.js'
import { vector2Components } from '../utils/packed.js'
import { scheduler } from '../utils/scheduler.js'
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
  /** Blocks dropped right before this one: the app did not read in time and the queue was full. */
  droppedBefore: number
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
 * - `unsupported-format`: the device delivers samples the capture cannot read (the capture stopped).
 * - `start-failed`: AVAudioEngine did not start (`status` has its error code).
 * - `superseded`: a newer start took the microphone, before this one had started or while it ran.
 * - `timeout`: the add-on gave no answer within `startTimeoutMs` (the device is closed if it opens later).
 * - `unsupported`: no add-on with the feature `microphone-capture`.
 */
export type MicrophoneCaptureFailureReason =
  | 'not-determined'
  | 'not-granted'
  | 'no-device'
  | 'device-lost'
  | 'unsupported-format'
  | 'start-failed'
  | 'superseded'
  | 'timeout'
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

/** Blocks kept while the app does not read, by default (1 s). */
export const DEFAULT_MICROPHONE_QUEUE_MS = 1000

/** How long a start may wait for the add-on's answer, by default (10 s). */
export const DEFAULT_MICROPHONE_START_TIMEOUT_MS = 10_000

export interface MicrophoneCaptureOptions {
  /** Block length in milliseconds (5–200). Default 20. */
  blockMs?: number
  /**
   * How much audio the add-on keeps while the app does not read (the main
   * loop does not run, for example while a tray menu is open). Older blocks
   * are dropped and counted (`droppedBefore`, `droppedBlocks`). At least two
   * blocks, at most 10 000 ms. Default 1000.
   */
  maxQueueMs?: number
  /**
   * Fail the start with reason `timeout` when the add-on has not answered
   * after this many milliseconds (the engine opens on the add-on's own
   * queue; the main thread never waits for it). Default 10 000.
   */
  startTimeoutMs?: number
  /**
   * Apple's voice processing (echo cancellation, noise suppression, automatic
   * gain). Default false; see the README before turning it on.
   */
  voiceProcessing?: boolean
  onBlock: (block: MicrophoneBlock) => void
  /**
   * The capture stopped by itself (`device-lost`, `unsupported-format`), a restart failed, or a newer start took the
   * microphone (`superseded`). Not for its own `stop()`.
   */
  onError?: (error: MicrophoneCaptureError) => void
  /** The default input device changed; the capture goes on with the new one. */
  onDeviceChange?: (device: MicrophoneDevice) => void
}

export interface MicrophoneCapture {
  readonly running: boolean
  readonly device: MicrophoneDevice
  /** Blocks dropped so far because the app did not read in time. */
  readonly droppedBlocks: number
  /** Stop and release the device (the microphone indicator goes off). */
  stop(): void
}

function failureMessage(reason: MicrophoneCaptureFailureReason, status: number, detail = ''): string {
  switch (reason) {
    case 'not-determined':
      return 'The microphone permission was never asked: call requestMicrophonePermission() after a user action. Nothing was shown and the device was not opened.'
    case 'not-granted':
      return 'Microphone capture needs the microphone permission; the device was not opened.'
    case 'no-device':
      return 'There is no microphone input device.'
    case 'device-lost':
      return 'The microphone went away and no default input device is left.'
    case 'unsupported-format':
      return 'The microphone delivers samples the capture cannot read; the capture stopped.'
    case 'superseded':
      return 'A newer microphone capture took the microphone.'
    case 'timeout':
      return 'The microphone capture gave no answer in time; it is closed if it opens later.'
    case 'unsupported':
      return 'Microphone capture needs macOS and the vuegodot_desktop add-on 0.0.4 or newer.'
    default:
      return `The microphone capture did not start${status ? ` (${status})` : ''}${detail ? ` (${detail})` : ''}.`
  }
}

// `status`: the permission state the add-on saw when it refused.
function reasonOf(error: string, status = ''): MicrophoneCaptureFailureReason {
  switch (error) {
    case 'not-granted':
      // The permission was reset between the check here and the add-on's own.
      return status === 'prompt' ? 'not-determined' : 'not-granted'
    case 'no-device':
    case 'device-lost':
    case 'unsupported-format':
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

/** One block from the add-on's drained block Dictionary. */
export function readMicrophoneBlock(value: unknown): MicrophoneBlock {
  const frames = readField(value, 'frames')
  const frameCount = readNumber(value, 'frame_count')
  return {
    frames,
    sampleRate: readNumber(value, 'sample_rate'),
    frameCount,
    level: { rms: readNumber(value, 'rms'), peak: readNumber(value, 'peak') },
    droppedBefore: readNumber(value, 'dropped_before'),
    samples() {
      const pairs = vector2Components(frames)
      const mono = new Float32Array(frameCount)
      for (let i = 0; i < frameCount && i * 2 < pairs.length; i++) mono[i] = pairs[i * 2]
      return mono
    },
  }
}

// An app callback that throws must not stop the reading of the other blocks.
function callSafely(callback: () => void): void {
  try {
    callback()
  } catch (error) {
    console.error('[vue-godot/desktop] microphone capture callback:', error)
  }
}

// The running capture, or a start that has not had its answer yet.
let current: { stop(reason?: MicrophoneCaptureFailureReason): void; supersede(): void } | null = null

/**
 * Start capturing. Shows no prompt: rejects with `not-determined` when the
 * permission was never asked and with `not-granted` when it was refused,
 * without opening the device. The device opens on the add-on's own queue
 * (the main thread does not wait for it); the promise settles with the
 * add-on's answer, or `timeout` after `startTimeoutMs`. One capture at a
 * time: a new start stops the running one, whose `onError` then gets
 * `superseded`, and a start still waiting for its answer rejects with it. While the capture runs the add-on
 * keeps the app out of App Nap and the power policy out of idle, so blocks
 * keep their pace.
 */
export async function startMicrophoneCapture(options: MicrophoneCaptureOptions): Promise<MicrophoneCapture> {
  if (
    !nativeDesktop.hasFeature('microphone-capture') ||
    !nativeDesktop.hasSignal('microphone_capture_ready') ||
    !nativeDesktop.hasSignal('microphone_capture_started')
  ) {
    throw new MicrophoneCaptureError('unsupported', 0, failureMessage('unsupported', 0))
  }
  const permission = getMicrophonePermission()
  if (permission !== 'granted') {
    const reason = permission === 'prompt' ? 'not-determined' : 'not-granted'
    throw new MicrophoneCaptureError(reason, 0, failureMessage(reason, 0))
  }
  current?.supersede()
  const blockMs = Math.min(200, Math.max(5, options.blockMs ?? 20))
  const requested = nativeDesktop.microphoneCaptureStart({
    block_ms: blockMs,
    max_queue_ms: Math.min(10_000, Math.max(2 * blockMs, options.maxQueueMs ?? DEFAULT_MICROPHONE_QUEUE_MS)),
    voice_processing: options.voiceProcessing === true,
  })
  if (!readBoolean(requested, 'ok')) {
    const status = readNumber(requested, 'code')
    const reason = reasonOf(readString(requested, 'error'), readString(requested, 'status'))
    throw new MicrophoneCaptureError(reason, status, failureMessage(reason, status, readString(requested, 'exception')))
  }
  const session = readNumber(requested, 'session')
  return new Promise<MicrophoneCapture>((resolve, reject) => {
    let device: MicrophoneDevice = { name: '', sampleRate: 0, channels: 0, blockFrames: 0 }
    let started = false // the add-on opened the device
    let running = true // not stopped, not failed
    let dropped = 0
    const cleanups: Array<() => void> = []
    const end = () => {
      if (!running) return
      running = false
      for (const cleanup of cleanups.splice(0)) cleanup()
      if (current === handle) current = null
    }
    const fail = (reason: MicrophoneCaptureFailureReason, status = 0, detail = '') => {
      const wasStarted = started
      end()
      const error = new MicrophoneCaptureError(reason, status, failureMessage(reason, status, detail))
      if (wasStarted) callSafely(() => options.onError?.(error))
      else reject(error)
    }
    const capture: MicrophoneCapture = {
      get running() {
        return running && started
      },
      get device() {
        return device
      },
      get droppedBlocks() {
        return dropped
      },
      stop() {
        handle.stop()
      },
    }
    // Before the answer a stop rejects the start; after it, it stops the capture.
    const handle = {
      supersede() {
        const wasRunning = capture.running
        handle.stop()
        if (!wasRunning) return
        // After the newer start: `onError` may start one itself.
        const error = new MicrophoneCaptureError('superseded', 0, failureMessage('superseded', 0))
        void Promise.resolve().then(() => callSafely(() => options.onError?.(error)))
      },
      stop(reason: MicrophoneCaptureFailureReason = 'superseded') {
        if (!running) return
        if (started) end()
        else fail(reason)
        nativeDesktop.microphoneCaptureStop() // closes the device, also when it is still opening
      },
    }
    // Everything ready, in order: blocks, a device change between them, the end.
    const drain = () => {
      const result = nativeDesktop.microphoneCaptureDrain(session)
      dropped = Math.max(dropped, readNumber(result, 'dropped'))
      for (const item of toList(readField(result, 'items'))) {
        if (!running) return
        if (readString(item, 'kind') === 'block') {
          const block = readMicrophoneBlock(item)
          callSafely(() => options.onBlock(block))
          continue
        }
        const event = readString(item, 'event')
        if (event === 'device-changed') {
          device = deviceOf(item)
          callSafely(() => options.onDeviceChange?.(device))
          continue
        }
        // The add-on ended the session and released everything.
        fail(event === 'device-lost' ? 'device-lost' : reasonOf(readString(item, 'error')), readNumber(item, 'code'))
        return
      }
    }
    try {
      cleanups.push(holdAwake())
      cleanups.push(
        nativeDesktop.connect('microphone_capture_ready', () => {
          if (running) drain()
        }),
      )
      cleanups.push(
        nativeDesktop.connect('microphone_capture_started', (id: unknown, value: unknown) => {
          if (!running || started || Number(id) !== session) return
          cancelTimeout()
          if (!readBoolean(value, 'ok')) {
            const status = readNumber(value, 'code')
            fail(reasonOf(readString(value, 'error')), status, readString(value, 'exception'))
            return
          }
          started = true
          device = deviceOf(value)
          current = handle
          resolve(capture)
        }),
      )
    } catch (error) {
      // The device may be opening: close it, and drop the hold and any connection.
      end()
      nativeDesktop.microphoneCaptureStop()
      reject(error)
      return
    }
    const timeoutMs = Math.max(0, options.startTimeoutMs ?? DEFAULT_MICROPHONE_START_TIMEOUT_MS)
    const cancelTimeout = scheduler().after(timeoutMs, () => {
      if (running && !started) handle.stop('timeout')
    })
    cleanups.push(cancelTimeout)
    current = handle
  })
}
