import { delay, queueTask, absoluteUrl, warn } from './env.js'
import { Event } from './events.js'
import type { LoadedAudio, PlayingStream, PlayingVideo, TimeSpan, VideoFailure } from './platform.js'
import { reflect } from './reflect.js'
import { DOMException, HTMLElement } from './tree.js'

const TICK = 250
const aborted = (): DOMException => new DOMException('play() was interrupted by pause() or a new source', 'AbortError')
const unsupported = (reason: string): DOMException => new DOMException(`The sound cannot be played: ${reason}`, 'NotSupportedError')
const FAILURES: Record<VideoFailure, number> = { network: 2, decode: 3, unsupported: 4 }
const NETWORK = { NETWORK_EMPTY: 0, NETWORK_IDLE: 1, NETWORK_LOADING: 2, NETWORK_NO_SOURCE: 3 }
const READY = { HAVE_NOTHING: 0, HAVE_METADATA: 1, HAVE_CURRENT_DATA: 2, HAVE_FUTURE_DATA: 3, HAVE_ENOUGH_DATA: 4 }

/** Parts of a sound or a video, in seconds. */
export class TimeRanges {
  constructor(private readonly spans: readonly TimeSpan[] = []) {}
  get length(): number {
    return this.spans.length
  }
  start(index: number): number {
    return this.at(index)[0]
  }
  end(index: number): number {
    return this.at(index)[1]
  }
  private at(index: number): TimeSpan {
    const span = this.spans[index]
    if (!span) throw new DOMException(`There is no range ${index}`, 'IndexSizeError')
    return span
  }
}

/** There are no subtitles. Players for the web ask `instanceof TextTrack` even so. */
export class TextTrack {}

/** For what the app did not set up or cannot have: an error event alone is easy to miss. */
export function refuse(reason: string): never {
  warn(reason)
  throw new Error(reason)
}

/** What `<audio>` and `<video>` have in common: a sound or a video from an address, or a `MediaStream` in `srcObject`. */
export class HTMLMediaElement extends HTMLElement {
  declare autoplay: boolean
  declare loop: boolean
  declare controls: boolean
  declare preload: string
  declare crossOrigin: string
  /** The address that loads or plays. */
  currentSrc = ''
  paused = true
  error: { readonly code: number; readonly message: string } | null = null
  /** 0 nothing, 4 everything: a sound is loaded as a whole. A video goes up and down. */
  readyState = 0
  private stream: object | null = null
  private sound: LoadedAudio | null = null
  /** @internal The `srcObject` or the video that plays, or that has nothing to show yet. It stays when the element moves to another window. */
  _playing: PlayingStream | PlayingVideo | null = null
  /** Where the sound stands while it does not run. */
  private position = 0
  /** The platform plays right now. */
  private running = false
  private busy = false
  private queued = false
  /** Grows with each source, so a late answer is known as such. */
  private request = 0
  private waiting: { resolve(): void; reject(error: unknown): void }[] = []
  private ownVolume = 1
  private ownMuted = false
  private ownRate = 1
  private stopTicks: (() => void) | null = null
  private wasConnected = false
  private hadHost = false
  /** The stream has ended. */
  private over = false
  /** The page knows this source. It gets no events when the stream opens again. */
  private known = false
  private canAutoplay = true
  /** The length stays known while the element is not in a page and has no player. */
  private length = NaN
  private isSeeking = false
  /** `loadeddata` was sent for this source. */
  private hadData = false

