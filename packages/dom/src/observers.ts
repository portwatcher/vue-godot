import type { HostEvent } from '@vue-godot/css'
import type { Bridge } from './bridge.js'
import { DOMRect } from './rect.js'
import type { Element } from './tree.js'

export interface ResizeObserverEntry {
  target: Element
  contentRect: DOMRect
  borderBoxSize: { inlineSize: number; blockSize: number }[]
  contentBoxSize: { inlineSize: number; blockSize: number }[]
}

const observers = new Map<Element, Set<ResizeObserver>>()

/** The engine reports a size after layout and before paint. */
export class ResizeObserver {
  private readonly targets = new Set<Element>()
  constructor(private readonly callback: (entries: ResizeObserverEntry[], observer: ResizeObserver) => void) {}

  observe(target: Element): void {
    if (this.targets.has(target)) return
    this.targets.add(target)
    const set = observers.get(target) ?? new Set()
    observers.set(target, set.add(this))
    const bridge = target.ownerDocument._bridge
    bridge.onResize ??= deliver
    listen(bridge, target, true)
  }
  unobserve(target: Element): void {
    if (!this.targets.delete(target)) return
    const set = observers.get(target)
    set?.delete(this)
    if (set?.size) return
    observers.delete(target)
    listen(target.ownerDocument._bridge, target, false)
  }
  disconnect(): void {
    for (const target of [...this.targets]) this.unobserve(target)
  }
  /** @internal */
  _notify(entry: ResizeObserverEntry): void {
    this.callback([entry], this)
  }
}

function listen(bridge: Bridge, target: Element, on: boolean): void {
  if (!target._id || !bridge.host) return
  // The element can still be in the batch.
  bridge.read()?.flush()
  bridge.host.listen(target._id, 'resize', on)
}

function deliver(event: Extract<HostEvent, { type: 'resize' }>, target: Element): void {
  const { contentBox, borderBox } = event
  const entry: ResizeObserverEntry = {
    target,
    contentRect: new DOMRect(contentBox.x, contentBox.y, contentBox.width, contentBox.height),
    borderBoxSize: [{ inlineSize: borderBox[0], blockSize: borderBox[1] }],
    contentBoxSize: [{ inlineSize: contentBox.width, blockSize: contentBox.height }],
  }
  for (const observer of [...(observers.get(target) ?? [])]) observer._notify(entry)
}
