// The microphone of the desktop as adapters of `@vue-godot/device`: for `startMicrophoneCapture()` there, and for
// `navigator.mediaDevices.getUserMedia({ audio: true })`, so that a call can send it.
//
// What is not as on a phone:
// - The sound has the sample rate of the device. Each block and the handle tell it.
// - The capture goes on while the app is not in front, as in a desktop browser.
// - Echo cancellation and noise suppression stay off, and the handle says so: see "Microphone capture" in the README.
import * as godot from 'godot'
import type { Callable } from 'godot'
import type {
  DeviceCapabilityStatus,
  MediaDevicesAdapter,
  MicrophoneCaptureAdapter,
  MicrophoneCaptureEnd,
  MicrophoneCaptureHandle,
  MicrophoneCaptureRequest,
  MicrophoneOutput,
} from '@vue-godot/device'
import { createMicrophoneMediaDevicesAdapter } from '@vue-godot/device/microphone-stream'
import { getDesktopFeatureStatus } from '../features.js'
import { nativeDesktop } from '../native/bridge.js'
import { isMicrophoneCaptureError, startMicrophoneCapture } from './microphone-capture.js'
import type { MicrophoneBlock, MicrophoneCapture, MicrophoneCaptureFailureReason } from './microphone-capture.js'
import { DESKTOP_PLUGIN_NAME } from './secure-storage.js'

const SILENCE = { rms: 0, peak: 0 }
/** Why the device was not even tried. */
const NOT_OPENED = new Set<MicrophoneCaptureFailureReason>(['not-determined', 'not-granted', 'no-device', 'unsupported'])

/** Why a running capture ended. The microphone has only one, and the app can start one itself. */
const REASONS: Partial<Record<MicrophoneCaptureFailureReason, MicrophoneCaptureEnd['reason']>> = {
  'device-lost': 'device-lost',
  superseded: 'replaced',
}

/** Lets the sound of one capture go to its receivers. */
class Outputs {
  muted = false
  private readonly all = new Set<MicrophoneOutput>()
  private level: MicrophoneBlock['level'] | null = null

  add({ target, onBlock, onLevel }: MicrophoneOutput): () => void {
    // A copy, so that one output can be connected twice.
    const output = { target, onBlock, onLevel }
    this.all.add(output)
    return () => void this.all.delete(output)
  }

  clear(): void {
    this.all.clear()
  }

  deliver(block: MicrophoneBlock): void {
    // Several blocks can come at once, and only the newest level counts.
    if (!this.level) void Promise.resolve().then(() => this.tellLevel())
    this.level = this.muted ? SILENCE : block.level
    const outputs = [...this.all]
    if (!outputs.some(({ target, onBlock }) => target || onBlock)) return
    const samples = this.muted ? new Float32Array(block.frameCount) : block.samples()
    const pcm16 = new Uint8Array(Int16Array.from(samples, (sample) => Math.max(-1, Math.min(1, sample)) * 0x7fff).buffer)
    const { sampleRate, frameCount, droppedBefore } = block
    const copy = { pcm16, sampleRate, frameCount, droppedBefore, level: this.level, samples: () => samples }
    for (const output of outputs) {
      // A receiver before this one can have ended the capture.
      if (!this.all.has(output)) continue
      if (output.target?.is_valid()) (output.target as Callable).call(godot.PackedByteArray.fromTypedArray(pcm16), sampleRate)
      output.onBlock?.(copy)
    }
  }

  private tellLevel(): void {
    const { level } = this
    this.level = null
    if (level) for (const { onLevel } of [...this.all]) onLevel?.(level)
  }
}

interface Running {
  readonly handle: MicrophoneCaptureHandle
  end(end: MicrophoneCaptureEnd): void
}

export function createMicrophoneCaptureAdapter(): MicrophoneCaptureAdapter {
  let current: Running | null = null

  async function startCapture(request: MicrophoneCaptureRequest): Promise<MicrophoneCaptureHandle> {
    const outputs = new Outputs()
    outputs.add(request)
    let capture: MicrophoneCapture | null = null
    const close = () => {
      if (current === running) current = null
      outputs.clear()
    }
    const running: Running = {
      handle: {
        get running() {
          return capture?.running ?? false
        },
        get sampleRate() {
          return capture?.device.sampleRate ?? 0
        },
        echoCancellation: false,
        noiseSuppression: false,
        connect: (output) => ({ disconnect: current === running ? outputs.add(output) : () => undefined }),
        setMuted(muted) {
          outputs.muted = muted
        },
        stop() {
          capture?.stop()
          close()
        },
      },
      end(end) {
        close()
        request.onEnd?.(end)
      },
    }
    const starting = startMicrophoneCapture({
      blockMs: request.blockMs,
      maxQueueMs: request.maxQueueMs,
      onBlock: (block) => outputs.deliver(block),
      onError: ({ reason, message }) => running.end({ reason: REASONS[reason] ?? 'failed', message }),
    })
    try {
      capture = await starting
    } catch (error) {
      // The device is there but does not start: `getUserMedia()` has another error for that than for no device.
      if (isMicrophoneCaptureError(error) && !NOT_OPENED.has(error.reason)) throw new Error(error.message)
      throw error
    }
    current = running
    return running.handle
  }

  return {
    capability: 'microphone-capture',
    pluginName: DESKTOP_PLUGIN_NAME,
    getStatus: () => statusAs('microphone-capture'),
    startCapture,
  }
}

function statusAs<TName extends string>(capability: TName): DeviceCapabilityStatus<TName> {
  return { ...getDesktopFeatureStatus('microphone-capture'), capability }
}

/** `getUserMedia({ audio })`. It asks for the permission when the user has not decided yet, as a browser does. */
export function createDesktopMediaDevicesAdapter(): MediaDevicesAdapter {
  const canList = nativeDesktop.hasFeature('microphone-list')
  return createMicrophoneMediaDevicesAdapter(
    DESKTOP_PLUGIN_NAME,
    () => statusAs('media-devices'),
    canList ? () => nativeDesktop.microphoneDevices() : undefined,
  )
}
