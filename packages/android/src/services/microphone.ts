import type { MicrophoneBlock, MicrophoneCaptureAdapter, MicrophoneCaptureEnd, MicrophoneCaptureHandle, MicrophoneCaptureRequest } from '@vue-godot/device'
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
      const capture: Capture = {
        id,
        deliver() {
          for (const block of nativeAndroid.takeMicrophoneBlocks(id)) {
            // stop() in a handler: the app does not want the rest.
            if (current !== capture) return
            request.onBlock(toBlock(block, request.sampleRate))
          }
        },
        started(data) {
          running = true
          resolve({
            get running() {
              return running
            },
            echoCancellation: readBoolean(data, 'echoCancellation'),
            noiseSuppression: readBoolean(data, 'noiseSuppression'),
            stop() {
              if (current !== capture) return
              current = null
              running = false
              nativeAndroid.stopMicrophone(id)
            },
          })
        },
        end(end) {
          current = null
          if (running) {
            running = false
            request.onEnd?.(end)
          } else {
            reject(new Error(`The microphone did not start (${end.reason})${end.message ? `: ${end.message}` : '.'}`))
          }
        },
      }
      current = capture
      const { sampleRate, blockMs, maxQueueMs, voiceProcessing, keepWhileInactive } = request
      nativeAndroid.startMicrophone(id, { sampleRate, blockMs, maxQueueMs, voiceProcessing, keepWhileInactive })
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