  get src(): string {
    const src = this.getAttribute('src')
    return src === null ? '' : absoluteUrl(src)
  }
  set src(value: string) {
    this.setAttribute('src', value)
  }
  /** A `MediaStream`. It goes before `src`. */
  get srcObject(): object | null {
    return this.stream
  }
  set srcObject(value: object | null) {
    if (value != null && typeof (value as { getTracks?: unknown }).getTracks !== 'function') throw new TypeError('srcObject must be a MediaStream or null')
    this.stream = value ?? null
    this.update()
  }
  get duration(): number {
    return this.sound?.duration ?? (this.readyState ? this.length : NaN)
  }
  get seeking(): boolean {
    return this.isSeeking
  }
  get buffered(): TimeRanges {
    return new TimeRanges(this.video?.buffered ?? (this.stream ? [] : this.whole()))
  }
  get seekable(): TimeRanges {
    return new TimeRanges(this.whole())
  }
  get networkState(): number {
    if (this.error) return NETWORK.NETWORK_NO_SOURCE
    if (this.busy || (this.video?.readyState ?? 4) < 4) return NETWORK.NETWORK_LOADING
    return this.currentSrc || this.stream ? NETWORK.NETWORK_IDLE : NETWORK.NETWORK_EMPTY
  }
  private whole(): TimeSpan[] {
    return Number.isFinite(this.duration) ? [[0, this.duration]] : []
  }
  private get video(): PlayingVideo | null {
    return this._playing && 'seek' in this._playing ? this._playing : null
  }
  get ended(): boolean {
    return this.over || (this.sound !== null && !this.running && this.position >= this.sound.duration)
  }
  get currentTime(): number {
    return this.running && this.sound && !this.isSeeking ? Math.min(this.sound.position, this.sound.duration) : this.position
  }
  set currentTime(value: number) {
    if (!Number.isFinite(value)) throw new TypeError('currentTime needs a finite number')
    // A stream has only its present.
    if (this.stream) return
    this.position = Math.max(0, this.sound ? Math.min(value, this.sound.duration) : value)
    if (!this.sound) return
    if (this.video) {
      this.isSeeking = true
      this.video.seek(this.position)
      this._tell('seeking')
      return
    }
    if (this.running) this.sound.play(this.position)
    this._tell('seeking', 'timeupdate', 'seeked')
  }
  get volume(): number {
    return this.ownVolume
  }
  set volume(value: number) {
    if (!(value >= 0 && value <= 1)) throw new DOMException('The volume must be between 0 and 1', 'IndexSizeError')
    if (value === this.ownVolume) return
    this.ownVolume = value
    this.apply()
    this._tell('volumechange')
  }
  get muted(): boolean {
    return this.ownMuted
  }
  set muted(value: boolean) {
    if (Boolean(value) === this.ownMuted) return
    this.ownMuted = Boolean(value)
    this.apply()
    this._tell('volumechange')
  }
  get playbackRate(): number {
    return this.ownRate
  }
  set playbackRate(value: number) {
    if (!(value > 0)) throw new DOMException('This playback rate is not supported', 'NotSupportedError')
    if (value === this.ownRate || this.stream) return
    this.ownRate = value
    this.apply()
    this._tell('ratechange')
  }

  play(): Promise<void> {
    if (this.error) return Promise.reject(unsupported(this.error.message))
    this.canAutoplay = this.over = false
    if (this.paused) {
      this.paused = false
      this._tell('play')
    }
    return new Promise((resolve, reject) => {
      this.waiting.push({ resolve, reject })
      if (this.sound) this.start()
      // A new source is read in a microtask, which starts the sound too.
      else if (!this.queued && !this.busy) this.fetch()
    })
  }
  pause(): void {
    this.canAutoplay = false
    if (this.paused) return
    this.halt()
    this._tell('timeupdate', 'pause')
    this.settle(aborted())
    if (!this._id) this._letGo()
  }
  /** Starts again with the current source. */
  load(): void {
    this.reset()
    if (this.isEager()) this.fetch()
  }
  canPlayType(type: string): '' | 'maybe' | 'probably' {
    return /^audio\/(mpeg|mp3|wav|wave|x-wav|ogg)\b(?!.*opus)/i.test(type) ? 'maybe' : ''
  }

  override _attributeChanged(name: string, old: string | null, value: string | null): void {
    if (name === 'muted' && old === null) this.muted = value !== null
    if (name === 'src' && value !== null) this.update()
  }
  override _childrenChanged(): void {
    if (!this.hasAttribute('src') && !this.currentSrc && !this.stream) this.update()
  }
  /** Several attributes in a row cause one request. */
  private update(): void {
    this.reset()
    if (this.queued) return
    this.queued = true
    void Promise.resolve().then(() => {
      this.queued = false
      if (this.isEager() || !this.paused) this.fetch()
    })
  }
  private isEager(): boolean {
    return this.stream !== null || this.preload !== 'none' || this.autoplay
  }

