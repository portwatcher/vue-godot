import type { ElementHost, Environment } from '@vue-godot/css'
import type { HTMLAudioElement } from './audio.js'
import type { Document } from './document.js'
import { resolveUrl } from './env.js'
import { defineHandlers, Event, EventTarget, MediaQueryListEvent } from './events.js'
import type { HTMLImageElement } from './image.js'
import { matchesMedia } from './media.js'
import { checkIntersections } from './observers.js'
import type { Selection } from './selection.js'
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

/** The members of `window` that belong to its document. The others, such as `setTimeout` and the classes, are the same in all windows. */
export interface DocumentWindow extends Pick<EventTarget, 'addEventListener' | 'removeEventListener' | 'dispatchEvent'> {
  readonly window: DocumentWindow
  readonly self: DocumentWindow
  readonly document: Document
  readonly innerWidth: number
  readonly innerHeight: number
  readonly devicePixelRatio: number
  readonly scrollX: number
  readonly scrollY: number
  readonly Image: new (width?: number, height?: number) => HTMLImageElement
  readonly Audio: new (src?: string) => HTMLAudioElement
  matchMedia(query: string): MediaQueryList
  getComputedStyle(element: Element, pseudoElement?: string | null): ComputedStyle
  getSelection(): Selection
  scrollTo(target: ScrollOptions | number, top?: number): void
  scrollBy(target: ScrollOptions | number, top?: number): void
  /** Asks `document.onNavigate`. There is no window to return. */
  open(url?: string, target?: string): null
}

type AddListener = (type: string, listener: (event: Event) => void) => void
/** `@vue-godot/browser` sends `popstate`, `storage` and `online` to its own target. Every window passes them on. */
let listenOutside: AddListener | null = null
export function followOuterEvents(addEventListener: AddListener): void {
  listenOutside = addEventListener
}

/** Copies the fields of an event of another library, such as `state` or `key`. */
function foreign(type: string, source: object): Event {
  const event = new Event(type)
  const values = source as Record<string, unknown>
  for (const key of Object.keys(source)) if (!(key in event)) Object.defineProperty(event, key, { value: values[key] })
  return event
}

/** The part of `window` that belongs to the document. */
export class WindowTarget extends EventTarget {
  environment = DEFAULT_ENVIRONMENT
  private face: DocumentWindow | null = null
  private readonly forwarded = new Set<string>()
  /** @internal */ readonly queries = new Set<MediaQueryList>()

  constructor(private readonly document: Document) {
    super()
  }
  /** What a script sees: `globalThis` after `installDom()`, else an object of its own over `globalThis`. */
  override _eventFace(): DocumentWindow & EventTarget {
    return (this.face ?? this.define(Object.create(globalThis))) as DocumentWindow & EventTarget
  }
  /** Puts the members on `target`, which is `window` from here on. */
  define(target: object): DocumentWindow {
    const { document } = this
    const members: Omit<DocumentWindow, `inner${string}` | `scroll${'X' | 'Y'}` | 'devicePixelRatio' | 'Image' | 'Audio'> = {
      window: target as DocumentWindow,
      self: target as DocumentWindow,
      document,
      addEventListener: (type, listener, options) => {
        this.forward(type)
        this.addEventListener(type, listener, options)
      },
      removeEventListener: this.removeEventListener.bind(this),
      dispatchEvent: this.dispatchEvent.bind(this),
      matchMedia: this.matchMedia.bind(this),
      getComputedStyle: this.getComputedStyle.bind(this),
      getSelection: () => document.getSelection(),
      scrollTo: this.scrollTo.bind(this),
      scrollBy: this.scrollBy.bind(this),
      open: (url = '', name = '_blank') => {
        document._navigate({ href: resolveUrl(String(url))?.href ?? String(url), target: String(name), download: null })
        return null
      },
    }
    const makers = {
      Image: function Image(width?: number, height?: number) {
        const image = document.createElement('img') as HTMLImageElement
        if (width !== undefined) image.width = width
        if (height !== undefined) image.height = height
        return image
      },
      Audio: function Audio(src?: string) {
        const audio = document.createElement('audio') as HTMLAudioElement
        audio.preload = 'auto'
        if (src !== undefined) audio.src = src
        return audio
      },
    }
    // Defined and not assigned: a name can be read-only on `globalThis`, which a further window has as its prototype.
    for (const [name, value] of Object.entries({ ...members, ...makers })) {
      Object.defineProperty(target, name, { configurable: true, enumerable: true, writable: true, value })
    }
    const live = {
      innerWidth: () => this.environment.width,
      innerHeight: () => this.environment.height,
      devicePixelRatio: () => this.environment.pixelRatio,
      scrollX: () => document.scrollingElement.scrollLeft,
      scrollY: () => document.scrollingElement.scrollTop,
    }
    for (const [name, get] of Object.entries(live)) Object.defineProperty(target, name, { configurable: true, enumerable: true, get })
    return (this.face = target as DocumentWindow)
  }
  private forward(type: string): void {
    if (!listenOutside || this.forwarded.has(type)) return
    this.forwarded.add(type)
    listenOutside(type, (event) => this.dispatchEvent(event instanceof Event ? event : foreign(type, event)))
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
    if (environment.hover) this.document._bridge.watchMouse()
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
        ? (element.ownerDocument._bridge.read()?.getComputedValue(element._id, name, pseudo) ?? '')
        : pseudo
          ? ''
          : element.style.getPropertyValue(name),
    )
  }
  scrollTo(target: ScrollOptions | number, top?: number): void {
    this.document.scrollingElement.scrollTo(target, top)
  }
  scrollBy(target: ScrollOptions | number, top?: number): void {
    this.document.scrollingElement.scrollBy(target, top)
  }
}
