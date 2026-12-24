// A camera as a live Godot texture, for video calls and pictures.
import type { ImageTexture } from 'godot'
import type { AbortSignalLike } from './adapters.js'
import type { PluginBackedDeviceAdapter } from './types.js'
import { registeredAdapter, requireAdapter } from './utils/adapterAccess.js'

/** `user` looks at the user, `environment` away from the user. */
export type CameraFacing = 'user' | 'environment'

export interface CameraSize {
  width: number
  height: number
}

/**
 * - `background`: the app is not in front any more.
 * - `in-use`: another app has the camera.
 * - `replaced`: a newer openCamera() took over.
 */
export interface CameraEnd {
  reason: 'background' | 'in-use' | 'replaced' | 'failed'
  message?: string
}

/**
 * Why the camera did not open: as in CameraEnd, or
 * - `refused`: the user did not allow it.
 * - `no-camera`: the device has none.
 */
export type CameraErrorReason = CameraEnd['reason'] | 'refused' | 'no-camera'

export class CameraError extends Error {
  constructor(
    readonly reason: CameraErrorReason,
    message = `The camera did not open (${reason}).`,
    /** After `refused`: false when only the settings of the system help. */
    readonly canAskAgain = true,
  ) {
    super(message)
    this.name = 'CameraError'
  }
}

export function isCameraError(value: unknown): value is CameraError {
  return value instanceof CameraError
}

export interface CameraRequest extends CameraSize {
  /** Default `user`. Without such a camera the other one opens. */
  facing: CameraFacing
  /** The device was turned: width and height changed places. */
  onResize?: (size: CameraSize) => void
  /** The camera ended without stop(). */
  onEnd?: (end: CameraEnd) => void
  /**
   * Gives up while the camera opens, also behind the question for the
   * permission; openCamera() rejects with the reason of the signal. After that
   * it does nothing: use stop().
   */
  signal?: AbortSignalLike
}

export interface CameraJpegOptions {
  /**
   * The JPEG fits into this size, turned like the picture: 640 x 360 is
   * 360 x 640 for an upright one. Only a larger picture changes its size.
   */
  maxWidth?: number
  maxHeight?: number
  /** 0 to 1, default 0.8. */
  quality?: number
}

export interface CameraJpeg extends CameraSize {
  bytes: Uint8Array
}

export interface CameraHandle extends Readonly<CameraSize> {
  readonly running: boolean
  /** Always the same object. The picture is upright and not mirrored. */
  readonly texture: ImageTexture
  readonly facing: CameraFacing
  /** Can openCamera() with the other facing show another picture? */
  readonly hasOtherFacing: boolean
  /** The current picture. Rejects when the camera has ended. */
  takeJpeg(options?: CameraJpegOptions): Promise<CameraJpeg>
  /**
   * The picture on the screen in grey, as width x height averages of 0 to 255
   * in rows from the top. Empty when the camera has ended.
   */
  readGrey(width: number, height: number): Uint8Array
  /** Ends the camera and empties the texture, also when the camera has ended already. */
  stop(): void
}

export interface CameraAdapter extends PluginBackedDeviceAdapter<'camera'> {
  /** Asks for the permission, and resolves with the first picture. */
  openCamera: (request: CameraRequest) => Promise<CameraHandle>
}

export type CameraOptions = Partial<CameraRequest>

export function isCameraAdapter(value: unknown): value is CameraAdapter {
  const { capability, openCamera: open } = (value ?? {}) as Partial<CameraAdapter>
  return capability === 'camera' && typeof open === 'function'
}

export function getRegisteredCameraAdapter(): CameraAdapter | null {
  return registeredAdapter('camera', isCameraAdapter)
}

/**
 * Open a camera. Call it after an action of the user: it asks for the
 * permission at the first use. A new call ends the running camera. The size is
 * a wish without a direction: the picture is at least as large when the camera
 * can do it, and upright on the screen.
 */
export async function openCamera(options: CameraOptions = {}): Promise<CameraHandle> {
  const adapter = await requireAdapter('camera', isCameraAdapter)
  return adapter.openCamera({
    facing: options.facing ?? 'user',
    width: options.width ?? 640,
    height: options.height ?? 360,
    onResize: options.onResize,
    onEnd: options.onEnd,
    signal: options.signal,
  })
}
