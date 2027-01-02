import type { Bridge } from './bridge.js'
import type { Document } from './document.js'
import { reportError, absoluteUrl, warn } from './env.js'
import { Event } from './events.js'
import { matchesMedia, pixels } from './media.js'
import { IntersectionObserver } from './observers.js'
import type { LoadedImage, Size } from './platform.js'
import { reflect } from './reflect.js'
import { DOMException, HTMLElement } from './tree.js'

interface Choice {
  url: string
  /** Picture pixels for each CSS pixel of the natural size. */
  density: number
}

/** The candidates of `srcset`. URLs may contain commas, but do not end with one. */
function parseSrcset(text: string): { url: string; width: number | null; density: number }[] {
  return [...text.matchAll(/\s*,*\s*(\S*[^\s,])(?:\s+([\d.]+)([wx]))?\s*(?:,|$)/g)].map(([, url, number, unit]) => ({
    url,
    width: unit === 'w' ? Number(number) : null,
    density: unit === 'x' ? Number(number) : 1,
  }))
}

/** `sizes`: the first entry whose condition holds. The default is the whole viewport. */
function slotWidth(sizes: string, document: Document): number {
  const { environment } = document._window
  for (const entry of sizes.split(/,(?![^(]*\))/)) {
    const [, media, length] = /^\s*(?:(.*\))\s+)?(\S.*?)\s*$/.exec(entry) ?? []
    if (!length || (media && !matchesMedia(media, environment))) continue
    const width = pixels(length, environment)
    if (!Number.isNaN(width)) return width
    warn(`\`sizes\` has a length that is not supported: ${length}`)
  }
  return environment.width
}

const LAZY_MARGIN = '800px'
const lazy = new WeakMap<Document, IntersectionObserver>()
function whenNear(image: HTMLImageElement): void {
  const document = image.ownerDocument
  let observer = lazy.get(document)
  if (!observer) {
    observer = new IntersectionObserver(
      (entries, self) => {
        for (const { target, isIntersecting } of entries) {
          if (!isIntersecting) continue
          self.unobserve(target)
          ;(target as HTMLImageElement)._near()
        }
      },
      { rootMargin: LAZY_MARGIN },
    )
    lazy.set(document, observer)
  }
  observer.observe(image)
}

/** How many physical pixels of a picture the page shows. Transforms do not count, because an animation can start at 0. */
export function shownSize(element: HTMLElement, source: Size, density = 1): Size | null {
  if (!element._id) return null
  const { _bridge: bridge, _window: view } = element.ownerDocument
  bridge.batch.setNaturalSize(element._id, source.width / density, source.height / density)
  const box = bridge.read()?.getMetrics(element._id).offset
  if (!box?.width || !box.height) return null
  const scale = Math.max(box.width / source.width, box.height / source.height) * view.environment.pixelRatio
  return { width: source.width * scale, height: source.height * scale }
}

export class HTMLImageElement extends HTMLElement {
  declare srcset: string
  declare sizes: string
  declare alt: string
  declare loading: string
  declare decoding: string
  /** The address of the picture that loads or is shown. */
  currentSrc = ''
  /** Only while the engine has the element: a page forgets its elements without a word, and the cache must be able to drop the picture. */
  private picture: LoadedImage | null = null
  /** Of the last picture, also when it is not held any more. */
  private size: Size | null = null
  /** The same address can be asked for again. */
  private failed = false
  /** There is no picture, and none is on its way: the page shows the `alt`. */
  private missing = false
  /** The text that the engine has. */
  private told: string | null = null
  /** The element came back and gets its picture from the cache. The page does not notice. */
  private quiet = false
  private density = 1
  /** Grows with each request, so a late answer is known as such. */
  private request = 0
  private queued = false
  private near = false
  private busy = false
  /** The page asked for this size, in physical pixels. Null for the full size. */
  private fitted: Size | null = null
  private waiting: { resolve(): void; reject(error: unknown): void }[] = []

  get src(): string {
    const src = this.getAttribute('src')
    return src === null ? '' : absoluteUrl(src)
  }
  set src(value: string) {
    this.setAttribute('src', value)
  }
  get naturalWidth(): number {
    return this.size ? Math.round(this.size.width / this.density) : 0
  }
  get naturalHeight(): number {
    return this.size ? Math.round(this.size.height / this.density) : 0
  }
  get width(): number {
    return this._id ? this.offsetWidth : Number(this.getAttribute('width')) || this.naturalWidth
  }
  set width(value: number) {
    this.setAttribute('width', value)
  }
  get height(): number {
    return this._id ? this.offsetHeight : Number(this.getAttribute('height')) || this.naturalHeight
  }
  set height(value: number) {
    this.setAttribute('height', value)
  }
  /** The colour that most of the shown picture has, from 0 to 255. Not in a browser: there is no `<canvas>` here to find it with. */
  get mainColor(): readonly [red: number, green: number, blue: number] | null {
    return this.picture?.color ?? null
  }
  get complete(): boolean {
    return !this.queued && (!this.busy || this.quiet)
  }
  decode(): Promise<void> {
    if (this.complete) return this.size ? Promise.resolve() : Promise.reject(broken())
    return new Promise((resolve, reject) => this.waiting.push({ resolve, reject }))
  }

