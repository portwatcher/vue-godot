import type { TopLayerKind } from '@vue-godot/css'
import type { Event } from './events.js'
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

  constructor(
    readonly root: HTMLElement,
    readonly owner: Element,
    private readonly kind: TopLayerKind,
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

/** A modal sheet in the middle of the screen. A press beside it closes it. */
export function sheet(owner: HTMLElement, className: string, styles: Styles, content: HTMLElement[], closed: () => void): Overlay {
  const colors = palette(owner)
  const root = make(owner, 'dialog', className, {
    'box-sizing': 'border-box', margin: 'auto', padding: '8px 0', border: `1px solid ${colors.line}`, 'border-radius': '12px',
    'max-width': 'calc(100% - 48px)', 'max-height': '80%', 'overflow-y': 'auto', background: colors.back, color: colors.text, ...styles,
  }, content)
  root.setAttribute('open', '')
  const label = owner.getAttribute('aria-label')
  if (label) root.setAttribute('aria-label', label)
  const overlay = new Overlay(root, owner, 'modal', closed)
  root.addEventListener('click', (event: Event) => {
    if (event.target !== root) return
    // The backdrop has the sheet as its target.
    const { clientX: x, clientY: y } = event as Event & { clientX: number; clientY: number }
    const box = root.getBoundingClientRect()
    if (x < box.left || x > box.right || y < box.top || y > box.bottom) overlay.close()
  })
  return overlay
}
