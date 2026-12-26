import type { TopLayerKind } from '@vue-godot/css'
import type { Event } from './events.js'
import type { DOMRect } from './rect.js'
import type { Element, HTMLElement } from './tree.js'

/**
 * A small tree of the DOM itself in the top layer, such as the list of a `<select>`.
 *
 * It is no part of the document: selectors do not find it, its events end at its
 * root, and for the page the focus stays on `owner`. Styles of the page do match,
 * so an app can restyle it by its class.
 */
export class Overlay {
  private shown = false
  /** Runs when the engine has the boxes of the tree, before a frame shows them. */
  onShow: (() => void) | null = null

  constructor(
    readonly root: HTMLElement,
    readonly owner: Element,
    /** `manual`: a text that takes no press. */
    readonly kind: TopLayerKind,
    private readonly closed: () => void = () => {},
  ) {
    root._dismiss = () => this.close()
  }

  show(): boolean {
    const bridge = this.owner.ownerDocument._bridge
    const { host } = bridge
    const page = this.owner.ownerDocument.documentElement
    if (!host || !page._id || this.shown) return false
    this.shown = true
    bridge.settle()
    this.root._materialize(bridge, page._id, 0)
    bridge.overlays.add(this)
    if (this.kind !== 'manual') bridge.layers.push(this.root)
    host.flush()
    host.showTopLayer(this.root._id, this.kind)
    this.onShow?.()
    return true
  }
  close(): void {
    if (!this.shown) return
    this.shown = false
    const bridge = this.owner.ownerDocument._bridge
    bridge.leaveTopLayer(this.root)
    if (this.root._id) {
      // First, so that the engine gives the focus back.
      bridge.read()?.hideTopLayer(this.root._id)
      bridge.destroy(this.root)
    }
    bridge.overlays.delete(this)
    this.closed()
  }
}

type Styles = Record<string, string>
/** Creates an element of an overlay. Styles are inline, because the CSS of the app is compiled without this package. */
export function make(near: Element, tag: string, className: string, styles: Styles, content: string | HTMLElement[] = ''): HTMLElement {
  const element = near.ownerDocument.createElement(tag)
  if (className) element.setAttribute('class', className)
  element.setAttribute('style', Object.entries(styles).map(([name, value]) => `${name}:${value}`).join(';'))
  if (typeof content === 'string') element.textContent = content
  else element.append(...content)
  return element
}

export function palette(near: Element): { back: string; text: string; line: string; chosen: string } {
  return near.ownerDocument._window.environment.dark
    ? { back: '#202124', text: '#e8eaed', line: '#5f6368', chosen: '#3c4043' }
    : { back: '#ffffff', text: '#1f1f1f', line: '#c4c7c5', chosen: '#e8eaed' }
}

/** With a mouse, a list opens beside its control as in a desktop browser. On a touch screen it is a sheet. */
export function opensBeside(owner: Element): boolean {
  return owner.ownerDocument._window.environment.hover
}

/** Not when the button goes down: the page would get the release without the press. */
function closeBeside(overlay: Overlay, box: HTMLElement, ...types: string[]): void {
  const { root } = overlay
  const listener = (event: Event): void => {
    // What is outside a modal entry has the entry as its target.
    if (event.target !== root && event.target !== box) return
    const { clientX: x, clientY: y } = event as Event & { clientX: number; clientY: number }
    const { left, right, top, bottom } = box.getBoundingClientRect()
    if (x < left || x > right || y < top || y > bottom) overlay.close()
  }
  for (const type of types) root.addEventListener(type, listener)
}

function name(root: HTMLElement, owner: HTMLElement): void {
  const label = owner.getAttribute('aria-label')
  if (label) root.setAttribute('aria-label', label)
}

type Edges = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>
/** Space to the edge of the window. */
const EDGE = 8
/** A box that has less space covers its control. */
const LEAST = 120

/** Below the anchor, or above it when there is more space. */
export function place(root: HTMLElement, anchor: Edges, gap: number): void {
  const { width, height, safeArea } = root.ownerDocument._window.environment
  const [first, last] = [EDGE + safeArea[0], height - EDGE - safeArea[2]]
  const [above, below] = [anchor.top - gap - first, last - anchor.bottom - gap]
  const box = root.getBoundingClientRect()
  const up = box.height > below && above > below
  const tall = Math.min(box.height, Math.max(LEAST, up ? above : below))
  const top = up ? anchor.top - gap - tall : anchor.bottom + gap
  root.style.setProperty('left', `${Math.max(EDGE, Math.min(anchor.left, width - EDGE - box.width))}px`)
  root.style.setProperty('top', `${Math.max(first, Math.min(top, last - tall))}px`)
  if (tall < box.height) root.style.setProperty('max-height', `${tall}px`)
}

/** A box beside `anchor`, or beside its owner and where that scrolls to. A press outside only closes it. Without `focus` the owner keeps the focus, also for the engine. */
export function popup(owner: HTMLElement, className: string, styles: Styles, content: HTMLElement[], anchor: Edges | null, gap: number, closed: () => void, focus = true): Overlay {
  const colors = palette(owner)
  // Not a `<dialog>`: its backdrop is dark.
  const box = make(owner, 'div', className, {
    // The engine paints a fixed box inside another entry of the top layer below that entry.
    position: focus ? 'fixed' : 'absolute', inset: 'auto', left: '0', top: '0', margin: '0', 'box-sizing': 'border-box', padding: '4px', border: '1px solid rgba(128, 128, 128, 0.4)',
    'border-radius': '8px', 'box-shadow': '0 4px 16px rgba(0, 0, 0, 0.2)', 'max-width': `calc(100% - ${2 * EDGE}px)`, 'max-height': `calc(100% - ${2 * EDGE}px)`,
    'overflow-y': 'auto', background: colors.back, color: colors.text, ...styles,
  }, content)
  name(box, owner)
  // Only a modal entry takes the focus and every press. Otherwise a clear layer below the box takes the presses.
  const root = focus ? box : make(owner, 'div', '', { position: 'fixed', inset: '0', width: '100%', height: '100%', margin: '0', padding: '0', border: '0', background: 'transparent' }, [box])
  const view = owner.ownerDocument.defaultView
  const close = (): void => overlay.close()
  const put = (): void => place(box, anchor ?? owner.getBoundingClientRect(), gap)
  const overlay: Overlay = new Overlay(root, owner, focus ? 'modal' : 'auto', () => {
    view.removeEventListener('resize', close)
    view.removeEventListener('scroll', put, true)
    closed()
  })
  overlay.onShow = () => {
    view.addEventListener('resize', close)
    if (!anchor) view.addEventListener('scroll', put, true)
    put()
  }
  // The other button of the mouse too.
  closeBeside(overlay, box, 'click', 'contextmenu')
  return overlay
}

/** A modal sheet in the middle of the screen. A press beside it closes it. */
export function sheet(owner: HTMLElement, className: string, styles: Styles, content: HTMLElement[], closed: () => void): Overlay {
  const colors = palette(owner)
  const root = make(owner, 'dialog', className, {
    'box-sizing': 'border-box', margin: 'auto', padding: '8px 0', border: `1px solid ${colors.line}`, 'border-radius': '12px',
    'max-width': 'calc(100% - 48px)', 'max-height': '80%', 'overflow-y': 'auto', background: colors.back, color: colors.text, ...styles,
  }, content)
  root.setAttribute('open', '')
  name(root, owner)
  const overlay = new Overlay(root, owner, 'modal', closed)
  closeBeside(overlay, root, 'click')
  return overlay
}
