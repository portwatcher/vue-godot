import { Control, type Node, SubViewport, TextureRect, Vector2i, Viewport } from 'godot'
import type { Document } from '../document.js'
import type { Event } from '../events.js'
import { IntersectionObserver, ResizeObserver } from '../observers.js'
import type { GodotViewElement } from '../view.js'

export interface SceneViewOptions {
  /** The page shows through where the scene draws nothing. Default true. */
  transparent?: boolean
  /** Physical pixels for each CSS pixel. The default is the density of the screen; less is faster. */
  pixelRatio?: number
  /** `_process` of the scene stops while nobody sees it. Default true. */
  pause?: boolean
}

/**
 * Shows a 3D scene in a `<godot-view>`: it renders in the size of the element, and only while the
 * element is on the screen and the app is in the foreground.
 */
export class SceneView {
  readonly viewport = new SubViewport()
  readonly control = new TextureRect()
  private element: GodotViewElement | null = null
  private page: Document | null = null
  private onScreen = false
  private readonly sizes = new ResizeObserver((entries) => {
    const { width, height } = entries[entries.length - 1].contentRect
    this.resize(width, height)
  })
  private readonly visible = new IntersectionObserver((entries) => {
    this.onScreen = entries[entries.length - 1].isIntersecting
    this.update()
  })
  private readonly update = (_event?: Event): void => {
    const page = this.element?.ownerDocument ?? null
    if (page !== this.page) {
      // Also when the element moved to another window.
      this.page?.removeEventListener('visibilitychange', this.update)
      page?.addEventListener('visibilitychange', this.update)
      this.page = page
    }
    const on = this.onScreen && page?.visibilityState === 'visible'
    this.viewport.render_target_update_mode = on ? SubViewport.UpdateMode.UPDATE_ALWAYS : SubViewport.UpdateMode.UPDATE_DISABLED
    if (this.options.pause !== false) this.viewport.process_mode = on ? 0 : 4 // PROCESS_MODE_INHERIT, PROCESS_MODE_DISABLED
  }

  constructor(
    scene: Node,
    private readonly options: SceneViewOptions = {},
  ) {
    const { viewport, control } = this
    viewport.transparent_bg = options.transparent !== false
    viewport.own_world_3d = true
    // Off in a `SubViewport`: without it an `AudioStreamPlayer3D` of the scene is silent.
    viewport.audio_listener_enable_3d = true
    viewport.render_target_update_mode = SubViewport.UpdateMode.UPDATE_DISABLED
    viewport.add_child(scene)
    control.add_child(viewport)
    control.texture = (viewport as Viewport).get_texture()
    control.expand_mode = TextureRect.ExpandMode.EXPAND_IGNORE_SIZE
    // Presses go to the element, as pointer events of the page.
    control.mouse_filter = Control.MouseFilter.MOUSE_FILTER_IGNORE
  }

  attach(element: GodotViewElement): void {
    this.release()
    this.element = element
    element.control = this.control
    this.sizes.observe(element)
    this.visible.observe(element)
    this.update()
  }
  private release(): void {
    const { element } = this
    if (!element) return
    this.sizes.disconnect()
    this.visible.disconnect()
    if (element.control === this.control) element.control = null
    this.element = null
    this.onScreen = false
    this.update()
  }
  /** Leaves the element and frees the scene. */
  dispose(): void {
    this.release()
    this.control.queue_free()
  }

  private resize(width: number, height: number): void {
    if (width < 1 || height < 1) return
    const ratio = this.options.pixelRatio ?? this.element?.ownerDocument._window.environment.pixelRatio ?? 1
    this.viewport.size = new Vector2i(Math.round(width * ratio), Math.round(height * ratio))
  }
}
