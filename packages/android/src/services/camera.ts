import { CameraError } from '@vue-godot/device/camera'
import type { CameraAdapter, CameraEnd, CameraFacing, CameraHandle, CameraRequest, CameraSize } from '@vue-godot/device/camera'
import { readBoolean, readNumber, readString } from '@vue-godot/device/native'
import { requestDevicePermission } from '@vue-godot/device/permissions'
import { Image, ImageTexture } from 'godot'
import { ANDROID_PLUGIN_NAME, nativeAndroid } from '../native/bridge.js'
import { createNativeReplies } from '../native/replies.js'
import { androidStatus } from '../status.js'
import type { AndroidServicePart } from './part.js'

const REASONS = ['background', 'in-use', 'no-camera', 'refused'] as const

interface Session {
  id: number
  /** Show the newest picture; the first one opens the camera. */
  draw(): void
  opened(data: unknown): void
  end(reason: CameraError['reason'], message?: string): void
}

export function createAndroidCamera(): AndroidServicePart {
  let nextId = 1
  let current: Session | null = null
  const jpegs = createNativeReplies()

  const open = (request: CameraRequest): Promise<CameraHandle> => {
    current?.end('replaced')
    return new Promise((resolve, reject) => {
      const id = nextId++
      const image = new Image()
      const texture = new ImageTexture()
      let size: CameraSize = { width: 0, height: 0 }
      let facing: CameraFacing = request.facing
      let hasOtherFacing = false
      let running = false

      const handle: CameraHandle = {
        get running() {
          return running
        },
        get width() {
          return size.width
        },
        get height() {
          return size.height
        },
        get facing() {
          return facing
        },
        get hasOtherFacing() {
          return hasOtherFacing
        },
        texture,
        async takeJpeg({ maxSide = 0, quality = 0.8 } = {}) {
          if (!running) throw new CameraError('failed', 'The camera has ended.')
          const percent = Math.round(Math.min(1, Math.max(0, quality)) * 100)
          const reply = await jpegs.request((reply) => nativeAndroid.takeCameraJpeg(id, reply, Math.max(0, Math.round(maxSide)), percent))
          const jpeg = nativeAndroid.readCameraJpeg(reply)
          if (jpeg.byteLength === 0) throw new CameraError('failed', readString(reply, 'error'))
          return jpeg
        },
        readGrey(width, height) {
          return running ? nativeAndroid.readCameraGrey(id, width, height) : new Uint8Array(0)
        },
        stop() {
          if (current !== session) return
          current = null
          running = false
          nativeAndroid.closeCamera(id)
        },
      }
      const session: Session = {
        id,
        opened(data) {
          facing = readString(data, 'facing') === 'environment' ? 'environment' : 'user'
          hasOtherFacing = readBoolean(data, 'hasOtherFacing')
        },
        draw() {
          const frame = nativeAndroid.takeCameraFrame(id)
          if (!frame) return
          const { width, height, rgba } = frame
          image.set_data(width, height, false, Image.Format.FORMAT_RGBA8, rgba)
          const resized = width !== size.width || height !== size.height
          size = { width, height }
          if (resized) texture.set_image(image)
          else texture.update(image)
          if (!running) {
            running = true
            resolve(handle)
          } else if (resized) {
            request.onResize?.({ width, height })
          }
        },
        end(reason, message = '') {
          current = null
          const wasRunning = running
          running = false
          if (!wasRunning) {
            reject(new CameraError(reason, message || undefined))
            return
          }
          const known = reason === 'refused' || reason === 'no-camera' ? 'failed' : reason
          const end: CameraEnd = { reason: known, ...(message ? { message } : {}) }
          request.onEnd?.(end)
        },
      }
      current = session
      void requestDevicePermission('camera').then(
        (state) => {
          if (current !== session) return
          if (state !== 'granted') {
            current = null
            reject(new CameraError('refused', 'The user has not allowed the camera.', state !== 'denied'))
            return
          }
          nativeAndroid.openCamera(id, { facing: request.facing, width: request.width, height: request.height })
        },
        (error: unknown) => {
          if (current === session) current = null
          reject(error)
        },
      )
    })
  }

  const adapter: CameraAdapter = {
    capability: 'camera',
    pluginName: ANDROID_PLUGIN_NAME,
    getStatus: () => androidStatus('camera'),
    openCamera: open,
  }
  return {
    adapter,
    events: {
      'camera-frame': () => current?.draw(),
      'camera-jpeg': jpegs.handleEvent,
      camera(data) {
        if (!current || readNumber(data, 'id') !== current.id) return
        if (readString(data, 'state') === 'opened') {
          current.opened(data)
          return
        }
        const reason = REASONS.find((entry) => entry === readString(data, 'reason')) ?? 'failed'
        current.end(reason, readString(data, 'error'))
      },
    },
  }
}
