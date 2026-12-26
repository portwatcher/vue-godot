import { HTMLMediaElement, refuse } from './audio.js'
import type { Bridge } from './bridge.js'
import { reportError } from './env.js'
import type { LoadedAudio, Size } from './platform.js'
import { reflect } from './reflect.js'

export interface VideoFrameMetadata {
  presentationTime: number
  expectedDisplayTime: number
  width: number
  height: number
  mediaTime: number
  presentedFrames: number
}
type FrameCallback = (now: number, metadata: VideoFrameMetadata) => void

/** The size of the box before the first picture, as in browsers. */
const EMPTY = { width: 300, height: 150 }
const NONE: Size = { width: 0, height: 0 }
const clock = globalThis as unknown as { performance: { now(): number } }

/**
 * `<video>` for a `MediaStream` in `srcObject`. Files, `poster` and controls do not work.
 *
 * The engine has the texture of the stream, so a new picture costs the page nothing.
 */
export class HTMLVideoElement extends HTMLMediaElement {
  declare playsInline: boolean
  declare poster: string
  declare width: number
  declare height: number
  /** Of the last picture. It stays while the stream is closed because the element is not in a page. */
  private size = NONE
  private texture: object | null = null
  private frames = 0
  private callbacks = new Map<number, FrameCallback>()
  private lastCallback = 0

  get videoWidth(): number {
    return this.size.width
  }
  get videoHeight(): number {
    return this.size.height
  }
  requestVideoFrameCallback(callback: FrameCallback): number {
    this.callbacks.set(++this.lastCallback, callback)
    return this.lastCallback
  }
  cancelVideoFrameCallback(handle: number): void {
    this.callbacks.delete(handle)
  }
  override canPlayType(): '' {
    return ''
  }
  override _loadFile(): Promise<LoadedAudio> {
    return refuse('<video> plays only a MediaStream in `srcObject`')
  }

  override _show(): void {
    const { size, _playing } = this
    const { texture = null, frames = 0 } = _playing ?? {}
    const { width, height } = _playing && frames ? _playing : this.readyState ? size : NONE
    const resized = width !== size.width || height !== size.height
    if (resized || texture !== this.texture) {
      this.size = { width, height }
      this.texture = texture
      if (resized && this.readyState) this._tell('resize')
      this.write()
    }
    const isNew = frames > this.frames
    this.frames = frames
    if (!isNew) return
    if (this._id) this.ownerDocument._bridge.screen?.pictureChanged()
    this.callBack({ width, height, presentedFrames: frames })
  }
  private callBack(frame: Pick<VideoFrameMetadata, 'width' | 'height' | 'presentedFrames'>): void {
    if (!this.callbacks.size) return
    // One that asks again waits for the next picture.
    const callbacks = [...this.callbacks.values()]
    this.callbacks.clear()
    const now = clock.performance.now()
    for (const callback of callbacks) {
      try {
        callback(now, { ...frame, presentationTime: now, expectedDisplayTime: now, mediaTime: this.currentTime })
      } catch (error) {
        reportError(error)
      }
    }
  }

  private write(): void {
    if (!this._id) return
    const { _bridge: bridge } = this.ownerDocument
    bridge.batch.setNaturalSize(this._id, this.size.width || EMPTY.width, this.size.height || EMPTY.height)
    bridge.defer(this)
  }
  /** The children are for browsers without `<video>`. */
  override _materializeChildren(): void {}
  override _settle(bridge: Bridge): void {
    bridge.host?.setTexture(this._id, this.texture)
  }
  override _writeState(): void {
    this.write()
    this._reopen()
  }
  override _released(): void {
    // Not at once: the page can put it into another place in the same turn, also in another window.
    void Promise.resolve().then(() => {
      if (this._id) return
      this.pause()
      this._letGo()
    })
  }
}
reflect('boolean', [HTMLVideoElement], 'playsInline')
reflect('string', [HTMLVideoElement], 'poster')
reflect('number', [HTMLVideoElement], 'width height')
for (const key of ['_hasState', '_leaf']) Object.defineProperty(HTMLVideoElement.prototype, key, { value: true })
