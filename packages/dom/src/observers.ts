import type { ElementHost, IntersectionHostEvent, ResizeHostEvent, RootMargin } from '@vue-godot/css'
import { nextFrame, reportError } from './env.js'
import { DOMRect } from './rect.js'
import type { Element } from './tree.js'

export interface ResizeObserverEntry {
  target: Element
  contentRect: DOMRect
  borderBoxSize: { inlineSize: number; blockSize: number }[]
  contentBoxSize: { inlineSize: number; blockSize: number }[]
}

const observers = new WeakMap<Element, Set<ResizeObserver>>()

/** The engine reports a size after layout and before paint. */
export class ResizeObserver {
  /** With the last size that the callback got. */
  private readonly targets = new Map<Element, string>()
  constructor(private readonly callback: (entries: ResizeObserverEntry[], observer: ResizeObserver) => void) {}

  observe(target: Element): void {
    if (this.targets.has(target)) return
    this.targets.set(target, '')
    const set = observers.get(target) ?? new Set()
    observers.set(target, set.add(this))
    note(target)
  }
  unobserve(target: Element): void {
    if (!this.targets.delete(target)) return
    const set = observers.get(target)
    set?.delete(this)
    if (set?.size) return
    observers.delete(target)
    target._observed = keys.has(target)
    if (target._id) target.ownerDocument._bridge.read()?.listen(target._id, 'resize', false)
  }
  disconnect(): void {
    for (const target of [...this.targets.keys()]) this.unobserve(target)
  }
  /** @internal */
  _notify(entry: ResizeObserverEntry): void {
    // The engine sends the size again when a second observer starts, or when only the border changed.
    const { width, height } = entry.contentRect
    const size = `${width} ${height}`
    if (this.targets.get(entry.target) === size) return
    this.targets.set(entry.target, size)
    this.callback([entry], this)
  }
}

/** The engine of any document found a new size. */
export function deliverSize(event: ResizeHostEvent, target: Element): void {
  const { contentBox, borderBox } = event
  const entry: ResizeObserverEntry = {
    target,
    contentRect: new DOMRect(contentBox.x, contentBox.y, contentBox.width, contentBox.height),
    borderBoxSize: [{ inlineSize: borderBox[0], blockSize: borderBox[1] }],
    contentBoxSize: [{ inlineSize: contentBox.width, blockSize: contentBox.height }],
  }
  for (const observer of [...(observers.get(target) ?? [])]) observer._notify(entry)
}

// -------------------------------------------------------- intersection

export interface IntersectionObserverEntry {
  target: Element
  boundingClientRect: DOMRect
  intersectionRect: DOMRect
  rootBounds: DOMRect
  intersectionRatio: number
  isIntersecting: boolean
  time: number
}
export interface IntersectionObserverInit {
  root?: Element | { nodeType: number } | null
  rootMargin?: string
  threshold?: number | number[]
}
function parseMargins(text: string): RootMargin[] {
  const list = text.trim().split(/\s+/).map((part) => {
    const match = /^(-?[\d.]+)(px|%)$/.exec(part) ?? (part === '0' ? ['', '0', 'px'] : null)
    if (!match) throw new SyntaxError('`rootMargin` needs lengths in pixels or percent')
    return { value: Number(match[1]), percent: match[2] === '%' }
  })
  const [top, right = top, bottom = top, left = right] = list
  return [top, right, bottom, left]
}

/** One target of one observer. The engine compares the boxes, and tells only what changed. */
interface Sight {
  readonly observer: IntersectionObserver
  readonly target: Element
  /** What the engine told last, or -1. */
  level: number
}

const sights = new Map<number, Sight>()
/** The keys of `sights` in which an element is the target or the root. */
const keys = new WeakMap<Element, Set<number>>()
let lastKey = 0

function link(element: Element, key: number): void {
  const set = keys.get(element) ?? new Set()
  keys.set(element, set.add(key))
  note(element)
}
function unlink(element: Element, key: number): void {
  const set = keys.get(element)
  set?.delete(key)
  if (set?.size) return
  keys.delete(element)
  element._observed = observers.has(element)
}

/** The engine has to know of it: now, or when it gets the element. */
function note(element: Element): void {
  element._observed = true
  if (element._id) element.ownerDocument._bridge.watch(element)
}

