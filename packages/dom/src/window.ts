import type { ElementHost, Environment } from '@vue-godot/css'
import type { Document } from './document.js'
import { defineHandlers, Event, EventTarget, MediaQueryListEvent } from './events.js'
import { matchesMedia } from './media.js'
import { checkIntersections } from './observers.js'
import { ComputedStyle } from './style.js'
import type { Element, ScrollOptions } from './tree.js'

const DEFAULT_ENVIRONMENT: Environment = {
  width: 1024,
  height: 768,
  pixelRatio: 1,
  dark: false,
  reducedMotion: false,
  hover: true,
  safeArea: [0, 0, 0, 0],
}

export class MediaQueryList extends EventTarget {
  private last: boolean
  constructor(
    readonly media: string,
    private readonly view: WindowTarget,
  ) {
    super()
    this.last = this.matches
  }
  get matches(): boolean {
    return matchesMedia(this.media, this.view.environment)
  }
  /** Only lists with a listener are kept, so asking once for `matches` leaves nothing behind. */
  override _listenerAdded(): void {
    this.view.queries.add(this)
  }
  override removeEventListener(...values: Parameters<EventTarget['removeEventListener']>): void {
    super.removeEventListener(...values)
    if (!this._listeners) this.view.queries.delete(this)
  }
  addListener(listener: (event: Event) => void): void {
    this.addEventListener('change', listener)
  }
  removeListener(listener: (event: Event) => void): void {
    this.removeEventListener('change', listener)
  }
  /** @internal */
  _update(): void {
    const { matches } = this
    if (matches === this.last) return
    this.last = matches
    this.dispatchEvent(new MediaQueryListEvent('change', { media: this.media, matches }))
  }
}
defineHandlers(MediaQueryList.prototype, 'change')

/** The part of `window` that belongs to the document. `installDom` puts its members on `globalThis`. */
export class WindowTarget extends EventTarget {
  environment = DEFAULT_ENVIRONMENT
  /** Set when these members are the global ones, so `currentTarget` is `window`. */
  face: EventTarget | null = null
  /** @internal */ readonly queries = new Set<MediaQueryList>()

  constructor(private readonly document: Document) {
    super()
  }
  override _eventFace(): EventTarget {
    return this.face ?? this
  }
  override _listenerAdded(type: string): void {
    this.document._bridge.want(type)
  }

  setEnvironment(environment: Environment, host: ElementHost | null): void {
    const old = this.environment
    this.environment = environment
    host?.setEnvironment(environment)
    for (const query of this.queries) query._update()
    checkIntersections(this.document._bridge)
    for (const image of [...this.document._images]) image._environmentChanged()
    if (old.width !== environment.width || old.height !== environment.height) this.dispatchEvent(new Event('resize'))
  }
  matchMedia(query: string): MediaQueryList {
    return new MediaQueryList(query, this)
  }
  getComputedStyle(element: Element, pseudoElement?: string | null): ComputedStyle {
    const pseudo = pseudoElement === '::before' || pseudoElement === '::after' ? pseudoElement : undefined
    // Outside the engine there is no cascade; the inline style is the best answer.
    return new ComputedStyle((name) =>
      element._id
        ? (this.document._bridge.read()?.getComputedValue(element._id, name, pseudo) ?? '')
        : pseudo
          ? ''
          : element.style.getPropertyValue(name),
    )
  }
  scrollTo(target: ScrollOptions | number, top?: number): void {
    this.document.documentElement.scrollTo(target, top)
  }
  scrollBy(target: ScrollOptions | number, top?: number): void {
    this.document.documentElement.scrollBy(target, top)
  }
}
