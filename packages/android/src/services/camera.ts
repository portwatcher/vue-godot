import { CameraError } from '@vue-godot/device/camera'
import type { CameraAdapter, CameraEnd, CameraFacing, CameraHandle, CameraRequest, CameraSize } from '@vue-godot/device/camera'
import { readBoolean, readNumber, readString } from '@vue-godot/device/native'
import { requestDevicePermission } from '@vue-godot/device/permissions'
import { Image, ImageTexture } from 'godot'
import { abortReason } from '../native/abort.js'
import { ANDROID_PLUGIN_NAME, nativeAndroid } from '../native/bridge.js'
import { createNativeReplies } from '../native/replies.js'
import { androidStatus } from '../status.js'
import type { AndroidServicePart } from './part.js'

const REASONS = ['background', 'in-use', 'no-camera', 'refused'] as const

/** Puts one clear pixel in place of a picture, which has some megabytes. */
function clearImage(image: Image) {
  image.copy_from(Image.create_empty(1, 1, false, Image.Format.FORMAT_RGBA8))
}

/** Android reads 32-bit numbers. */
const limit = (pixels: number) => Math.round(Math.min(0x7fffffff, Math.max(1, pixels)))

interface Session {
  id: number
  /** Show the newest picture; the first one opens the camera. */
  draw(): void
  opened(data: unknown): void
  end(reason: CameraError['reason'], message?: string, canAskAgain?: boolean): void
}

export function createAndroidCamera(): AndroidServicePart {
  let nextId = 1
  let current: Session | null = null
  const jpegs = createNativeReplies()

  const open = (request: CameraRequest): Promise<CameraHandle> => {
    const { signal } = request
    if (signal?.aborted) return Promise.reject(abortReason(signal))
    if (current) {
      // Now, and not with the new one: the user can refuse that, or it is aborted.
      nativeAndroid.closeCamera(current.id)
      current.end('replaced')
    }
    return new Promise((resolve, reject) => {
      const id = nextId++
      const image = new Image()
      const texture = new ImageTexture()
      let size: CameraSize = { width: 0, height: 0 }
      let facing: CameraFacing = request.facing
      let hasOtherFacing = false
      let running = false
      let holds = false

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
        async takeJpeg({ maxWidth = Infinity, maxHeight = Infinity, quality = 0.8 } = {}) {
          if (!running) throw new CameraError('failed', 'The camera has ended.')
          const options = {
            long: limit(Math.max(maxWidth, maxHeight)),
            short: limit(Math.min(maxWidth, maxHeight)),
            quality: Math.round(Math.min(1, Math.max(0, quality)) * 100),
          }
          const reply = await jpegs.request((reply) => nativeAndroid.takeCameraJpeg(id, reply, options))
          const bytes = nativeAndroid.readCameraJpeg(reply)
          if (bytes.byteLength === 0) throw new CameraError('failed', readString(reply, 'error'))
          return { bytes, width: readNumber(reply, 'width'), height: readNumber(reply, 'height') }
        },
        readGrey(width, height) {
          return running ? nativeAndroid.readCameraGrey(id, width, height) : new Uint8Array(0)
        },
        stop() {
          if (current === session) {
            current = null
            running = false
            nativeAndroid.closeCamera(id)
          }
          if (!holds) return
          // Now, and not when JavaScript collects this handle.
          holds = false
          clearImage(image)
          texture.set_image(image)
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
          holds = true
          if (resized) texture.set_image(image)
          else texture.update(image)
          if (!running) {
            running = true
            signal?.removeEventListener('abort', abort)
            resolve(handle)
          } else if (resized) {
            request.onResize?.({ width, height })
          }
        },
        end(reason, message = '', canAskAgain) {
          current = null
          signal?.removeEventListener('abort', abort)
          const wasRunning = running
          running = false
          // The texture has its own copy and keeps showing the last picture until stop().
          if (wasRunning) clearImage(image)
          if (!wasRunning) {
            reject(new CameraError(reason, message || undefined, canAskAgain))
            return
          }
          const known = reason === 'refused' || reason === 'no-camera' ? 'failed' : reason
          const end: CameraEnd = { reason: known, ...(message ? { message } : {}) }
          request.onEnd?.(end)
        },
      }
      const abort = () => {
        handle.stop()
        signal?.removeEventListener('abort', abort)
        reject(signal && abortReason(signal))
      }
      current = session
      signal?.addEventListener('abort', abort)
      void requestDevicePermission('camera').then(
        (state) => {
          if (current !== session) return
          if (state !== 'granted') {
            session.end('refused', 'The user has not allowed the camera.', state !== 'denied')
            return
          }
          nativeAndroid.openCamera(id, { facing: request.facing, width: request.width, height: request.height })
        },
        (error: unknown) => {
          if (current !== session) return
          handle.stop()
          signal?.removeEventListener('abort', abort)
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
