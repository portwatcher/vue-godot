import type { PointerHostEvent } from '@vue-godot/css'
import { delay } from './env.js'
import { make, Overlay, palette, place } from './overlay.js'
import type { Element } from './tree.js'

/** The mouse has to rest this long, and the box stays this long at most. The values of Chromium. */
const REST_MS = 500
const STAY_MS = 10_000
/** Height of a mouse cursor. */
const CURSOR = 20
const OWN = ['pointermove', 'wheel'] as const

/** Shows the `title` of the element below a mouse that rests. Class for the app: `vg-tooltip`. */
export class Tooltip {
  /** The nearest element with a `title`, below the mouse. */
  private owner: Element | null = null
  private at = { x: 0, y: 0 }
  private moved = 0
  private cancel: (() => void) | null = null
  private box: Overlay | null = null
  /** The text at the last press or key: it does not come back before the mouse is over another one. */
  private told: string | null = null

  /** `over` is the element below the mouse. */
  follow(over: Element | null, event?: PointerHostEvent): void {
    if (event) this.at = { x: event.x, y: event.y }
    const next = over?.ownerDocument._window.environment.hover ? over.closest('[title]') : null
    if (next !== this.owner) {
      this.hide()
      this.listen(false)
      this.owner = next
      this.told = null
      this.listen(true)
    }
    this.wait()
  }
  /** The mouse moves on the same element. */
  move(event: PointerHostEvent): void {
    if (this.owner) this.follow(this.owner, event)
  }
  /** After a press, a key or the wheel. */
  leave(): void {
    if (!this.owner) return
    this.told = this.owner.getAttribute('title')
    this.hide()
  }

  /** Only an element with a `title` asks for each move of the mouse. */
  private listen(on: boolean): void {
    const { owner } = this
    if (owner?._id) for (const type of OWN) owner.ownerDocument._bridge.host?.listen(owner._id, type, on)
  }
  private wait(): void {
    this.moved = Date.now()
    if (!this.owner || this.box || this.cancel) return
    const look = (): void => {
      const rest = this.moved + REST_MS - Date.now()
      this.cancel = null
      if (rest > 0) this.cancel = delay(look, rest)
      else this.show()
    }
    this.cancel = delay(look, REST_MS)
  }
  private show(): void {
    const { owner, at } = this
    const text = owner?.getAttribute('title')
    if (!owner?._id || !text || text === this.told) return
    const colors = palette(owner)
    const root = make(owner, 'div', 'vg-tooltip', {
      position: 'fixed', inset: 'auto', left: '0', top: '0', margin: '0', 'box-sizing': 'border-box', 'max-width': 'min(400px, calc(100% - 16px))', padding: '3px 8px',
      border: `1px solid ${colors.line}`, 'border-radius': '4px', background: colors.back, color: colors.text, 'font-size': '12px', 'line-height': '18px',
      'white-space': 'pre-wrap', 'overflow-wrap': 'anywhere', 'pointer-events': 'none',
    }, text)
    root.setAttribute('role', 'tooltip')
    const box = new Overlay(root, owner, 'manual')
    box.onShow = () => place(root, { left: at.x, right: at.x, top: at.y, bottom: at.y + CURSOR }, 2)
    if (!box.show()) return
    this.box = box
    this.cancel = delay(() => this.leave(), STAY_MS)
  }
  private hide(): void {
    this.cancel?.()
    this.cancel = null
    this.box?.close()
    this.box = null
  }
}