  private address(): string {
    if (this.hasAttribute('src')) return this.src
    for (const child of this.children) {
      const src = child.localName === 'source' ? child.getAttribute('src') : null
      if (src && this.canPlayType(child.getAttribute('type') ?? 'audio/mpeg')) return absoluteUrl(src)
    }
    return ''
  }
  private reset(): void {
    this.request++
    this.halt()
    this.settle(aborted())
    if (this.sound) this._tell('emptied')
    this.position = this.readyState = 0
    this.length = NaN
    this.isSeeking = this.hadData = false
    if (this._playing) this._letGo()
    this.sound?.release()
    this.sound = null
    this.busy = this.over = this.known = false
    this.canAutoplay = true
    this.error = null
    this.currentSrc = ''
  }
  /** @internal Shows what the stream or the video has now, also when it has nothing any more. Without this method only the sound plays. */
  _show?(): void
  /** @internal Frees the stream or the video, because the page can forget the element at any time. It opens again when it plays or comes back. */
  _letGo(): void {
    const { _playing } = this
    if (!_playing) return
    this.request++
    this.busy = this.isSeeking = false
    this.sound = this._playing = null
    _playing.release()
    this._show?.()
  }
  /** @internal Opens it again after `_letGo()`. */
  _reopen(): void {
    if ((this.stream || this.currentSrc) && !this._playing && !this.queued && !this.over && !this.error) this.fetch()
  }
  private async open(url: string, onEnd: () => void): Promise<LoadedAudio> {
    const { stream } = this
    const { platform } = this.ownerDocument
    if (!stream) return this._loadFile(url, onEnd)
    if (!platform.playStream) refuse('`document.platform.playStream` is not set, so a MediaStream does not play')
    const playing = (this._playing = platform.playStream(stream, onEnd, this._show && (() => this._show!())))
    await playing.ready
    return playing
  }
  /** @internal */
  _loadFile(url: string, onEnd: () => void): Promise<LoadedAudio> {
    const { platform } = this.ownerDocument
    if (!platform.loadAudio) refuse('`document.platform.loadAudio` is not set, so sounds stay silent')
    return platform.loadAudio(url, onEnd)
  }
  /** @internal The video says that something is different. */
  _changed(): void {
    const { video, readyState } = this
    // The rest follows when the element knows the size and the length.
    if (!video || !this.sound) return
    if (video.duration !== this.length) {
      this.length = video.duration
      this._tell('durationchange')
    }
    this._tell('progress')
    this.readyState = video.readyState
    const passed = (level: number): boolean => readyState < level && video.readyState >= level
    if (video.readyState >= READY.HAVE_CURRENT_DATA && !this.hadData) {
      this.hadData = true
      this._tell('loadeddata')
    }
    if (passed(READY.HAVE_FUTURE_DATA)) this._tell('canplay')
    if (passed(READY.HAVE_ENOUGH_DATA)) this._tell('canplaythrough')
    if (passed(READY.HAVE_FUTURE_DATA) && this.running) this.goesOn()
    if (this.running && readyState >= READY.HAVE_FUTURE_DATA && video.readyState < READY.HAVE_FUTURE_DATA) this._tell('waiting')
  }
  /** @internal */
  _seeked(): void {
    if (!this.isSeeking) return
    this.isSeeking = false
    this._tell('timeupdate', 'seeked')
  }
  /** @internal The video ended with an error in the middle. */
  _broke(reason: VideoFailure, message: string): void {
    if (this.sound) this.fail(message, FAILURES[reason])
  }
  private fetch(): void {
    const { stream, known } = this
    const url = stream ? '' : this.address()
    if (!stream && !url) return this.paused ? undefined : this.fail('There is no source')
    const request = ++this.request
    this.busy = true
    this.currentSrc = url
    if (!known) this._tell('loadstart')
    this.open(url, () => request === this.request && this.finish()).then(
      (sound) => {
        // `_letGo()` has released a stream or a video already.
        if (request !== this.request) return stream || this._show ? undefined : sound.release()
        this.busy = false
        this.sound = sound
        this.known = true
        this.length = sound.duration
        this.position = Math.min(this.position, sound.duration)
        this.apply()
        const { video } = this
        if (!video) this.readyState = READY.HAVE_ENOUGH_DATA
        else if (!known) this.readyState = READY.HAVE_METADATA
        if (!known) {
          this._tell('durationchange', ...(this._playing?.width ? ['resize'] : []), 'loadedmetadata', ...(video ? [] : ['loadeddata', 'canplay', 'canplaythrough']))
        }
        if (video && this.position > 0) video.seek(this.position)
        this._changed()
        if (this.autoplay && this.canAutoplay && this.paused) void this.play().catch(() => undefined)
        else if (!this.paused) this.start()
        // Nobody would free the player of an element that the page forgets.
        else if (video && !this._id) this._letGo()
      },
      (error: unknown) => {
        if (request === this.request) this.fail(error instanceof Error ? error.message : String(error))
      },
    )
  }
  private fail(message: string, code = FAILURES.unsupported): void {
    if (this.running) this.halt()
    this.busy = false
    this.paused = true
    this.error = { code, message }
    if (this.video) this._letGo()
    this._tell('error')
    this.settle(unsupported(message))
  }