  override _attributeChanged(name: string): void {
    if (name === 'src' || name === 'srcset' || name === 'sizes' || name === 'loading') this.update()
    else if (name === 'alt') this.tell()
  }
  /** Several attributes in a row cause one request. */
  private update(): void {
    if (this.queued) return
    this.queued = true
    void Promise.resolve().then(() => {
      this.queued = false
      this.load(this.choose())
    })
  }
  private choose(): Choice | null {
    const src = this.getAttribute('src')
    const list = parseSrcset(this.getAttribute('srcset') ?? '')
    const { pixelRatio } = this.ownerDocument._window.environment
    const slot = list.some((entry) => entry.width) ? slotWidth(this.getAttribute('sizes') ?? '', this.ownerDocument) : 0
    const choices = list.map(({ url, width, density }): Choice => ({ url, density: width && slot ? width / slot : density }))
    if (src && !list.some((entry) => entry.width || entry.density === 1)) choices.push({ url: src, density: 1 })
    choices.sort((a, b) => a.density - b.density)
    return choices.find((entry) => entry.density >= pixelRatio) ?? choices[choices.length - 1] ?? null
  }

  private load(choice: Choice | null, again = false, quiet = false): void {
    if (!choice) {
      this.request++
      this.busy = false
      this.currentSrc = ''
      this.missing = true
      this.show(null, 1)
      return
    }
    const url = absoluteUrl(choice.url)
    if (url === this.currentSrc && !again && !this.failed) return
    if (this.getAttribute('loading')?.toLowerCase() === 'lazy' && !this.near) {
      // A lazy picture outside the document waits until it is inserted.
      if (this._id) whenNear(this)
      return
    }
    const { platform } = this.ownerDocument
    if (!platform.loadImage) return warn('`document.platform.loadImage` is not set, so pictures stay empty')
    const request = ++this.request
    this.busy = true
    // Another picture starts empty. A new try for the same one leaves the text alone.
    if (url !== this.currentSrc) {
      this.missing = false
      this.tell()
    }
    this.failed = false
    this.quiet = quiet
    this.currentSrc = url
    platform.loadImage(url, (source) => (request === this.request ? this.fit(source, choice.density) : null)).then(
      (picture) => {
        if (request !== this.request) return picture.release()
        this.busy = this.missing = false
        this.show(picture, choice.density)
        for (const { resolve } of this.waiting.splice(0)) resolve()
        if (!quiet) this.dispatchEvent(new Event('load'))
      },
      (error: unknown) => {
        if (request !== this.request) return
        this.busy = false
        this.failed = this.missing = true
        this.show(null, 1)
        for (const { reject } of this.waiting.splice(0)) reject(broken())
        if (!this.dispatchEvent(new Event('error', { cancelable: true }))) return
        reportError(error)
      },
    )
  }

  private fit(source: Size, density: number): Size | null {
    return (this.fitted = shownSize(this, source, density))
  }

  private show(picture: LoadedImage | null, density: number): void {
    const old = this.picture
    this.size = picture && { width: picture.width, height: picture.height }
    this.density = density
    this.picture = this._id ? picture : null
    if (this._id) this.write(this.ownerDocument._bridge)
    else picture?.release()
    old?.release()
  }
  private tell(): void {
    const text = (this.missing && this.getAttribute('alt')) || null
    if (!this._id || text === this.told) return
    this.told = text
    this.ownerDocument._bridge.batch.setFallbackText(this._id, text)
  }
  private write(bridge: Bridge): void {
    this.tell()
    bridge.batch.setNaturalSize(this._id, this.naturalWidth, this.naturalHeight)
    bridge.defer(this)
  }
  override _settle(bridge: Bridge): void {
    bridge.host?.setTexture(this._id, this.picture?.texture ?? null)
  }
  override _writeState(bridge: Bridge): void {
    this.ownerDocument._images.add(this)
    this.told = null
    this.tell()
    if (this.size) this.write(bridge)
    if (this.picture || this.busy) return
    if (this.size && !this.queued) this.load(this.choose(), true, true)
    else this.update()
  }
  override _released(): void {
    this.ownerDocument._images.delete(this)
    lazy.get(this.ownerDocument)?.unobserve(this)
    // Not at once: the page can put it into another place in the same turn.
    if (this.picture) void Promise.resolve().then(() => this.letGo())
  }
  private letGo(): void {
    if (this._id) return
    this.picture?.release()
    this.picture = null
  }
  override _cloneInto(clone: HTMLElement): void {
    ;(clone as HTMLImageElement).update()
  }

  /** @internal The lazy picture came close to the screen. */
  _near(): void {
    this.near = true
    this.update()
  }
  /** @internal The window has another size or density. */
  _environmentChanged(): void {
    const choice = this.choose()
    if (!choice || (!this.picture && !this.busy)) return
    if (absoluteUrl(choice.url) !== this.currentSrc) return this.load(choice)
    const { picture, fitted } = this
    if (!picture || !fitted) return
    const wanted = this.fit(picture, choice.density)
    if (wanted && wanted.width > fitted.width * 1.1) this.load(choice, true)
    else this.fitted = fitted
  }
}
reflect('string', [HTMLImageElement], 'srcset sizes alt loading decoding crossOrigin fetchPriority referrerPolicy')
Object.defineProperty(HTMLImageElement.prototype, '_hasState', { value: true })

function broken(): DOMException {
  return new DOMException('The picture cannot be loaded or decoded', 'EncodingError')
}
