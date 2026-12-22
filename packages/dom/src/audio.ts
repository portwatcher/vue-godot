import { delay, queueTask, absoluteUrl, warn } from './env.js'
import { Event } from './events.js'
import type { LoadedAudio } from './platform.js'
import { reflect } from './reflect.js'
import { DOMException, HTMLElement } from './tree.js'

const TICK = 250
const aborted = (): DOMException => new DOMException('play() was interrupted by pause() or a new source', 'AbortError')
const unsupported = (reason: string): DOMException => new DOMException(`The sound cannot be played: ${reason}`, 'NotSupportedError')

/** `<audio>` and `new Audio(url)`. The page never shows it: there are no built-in controls. */
export class HTMLAudioElement extends HTMLElement {
  declare autoplay: boolean
  declare loop: boolean
  declare controls: boolean
  declare preload: string
  declare crossOrigin: string
  /** The address of the sound that loads or plays. */
  currentSrc = ''
  paused = true
  error: { readonly code: number; readonly message: string } | null = null
  /** 0 nothing, 4 everything: a sound is loaded as a whole. */
  readyState = 0
  private sound: LoadedAudio | null = null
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

  get src(): string {
    const src = this.getAttribute('src')
    return src === null ? '' : absoluteUrl(src)
  }
  set src(value: string) {
    this.setAttribute('src', value)
  }
  get duration(): number {
    return this.sound?.duration ?? NaN
  }
  get ended(): boolean {
    return this.sound !== null && !this.running && this.position >= this.sound.duration
  }
  get currentTime(): number {
    return this.running && this.sound ? Math.min(this.sound.position, this.sound.duration) : this.position
  }
  set currentTime(value: number) {
    if (!Number.isFinite(value)) throw new TypeError('currentTime needs a finite number')
    this.position = Math.max(0, this.sound ? Math.min(value, this.sound.duration) : value)
    if (!this.sound) return
    if (this.running) this.sound.play(this.position)
    this.tell('seeking', 'timeupdate', 'seeked')
  }
  get volume(): number {
    return this.ownVolume
  }
  set volume(value: number) {
    if (!(value >= 0 && value <= 1)) throw new DOMException('The volume must be between 0 and 1', 'IndexSizeError')
    if (value === this.ownVolume) return
    this.ownVolume = value
    this.apply()
    this.tell('volumechange')
  }
  get muted(): boolean {
    return this.ownMuted
  }
  set muted(value: boolean) {
    if (Boolean(value) === this.ownMuted) return
    this.ownMuted = Boolean(value)
    this.apply()
    this.tell('volumechange')
  }
  get playbackRate(): number {
    return this.ownRate
  }
  set playbackRate(value: number) {
    if (!(value > 0)) throw new DOMException('This playback rate is not supported', 'NotSupportedError')
    if (value === this.ownRate) return
    this.ownRate = value
    this.apply()
    this.tell('ratechange')
  }

  play(): Promise<void> {
    if (this.error) return Promise.reject(unsupported(this.error.message))
    if (this.paused) {
      this.paused = false
      this.tell('play')
    }
    return new Promise((resolve, reject) => {
      this.waiting.push({ resolve, reject })
      if (this.sound) this.start()
      // A new source is read in a microtask, which starts the sound too.
      else if (!this.queued && !this.busy) this.fetch()
    })
  }
  pause(): void {
    if (this.paused) return
    this.halt()
    this.tell('timeupdate', 'pause')
    this.settle(aborted())
  }
  /** Starts again with the current source. */
  load(): void {
    this.reset()
    if (this.preload !== 'none' || this.autoplay) this.fetch()
  }
  canPlayType(type: string): '' | 'maybe' {
    return /^audio\/(mpeg|mp3|wav|wave|x-wav|ogg)\b(?!.*opus)/i.test(type) ? 'maybe' : ''
  }

  override _attributeChanged(name: string, old: string | null, value: string | null): void {
    if (name === 'muted' && old === null) this.muted = value !== null
    if (name === 'src' && value !== null) this.update()
  }
  override _childrenChanged(): void {
    if (!this.hasAttribute('src') && !this.currentSrc) this.update()
  }
  /** Several attributes in a row cause one request. */
  private update(): void {
    this.reset()
    if (this.queued) return
    this.queued = true
    void Promise.resolve().then(() => {
      this.queued = false
      if (this.preload !== 'none' || this.autoplay || !this.paused) this.fetch()
    })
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
    if (this.sound) this.tell('emptied')
    this.sound?.release()
    this.sound = null
    this.busy = false
    this.error = null
    this.position = this.readyState = 0
    this.currentSrc = ''
  }
  private fetch(): void {
    const url = this.address()
    if (!url) return this.paused ? undefined : this.fail('There is no source')
    const { platform } = this.ownerDocument
    if (!platform.loadAudio) {
      warn('`document.platform.loadAudio` is not set, so sounds stay silent')
      return this.fail('Sounds are not supported')
    }
    const request = ++this.request
    this.busy = true
    this.currentSrc = url
    this.tell('loadstart')
    const loadAudio = platform.loadAudio.bind(platform)
    // One step later: QuickJS reports a promise that is rejected before anybody listens.
    Promise.resolve().then(() => loadAudio(url, () => request === this.request && this.finish())).then(
      (sound) => {
        if (request !== this.request) return sound.release()
        this.busy = false
        this.sound = sound
        this.readyState = 4
        this.position = Math.min(this.position, sound.duration)
        this.apply()
        this.tell('durationchange', 'loadedmetadata', 'loadeddata', 'canplay', 'canplaythrough')
        if (this.autoplay && this.paused) void this.play().catch(() => undefined)
        else if (!this.paused) this.start()
      },
      (error: unknown) => {
        if (request === this.request) this.fail(error instanceof Error ? error.message : String(error))
      },
    )
  }
  private fail(message: string): void {
    this.busy = false
    this.paused = true
    this.error = { code: 4, message }
    this.tell('error')
    this.settle(unsupported(message))
  }

  private start(): void {
    const { sound } = this
    if (!sound) return
    if (!this.running) {
      if (this.position >= sound.duration) this.position = 0
      this.running = true
      this.wasConnected = this.isConnected
      sound.play(this.position)
      this.tell('playing')
      this.tick()
    }
    this.settle(null)
  }
  private tick(): void {
    this.stopTicks = delay(() => {
      if (!this.running) return
      // A page that goes away takes its sound with it, but `new Audio()` was never in the page.
      if (this.wasConnected && !this.isConnected) return this.pause()
      this.dispatchEvent(new Event('timeupdate'))
      if (this.running) this.tick()
    }, TICK)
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
    if (!this.running || !this.sound) return
    if (this.loop) {
      this.sound.play(0)
      return this.tell('seeking', 'timeupdate', 'seeked')
    }
    const { duration } = this.sound
    this.halt()
    this.position = duration
    this.tell('timeupdate', 'pause', 'ended')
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
  private tell(...types: string[]): void {
    queueTask(() => {
      for (const type of types) this.dispatchEvent(new Event(type))
    })
  }
}
reflect('boolean', [HTMLAudioElement], 'autoplay loop controls')
reflect('string', [HTMLAudioElement], 'preload crossOrigin')
