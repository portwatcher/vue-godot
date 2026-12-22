import type { DeviceSubscription, MicrophoneBlock, MicrophoneCaptureAdapter, MicrophoneCaptureEnd, MicrophoneCaptureHandle, MicrophoneCaptureRequest, MicrophoneOutput } from '@vue-godot/device'
import { readBoolean, readNumber, readString } from '@vue-godot/device/native'
import { ANDROID_PLUGIN_NAME, nativeAndroid } from '../native/bridge.js'
import type { NativeMicrophoneBlock } from '../native/bridge.js'
import { androidStatus } from '../status.js'
import type { AndroidServicePart } from './part.js'

const END_REASONS: ReadonlyArray<MicrophoneCaptureEnd['reason']> = ['inactive', 'background', 'interrupted', 'device-lost']

function toBlock({ pcm16, rms, peak, droppedBefore }: NativeMicrophoneBlock, sampleRate: number): MicrophoneBlock {
  const frameCount = pcm16.byteLength >> 1
  return {
    pcm16,
    sampleRate,
    frameCount,
    level: { rms, peak },
    droppedBefore,
    samples() {
      const view = new DataView(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength)
      return Float32Array.from({ length: frameCount }, (_, index) => view.getInt16(index * 2, true) / 32768)
    },
  }
}

interface Capture {
  id: number
  deliver(): void
  level(data: unknown): void
  started(data: unknown): void
  end(end: MicrophoneCaptureEnd): void
}

export function createAndroidMicrophone(): AndroidServicePart {
  let nextId = 1
  let current: Capture | null = null

  const start = (request: MicrophoneCaptureRequest): Promise<MicrophoneCaptureHandle> => {
    current?.end({ reason: 'replaced' })
    return new Promise((resolve, reject) => {
      const id = nextId++
      let running = false
      let muted = false
      const outputs = new Map<MicrophoneOutput, () => void>()
      const natively = () => {
        const wanted = [...outputs.keys()]
        return {
          blocks: wanted.some(({ onBlock }) => onBlock),
          signal: wanted.some(({ target }) => target),
          levels: wanted.some(({ onLevel }) => onLevel),
          muted,
        }
      }
      const add = ({ target, onBlock, onLevel }: MicrophoneOutput): MicrophoneOutput => {
        // A copy, so that one output can be connected twice.
        const output = { target, onBlock, onLevel }
        outputs.set(output, target ? nativeAndroid.connectMicrophone(target) : () => undefined)
        return output
      }
      const close = () => {
        running = false
        for (const disconnect of outputs.values()) disconnect()
        outputs.clear()
      }
      const connect = (wanted: MicrophoneOutput): DeviceSubscription => {
        if (current !== capture) return { disconnect: () => undefined }
        const output = add(wanted)
        nativeAndroid.setMicrophoneOutputs(id, natively())
        return {
          disconnect() {
            outputs.get(output)?.()
            if (outputs.delete(output)) nativeAndroid.setMicrophoneOutputs(id, natively())
          },
        }
      }
      const capture: Capture = {
        id,
        deliver() {
          if (!natively().blocks) return
          for (const native of nativeAndroid.takeMicrophoneBlocks(id)) {
            const block = toBlock(native, request.sampleRate)
            for (const { onBlock } of [...outputs.keys()]) {
              // stop() in a handler: the app does not want the rest.
              if (current !== capture) return
              onBlock?.(block)
            }
          }
        },
        level(data) {
          const level = { rms: readNumber(data, 'rms'), peak: readNumber(data, 'peak') }
          for (const { onLevel } of [...outputs.keys()]) onLevel?.(level)
        },
        started(data) {
          running = true
          resolve({
            get running() {
              return running
            },
            echoCancellation: readBoolean(data, 'echoCancellation'),
            noiseSuppression: readBoolean(data, 'noiseSuppression'),
            sampleRate: request.sampleRate,
            connect,
            setMuted(next) {
              if (current !== capture) return
              muted = next
              nativeAndroid.setMicrophoneOutputs(id, natively())
            },
            stop() {
              if (current !== capture) return
              current = null
              close()
              nativeAndroid.stopMicrophone(id)
            },
          })
        },
        end(end) {
          current = null
          const started = running
          close()
          if (started) {
            request.onEnd?.(end)
          } else {
            reject(new Error(`The microphone did not start (${end.reason})${end.message ? `: ${end.message}` : '.'}`))
          }
        },
      }
      current = capture
      const { sampleRate, blockMs, maxQueueMs, voiceProcessing, keepWhileInactive } = request
      add(request)
      nativeAndroid.startMicrophone(id, { sampleRate, blockMs, maxQueueMs, voiceProcessing, keepWhileInactive }, natively())
    })
  }

  const adapter: MicrophoneCaptureAdapter = {
    capability: 'microphone-capture',
    pluginName: ANDROID_PLUGIN_NAME,
    getStatus: () => androidStatus('microphone-capture'),
    startCapture: start,
  }
  return {
    adapter,
    events: {
      'microphone-blocks': () => current?.deliver(),
      'microphone-level'(data) {
        if (current && readNumber(data, 'id') === current.id) current.level(data)
      },
      microphone(data) {
        if (!current || readNumber(data, 'id') !== current.id) return
        if (readString(data, 'state') === 'started') {
          current.started(data)
          return
        }
        // The last blocks come before the end.
        current.deliver()
        const reason = END_REASONS.find((entry) => entry === readString(data, 'reason')) ?? 'failed'
        const message = readString(data, 'error')
        current?.end({ reason, ...(message ? { message } : {}) })
      },
    },
  }
}
