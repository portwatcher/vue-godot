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

/** The observers with a target in the document of the bridge. */
const watching = new Map<Bridge, Set<IntersectionObserver>>()
const scheduled = new Set<Bridge>()

/** Looks again in the next frame. Nothing runs while the page neither changes nor scrolls. */
export function checkIntersections(bridge: Bridge): void {
  if (!watching.has(bridge) || scheduled.has(bridge)) return
  scheduled.add(bridge)
  nextFrame(() => {
    scheduled.delete(bridge)
    const observers = [...(watching.get(bridge) ?? [])]
    if (!observers.length) return
    const found = bridge.host ? observers.map((observer) => observer._measure(bridge)) : []
    // What the callbacks write counts as a new change, and so does the next host.
    bridge.onWrite = () => checkIntersections(bridge)
    if (!bridge.host) return
    observers.forEach((observer, index) => observer._deliver(found[index]))
  })
}

function watch(bridge: Bridge, observer: IntersectionObserver): void {
  const set = watching.get(bridge) ?? new Set()
  watching.set(bridge, set.add(observer))
  bridge.want('scroll')
  bridge.onWrite ??= () => checkIntersections(bridge)
  checkIntersections(bridge)
}
function unwatch(bridge: Bridge, observer: IntersectionObserver): void {
  const set = watching.get(bridge)
  set?.delete(observer)
  if (set?.size) return
  watching.delete(bridge)
  bridge.onWrite = null
}
/** Nodes went from one document to another. Their observers go with them. */
export function moveIntersections(from: Bridge, to: Bridge): void {
  for (const observer of [...(watching.get(from) ?? [])]) {
    if (!observer._hasTarget(from)) unwatch(from, observer)
    if (observer._hasTarget(to)) watch(to, observer)
  }
}

/** Compares with the root only. A scroll container between target and root does not clip. */
export class IntersectionObserver {
  readonly root: Element | null
  readonly rootMargin: string
  readonly thresholds: number[]
  private readonly margins: Margin[]
  private readonly targets = new Map<Element, number>()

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
    this.targets.set(target, -1)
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
  /** @internal The targets in the document of the bridge whose state is another one than last time. */
  _measure(bridge: Bridge): IntersectionObserverEntry[] {
    const out: IntersectionObserverEntry[] = []
    let rootBounds: DOMRect | null = null
    for (const [target, before] of this.targets) {
      if (target.ownerDocument._bridge !== bridge) continue
      rootBounds ??= this.bounds(target)
      const box = (target._id ? bridge.read()?.getRect(target._id) : null) ?? null
      const boundingClientRect = box ? new DOMRect(box.x, box.y, box.width, box.height) : new DOMRect()
      const [x, y] = [Math.max(boundingClientRect.left, rootBounds.left), Math.max(boundingClientRect.top, rootBounds.top)]
      const width = Math.min(boundingClientRect.right, rootBounds.right) - x
      const height = Math.min(boundingClientRect.bottom, rootBounds.bottom) - y
      const isIntersecting = box !== null && width >= 0 && height >= 0
      const area = boundingClientRect.width * boundingClientRect.height
      const intersectionRatio = !isIntersecting ? 0 : area > 0 ? (width * height) / area : 1
      const level = isIntersecting ? 1 + this.thresholds.filter((entry) => intersectionRatio >= entry).length : 0
      if (level === before) continue
      this.targets.set(target, level)
      out.push({
        target, boundingClientRect, rootBounds, intersectionRatio, isIntersecting, time: Date.now(),
        intersectionRect: isIntersecting ? new DOMRect(x, y, width, height) : new DOMRect(),
      })
    }
    return out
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