/** The engine has the element, for the first time or again. */
export function startObservers(element: Element, host: ElementHost): void {
  if (observers.has(element)) host.listen(element._id, 'resize', true)
  for (const key of keys.get(element) ?? []) {
    const { observer, target, level } = sights.get(key)!
    const { root } = observer
    if (!isPlaced(observer, target)) continue
    target.ownerDocument._bridge.want('intersection')
    host.batch.watch(key, target._id, root?._id ?? 0, level, observer._margins, observer.thresholds)
  }
}

/** Whether the engine can compare them. */
function isPlaced({ root }: IntersectionObserver, target: Element): boolean {
  return target._id !== 0 && (!root || (root._id !== 0 && root.ownerDocument === target.ownerDocument))
}

/** The engine of a document found targets that came into view or left it. */
export function deliverSights({ found }: IntersectionHostEvent, { ownerDocument: document }: Element): void {
  const lists = new Map<IntersectionObserver, IntersectionObserverEntry[]>()
  const time = Date.now()
  for (const [key, level, intersectionRatio, x, y, width, height, rootX, rootY, rootWidth, rootHeight] of found) {
    const sight = sights.get(key)
    if (!sight) continue
    const { observer, target } = sight
    // It is in another document by now, which tells of it.
    if (target.ownerDocument !== document && isPlaced(observer, target)) continue
    sight.level = level
    const isIntersecting = level > 0
    const [left, top] = [Math.max(x, rootX), Math.max(y, rootY)]
    const list = lists.get(observer) ?? []
    lists.set(observer, list)
    list.push({
      target, intersectionRatio, isIntersecting, time,
      boundingClientRect: new DOMRect(x, y, width, height),
      rootBounds: new DOMRect(rootX, rootY, rootWidth, rootHeight),
      intersectionRect: isIntersecting
        ? new DOMRect(left, top, Math.min(x + width, rootX + rootWidth) - left, Math.min(y + height, rootY + rootHeight) - top)
        : new DOMRect(),
    })
  }
  for (const [observer, entries] of lists) observer._deliver(entries)
}

/** Compares with the root only. A scroll container between target and root does not clip. */
export class IntersectionObserver {
  readonly root: Element | null
  readonly rootMargin: string
  readonly thresholds: number[]
  /** @internal */
  readonly _margins: readonly RootMargin[]
  private readonly targets = new Map<Element, number>()

  constructor(
    private readonly callback: (entries: IntersectionObserverEntry[], observer: IntersectionObserver) => void,
    { root, rootMargin = '0px', threshold = 0 }: IntersectionObserverInit = {},
  ) {
    // A document as the root is the viewport.
    this.root = root && 'getBoundingClientRect' in root ? root : null
    this.rootMargin = rootMargin
    this._margins = parseMargins(rootMargin)
    this.thresholds = [threshold].flat().sort((a, b) => a - b)
  }
  observe(target: Element): void {
    if (this.targets.has(target)) return
    const key = ++lastKey
    const sight: Sight = { observer: this, target, level: -1 }
    this.targets.set(target, key)
    sights.set(key, sight)
    link(target, key)
    if (this.root) link(this.root, key)
    if (isPlaced(this, target)) return
    // As in browsers, the first call comes in any case.
    nextFrame(() => {
      if (sight.level >= 0 || !sights.has(key) || isPlaced(this, target)) return
      deliverSights({ type: 'intersection', target: 0, found: [[key, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]] }, target)
    })
  }
  unobserve(target: Element): void {
    const key = this.targets.get(target)
    if (key === undefined) return
    this.targets.delete(target)
    sights.delete(key)
    unlink(target, key)
    if (this.root) unlink(this.root, key)
    target.ownerDocument._bridge.host?.batch.unwatch(key)
  }
  disconnect(): void {
    for (const target of [...this.targets.keys()]) this.unobserve(target)
  }
  takeRecords(): IntersectionObserverEntry[] {
    return []
  }
  /** @internal */
  _deliver(entries: IntersectionObserverEntry[]): void {
    // The callback of another observer can have taken some away.
    const wanted = entries.filter(({ target }) => this.targets.has(target))
    if (!wanted.length) return
    try {
      this.callback(wanted, this)
    } catch (error) {
      reportError(error)
    }
  }
}
