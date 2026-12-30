// A video from an address, as a live Godot texture. The system decodes it.
import type { NativeResource } from './adapters.js'
import { createDeviceCapabilityError } from './errors.js'
import type { PluginBackedDeviceAdapter } from './types.js'
import { registeredAdapter } from './utils/adapterAccess.js'

/** `network`: the connection. `decode`: the file is broken. `unsupported`: no decoder for it, or nothing at the address. */
export type VideoErrorReason = 'network' | 'decode' | 'unsupported'

export class VideoError extends Error {
  constructor(
    readonly reason: VideoErrorReason,
    message = `The video cannot be played (${reason}).`,
  ) {
    super(message)
    this.name = 'VideoError'
  }
}

export interface VideoRequest {
  /** `https:`, `http:` or a file. HLS too. */
  url: string
  /** `metadata` loads only the beginning, until it plays. */
  preload: 'metadata' | 'auto'
  onEnd(): void
  /** For each new picture. */
  onFrame(): void
  /** `duration`, `buffered` or `readyState` is different. */
  onChange(): void
  /** The picture of the last `seek()` is there. */
  onSeeked(): void
  /** The system stopped it: the app went to the background, a call came, or the headphones are out. */
  onPause(): void
  /** After `ready`. Before that the promise rejects. */
  onError(reason: VideoErrorReason, message: string): void
}

/** A video, stopped at first. Times are in seconds. */
export interface VideoHandle {
  /** The size and the length are known. */
  readonly ready: Promise<void>
  /** Always the same Texture2D. Null before the first picture. */
  readonly texture: NativeResource | null
  /** Of the picture, in pixels. */
  readonly width: number
  readonly height: number
  /** How many pictures there were. */
  readonly frames: number
  /** Pictures that came too late to be shown. */
  readonly dropped: number
  /** `Infinity` for a live stream. */
  readonly duration: number
  readonly position: number
  /** The numbers of `HTMLMediaElement.readyState`, 1 to 4. */
  readonly readyState: number
  readonly buffered: ReadonlyArray<readonly [number, number]>
  /** Goes on, from there when that is another place. */
  play(from: number): void
  /** The picture stays. */
  stop(): void
  seek(to: number): void
  /** `volume` from 0 to 1. `rate` keeps the pitch. */
  set(volume: number, rate: number): void
  /** Frees the decoder and the texture. */
  release(): void
}

export interface VideoAdapter extends PluginBackedDeviceAdapter<'video'> {
  openVideo: (request: VideoRequest) => VideoHandle
  /** As `video.canPlayType()`. */
  canPlayVideo: (type: string) => '' | 'maybe' | 'probably'
}

export function isVideoAdapter(value: unknown): value is VideoAdapter {
  const { capability, openVideo: open, canPlayVideo: can } = (value ?? {}) as Partial<VideoAdapter>
  return capability === 'video' && typeof open === 'function' && typeof can === 'function'
}

export function getRegisteredVideoAdapter(): VideoAdapter | null {
  return registeredAdapter('video', isVideoAdapter)
}

/** Fits `document.platform.loadVideo` of `@vue-godot/dom`. Throws when no player is there. Call `release()` at the end. */
export function openVideo(request: VideoRequest): VideoHandle {
  const adapter = getRegisteredVideoAdapter()
  if (!adapter) throw createDeviceCapabilityError('missing-plugin', 'video', { message: 'Nothing here plays videos: no "video" adapter is registered.' })
  return adapter.openVideo(request)
}

/** Fits `document.platform.canPlayVideo`. */
export function canPlayVideo(type: string): '' | 'maybe' | 'probably' {
  return getRegisteredVideoAdapter()?.canPlayVideo(type) ?? ''
}
