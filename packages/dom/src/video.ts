import { HTMLMediaElement, refuse } from './audio.js'
import type { Bridge } from './bridge.js'
import { absoluteUrl, reportError } from './env.js'
import { shownSize } from './image.js'
import type { LoadedAudio, LoadedImage, PlayingVideo, Size } from './platform.js'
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
 * `<video>` for a `MediaStream` in `srcObject`, and for the addresses that `document.platform.loadVideo` can play.
 * `controls` does nothing.
 *
 * The engine has the texture of the video, so a new picture costs the page nothing.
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
  /** Shown until the video plays or seeks. */
  private cover: LoadedImage | null = null
  private coverUrl = ''
  private coverRequest = 0
  private begun = false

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
  getVideoPlaybackQuality(): { creationTime: number; totalVideoFrames: number; droppedVideoFrames: number } {
    const { _playing } = this
    const dropped = _playing && 'dropped' in _playing ? _playing.dropped : 0
    return { creationTime: clock.performance.now(), totalVideoFrames: (_playing?.frames ?? 0) + dropped, droppedVideoFrames: dropped }
  }
  override canPlayType(type: string): '' | 'maybe' | 'probably' {
    return this.ownerDocument.platform.canPlayVideo?.(type) ?? ''
  }
  override async _loadFile(url: string, onEnd: () => void): Promise<LoadedAudio> {
    const { platform } = this.ownerDocument
    if (!platform.loadVideo) refuse('`document.platform.loadVideo` is not set, so <video> plays only a MediaStream in `srcObject`')
    // A late word of the last video must not reach this one.
    const own = (work: () => void) => (): void => {
      if (video && this._playing === video) work()
    }
    let video: PlayingVideo | null = null
    video = platform.loadVideo({
      url,
      preload: this.preload === 'metadata' && !this.autoplay && this.paused ? 'metadata' : 'auto',
      onEnd,
      onFrame: own(() => this._show()),
      onChange: own(() => this._changed()),
      onSeeked: own(() => this._seeked()),
      onPause: own(() => this.pause()),
      onError: (reason, message) => own(() => this._broke(reason, message))(),
    })
    this._playing = video
    await video.ready
    this._show()
    return video
  }

  override _attributeChanged(name: string, old: string | null, value: string | null): void {
    super._attributeChanged(name, old, value)
    if (name === 'poster') this.loadCover()
    // Another source has a cover again.
    if (name === 'src' && value !== null) this.restoreCover()
  }
  private restoreCover(): void {
    this.begun = false
    this.loadCover()
  }
  private loadCover(): void {
    const poster = this.getAttribute('poster')
    const url = poster && !this.begun ? absoluteUrl(poster) : ''
    if (url && url === this.coverUrl) return
    this.dropCover()
    const { platform } = this.ownerDocument
    if (!url || !this._id || !platform.loadImage) return
    this.coverUrl = url
    const request = this.coverRequest
    platform.loadImage(url, (source) => shownSize(this, source)).then(
      (picture) => {
        if (request !== this.coverRequest) return picture.release()
        this.cover = picture
        this.write()
      },
      // As in browsers: no picture and no event.
      () => undefined,
    )
  }
  private dropCover(): void {
    this.coverRequest++
    this.coverUrl = ''
    if (!this.cover) return
    this.cover.release()
    this.cover = null
    this.write()
  }

  override _show(): void {
    const { size, _playing } = this
    const { texture = null, frames = 0 } = _playing ?? {}
    const { width, height } = _playing?.width ? _playing : this.readyState ? size : NONE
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
    if (!this.begun && (!this.paused || this.seeking || this.currentTime > 0)) {
      this.begun = true
      this.dropCover()
    }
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
    const { width, height } = this.cover ?? this.size
    bridge.batch.setNaturalSize(this._id, width || EMPTY.width, height || EMPTY.height)
    bridge.defer(this)
  }
  override _settle(bridge: Bridge): void {
    bridge.host?.setTexture(this._id, this.cover?.texture ?? this.texture)
  }
  override _writeState(): void {
    this.write()
    this.loadCover()
    this._reopen()
  }
  override _released(): void {
    // Not at once: the page can put it into another place in the same turn, also in another window.
    void Promise.resolve().then(() => {
      if (this._id) return
      this.pause()
      this._letGo()
      this.dropCover()
    })
  }
}
reflect('boolean', [HTMLVideoElement], 'playsInline')
reflect('string', [HTMLVideoElement], 'poster')
reflect('number', [HTMLVideoElement], 'width height')
// The children are for browsers without `<video>`.
for (const key of ['_hasState', '_leaf']) Object.defineProperty(HTMLVideoElement.prototype, key, { value: true })
