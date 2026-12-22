import type { Bridge } from './bridge.js'
import { HTMLElement } from './tree.js'

/**
 * `<godot-view>`: shows a Godot `Control` in its content box, for example a 3D scene.
 *
 * The element does not own the control: whoever made it frees it. It is an ordinary box for
 * CSS, and pointer events arrive at the element when the control ignores the mouse.
 */
export class GodotViewElement extends HTMLElement {
  private shown: object | null = null

  get control(): object | null {
    return this.shown
  }
  set control(control: object | null) {
    if (control === this.shown) return
    this.shown = control ?? null
    if (this._id) this.ownerDocument._bridge.defer(this)
  }
  override _writeState(bridge: Bridge): void {
    if (this.shown) bridge.defer(this)
  }
  override _settle(bridge: Bridge): void {
    bridge.host?.setControl(this._id, this.shown)
  }
}
Object.defineProperty(GodotViewElement.prototype, '_hasState', { value: true })
