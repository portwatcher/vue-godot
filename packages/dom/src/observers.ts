import type { HostEvent } from '@vue-godot/css'
import type { Bridge } from './bridge.js'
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
    target._observed = true
    if (target._id) target.ownerDocument._bridge.watchSize(target)
  }
  unobserve(target: Element): void {
    if (!this.targets.delete(target)) return
    const set = observers.get(target)
    set?.delete(this)
    if (set?.size) return
    observers.delete(target)
    target._observed = false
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
export function deliverSize(event: Extract<HostEvent, { type: 'resize' }>, target: Element): void {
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
interface Margin {
  value: number
  percent: boolean
}

function parseMargins(text: string): Margin[] {
  const list = text.trim().split(/\s+/).map((part) => {
    const match = /^(-?[\d.]+)(px|%)$/.exec(part) ?? (part === '0' ? ['', '0', 'px'] : null)
    if (!match) throw new SyntaxError('`rootMargin` needs lengths in pixels or percent')
    return { value: Number(match[1]), percent: match[2] === '%' }
  })
  const [top, right = top, bottom = top, left = right] = list
  return [top, right, bottom, left]
}

/** One observer in one document, each with its own scrolls. */
interface Reach {
  /** How far the content went. */
  way: number
  /** The smallest `due` of a target. */
  due: number
}

/** The observers with a target in the document of the bridge. */
const watching = new Map<Bridge, Map<IntersectionObserver, Reach>>()
const scheduled = new Set<Bridge>()

/**
 * Looks again in the next frame. Nothing runs while the page neither changes nor scrolls. A scroll gives the longest way
 * that anything went, so only the targets that can have reached the root or left it are measured.
 */
export function checkIntersections(bridge: Bridge, distance = Infinity): void {
  const reaches = watching.get(bridge)?.values()
  if (!reaches) return
  for (const reach of reaches) reach.way += distance
  if (scheduled.has(bridge)) return
  scheduled.add(bridge)
  nextFrame(() => {
    scheduled.delete(bridge)
    const observers = [...(watching.get(bridge) ?? [])]
    if (!observers.length) return
    const found = bridge.host ? measure(bridge, observers) : []
    // What the callbacks write counts as a new change, and so does the next host.
    bridge.onWrite = () => checkIntersections(bridge)
    if (!bridge.host) return
    observers.forEach(([observer], index) => observer._deliver(found[index]))
  })
}

/** What changed for each observer. One read of the engine gets the boxes for all of them: an app has one observer per picture. */
function measure(bridge: Bridge, observers: [IntersectionObserver, Reach][]): IntersectionObserverEntry[][] {
  const near = observers.map(([observer, reach]) => observer._near(bridge, reach))
  const ids: number[] = []
  for (const targets of near) for (const [target] of targets) ids.push(target._id)
  const rects = ids.length ? bridge.read()?.getRects(ids) : undefined
  const roots = new Map<string, DOMRect>()
  let at = 0
  return observers.map(([observer, reach], index) => {
    const found = observer._compare(bridge, reach, near[index], rects, at, roots)
    at += near[index].length * 4
    return found
  })
}

function watch(bridge: Bridge, observer: IntersectionObserver): void {
  const observers = watching.get(bridge) ?? new Map<IntersectionObserver, Reach>()
  watching.set(bridge, observers)
  if (!observers.has(observer)) observers.set(observer, { way: 0, due: 0 })
  bridge.want('scroll')
  bridge.onWrite ??= () => checkIntersections(bridge)
  // Measures all targets there, so `due` can come from another document.
  checkIntersections(bridge)
}
function unwatch(bridge: Bridge, observer: IntersectionObserver): void {
  const observers = watching.get(bridge)
  observers?.delete(observer)
  if (observers?.size) return
  watching.delete(bridge)
  bridge.onWrite = null
}
/** Nodes went from one document to another. Their observers go with them. */
export function moveIntersections(from: Bridge, to: Bridge): void {
  for (const observer of [...(watching.get(from)?.keys() ?? [])]) {
    if (!observer._hasTarget(from)) unwatch(from, observer)
    if (observer._hasTarget(to)) watch(to, observer)
  }
}

interface Watched {
  /** 0 outside of the root, else 1 more than the thresholds that are reached. */
  level: number
  /** Until the content went this far, the level stays the same. */
  due: number
}

/** Compares with the root only. A scroll container between target and root does not clip. */
export class IntersectionObserver {
  readonly root: Element | null
  readonly rootMargin: string
  readonly thresholds: number[]
  private readonly margins: Margin[]
  private readonly targets = new Map<Element, Watched>()

  constructor(
    private readonly callback: (entries: IntersectionObserverEntry[], observer: IntersectionObserver) => void,
    { root, rootMargin = '0px', threshold = 0 }: IntersectionObserverInit = {},
  ) {
    // A document as the root is the viewport.
    this.root = root && 'getBoundingClientRect' in root ? root : null
    this.rootMargin = rootMargin
    this.margins = parseMargins(rootMargin)
    this.thresholds = [threshold].flat().sort((a, b) => a - b)
  }
  observe(target: Element): void {
    if (this.targets.has(target)) return
    this.targets.set(target, { level: -1, due: 0 })
    watch(target.ownerDocument._bridge, this)
  }
  unobserve(target: Element): void {
    if (!this.targets.delete(target)) return
    const bridge = target.ownerDocument._bridge
    if (!this._hasTarget(bridge)) unwatch(bridge, this)
  }
  disconnect(): void {
    for (const target of [...this.targets.keys()]) this.unobserve(target)
  }
  takeRecords(): IntersectionObserverEntry[] {
    return []
  }

  private bounds(target: Element): DOMRect {
    const { environment } = target.ownerDocument._window
    const box = this.root ? this.root.getBoundingClientRect() : new DOMRect(0, 0, environment.width, environment.height)
    const [top, right, bottom, left] = this.margins.map(({ value, percent }, side) => (percent ? (value / 100) * (side % 2 ? box.width : box.height) : value))
    return new DOMRect(box.x - left, box.y - top, box.width + left + right, box.height + top + bottom)
  }
  /** @internal In the document of the bridge. */
  _hasTarget(bridge: Bridge): boolean {
    for (const target of this.targets.keys()) if (target.ownerDocument._bridge === bridge) return true
    return false
  }
  /** @internal The targets in the document of the bridge that can have another state than last time. */
  _near(bridge: Bridge, reach: Reach): [Element, Watched][] {
    const near: [Element, Watched][] = []
    if (reach.way < reach.due) return near
    for (const pair of this.targets) if (pair[1].due <= reach.way && pair[0].ownerDocument._bridge === bridge) near.push(pair)
    return near
  }
  /** @internal The entries of the targets with another state than last time. Their boxes start at `at` in `rects`. */
  _compare(
    bridge: Bridge, reach: Reach, near: [Element, Watched][], rects: Float32Array | undefined, at: number, roots: Map<string, DOMRect>,
  ): IntersectionObserverEntry[] {
    const out: IntersectionObserverEntry[] = []
    if (reach.way < reach.due) return out
    const way = reach.way === Infinity ? 0 : reach.way
    reach.way = way
    if (near.length) {
      const key = `${this.root?._id ?? 0} ${this.rootMargin}`
      const bounds = roots.get(key) ?? this.bounds(near[0][0])
      roots.set(key, bounds)
      for (const [target, watched] of near) {
        const before = watched.level
        const box = rects ? new DOMRect(rects[at], rects[at + 1], rects[at + 2], rects[at + 3]) : new DOMRect(-1, -1, -1, -1)
        const entry = this.compare(target, watched, box, bounds, way)
        if (watched.level !== before) out.push(entry())
        at += 4
      }
    }
    reach.due = Infinity
    for (const [target, { due }] of this.targets) if (due < reach.due && target.ownerDocument._bridge === bridge) reach.due = due
    return out
  }
  /** Sets the level and how far the content may go before the next look. The entry costs more, and few need one. */
  private compare(target: Element, watched: Watched, box: DOMRect, rootBounds: DOMRect, way: number): () => IntersectionObserverEntry {
    const { x: left, y: top, width: boxWidth, height: boxHeight } = box
    const exists = boxWidth >= 0
    const rootRight = rootBounds.x + rootBounds.width
    const rootBottom = rootBounds.y + rootBounds.height
    const x = Math.max(left, rootBounds.x)
    const y = Math.max(top, rootBounds.y)
    const width = Math.min(left + boxWidth, rootRight) - x
    const height = Math.min(top + boxHeight, rootBottom) - y
    const isIntersecting = exists && width >= 0 && height >= 0
    const area = boxWidth * boxHeight
    const intersectionRatio = !isIntersecting ? 0 : area > 0 ? (width * height) / area : 1
    let level = 0
    let plain = true
    for (const entry of this.thresholds) {
      if (isIntersecting && intersectionRatio >= entry) level++
      if (entry !== 0) plain = false
    }
    watched.level = isIntersecting ? 1 + level : 0
    let free = 0
    // A scroll cannot give a box to an element that has none.
    if (!exists) free = Infinity
    // Both gaps have to close.
    else if (!isIntersecting) free = Math.max(0, -width) + Math.max(0, -height)
    // Without other thresholds, nothing changes until it is out on one side.
    else if (plain) free = Math.min(left + boxWidth - rootBounds.x, rootRight - left, top + boxHeight - rootBounds.y, rootBottom - top)
    // A pixel for the rounding of the numbers.
    watched.due = way + Math.max(0, free - 1)
    return () => ({
      target, rootBounds, intersectionRatio, isIntersecting, time: Date.now(),
      boundingClientRect: exists ? box : new DOMRect(),
      intersectionRect: isIntersecting ? new DOMRect(x, y, width, height) : new DOMRect(),
    })
  }
  /** @internal */
  _deliver(entries: IntersectionObserverEntry[]): void {
    const wanted = entries.filter(({ target }) => this.targets.has(target))
    if (!wanted.length) return
    try {
      this.callback(wanted, this)
    } catch (error) {
      reportError(error)
    }
  }
}