  private start(): void {
    const { sound } = this
    if (!sound) return
    if (!this.running) {
      if (this.position >= sound.duration) this.position = 0
      this.running = true
      this.wasConnected = this.isConnected
      this.hadHost = this.ownerDocument._bridge.host !== null
      sound.play(this.position)
      this.tick()
      if ((this.video?.readyState ?? 4) < READY.HAVE_FUTURE_DATA) this._tell('waiting')
      else return this.goesOn()
    }
    if ((this.video?.readyState ?? 4) >= READY.HAVE_FUTURE_DATA) this.settle(null)
  }
  private goesOn(): void {
    this._tell('playing')
    this.settle(null)
  }
  private tick(): void {
    this.stopTicks = delay(() => {
      if (!this.running) return
      if (this.isGone()) return this.pause()
      this.dispatchEvent(new Event('timeupdate'))
      if (this.running) this.tick()
    }, TICK)
  }
  private isGone(): boolean {
    // A page that goes away takes its sound with it, but `new Audio()` was never in the page.
    if (this.wasConnected && !this.isConnected) return true
    // The window has closed. The players of a stream or a video belong to no window, so nothing else would stop them.
    return this._playing !== null && this.hadHost && !this.ownerDocument._bridge.host
  }
  private halt(): void {
    this.position = this.currentTime
    this.paused = true
    this.stopTicks?.()
    this.stopTicks = null
    if (this.running) this.sound?.stop()
    this.running = false
  }
  /** The platform reached the end of the sound. */
  private finish(): void {
    if (this.stream) return this.finishStream()
    if (!this.running || !this.sound) return
    if (this.loop) {
      this.position = 0
      this.sound.play(0)
      return this._tell('seeking', 'timeupdate', 'seeked')
    }
    const { duration } = this.sound
    this.halt()
    this.position = duration
    this._tell('timeupdate', 'pause', 'ended')
  }
  private finishStream(): void {
    const wasPaused = this.paused
    this.halt()
    this.over = true
    this._tell('timeupdate', ...(wasPaused ? [] : ['pause']), 'ended')
    this.settle(aborted())
    // A page still shows the last picture.
    if (!this._id || !this.sound) this._letGo()
  }
  private apply(): void {
    this.sound?.set(this.ownMuted ? 0 : this.ownVolume, this.ownRate)
  }
  private settle(error: DOMException | null): void {
    for (const { resolve, reject } of this.waiting.splice(0)) {
      if (error) reject(error)
      else resolve()
    }
  }
  /** @internal */
  _tell(...types: string[]): void {
    queueTask(() => {
      for (const type of types) this.dispatchEvent(new Event(type))
    })
  }
}
for (const target of [HTMLMediaElement, HTMLMediaElement.prototype]) Object.assign(target, NETWORK, READY)
reflect('boolean', [HTMLMediaElement], 'autoplay loop controls defaultMuted:muted')
reflect('string', [HTMLMediaElement], 'preload crossOrigin')

/** `<audio>` and `new Audio(url)`. The page never shows it: there are no built-in controls. */
export class HTMLAudioElement extends HTMLMediaElement {}
