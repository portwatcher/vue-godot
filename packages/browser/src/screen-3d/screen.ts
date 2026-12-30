import { connectSignal } from '@vue-godot/device/native'
import {
  MeshInstance3D,
  Node,
  QuadMesh,
  SubViewport,
  Vector2,
  Vector2i,
  Vector3,
  VisibleOnScreenNotifier3D,
  type CollisionObject3D,
  type InputEvent,
  type Material,
  type Mesh,
  type ViewportTexture,
} from 'godot'
import { FlatSurface, MeshSurface, toTriple, type LocalRay, type ScreenSurface, type SurfaceHit } from './geometry.js'
import { ScreenInput } from './input.js'
import { ScreenFocus, type ScreenContent, type ScreenKeyboard } from './keyboard.js'
import { createScreenMaterial } from './material.js'
import { createScriptNode, PAINTER_SCRIPT } from './scripts.js'

/** What `configure()` can change later. */
export interface Screen3DSettings {
  /** The size of the content in CSS pixels. Default `[1280, 720]`. */
  resolution?: readonly [width: number, height: number]
  /** The width of the flat screen in meters. The height follows from `resolution`. Default 1.6. */
  width?: number
  /** Pixels of the picture for one CSS pixel. Default 1. */
  pixelRatio?: number
  /** Your own mesh. Its UV says where the picture is, from (0, 0) at the top left to (1, 1). */
  mesh?: Mesh | null
  /** Shows what is behind the empty places of the content. A press there is not for the screen. */
  transparent?: boolean
  /** Lights and shadows of the room change the picture. Without it the colors are the same as in a window. */
  lit?: boolean
  /** Shows the picture, mirrored, from behind too. */
  doubleSided?: boolean
  /** `auto` draws after a change, `always` in each frame. Nothing is drawn while no camera sees the screen. */
  update?: 'auto' | 'always'
  /** When the keys are for the screen. Default `text`. */
  keyboard?: ScreenKeyboard
  /** `false`: the pointer goes through the screen. */
  interactive?: boolean
  /** The physics layers of the bodies that keep a pointer away from the screen. 0 for none. Default all. */
  occlusionMask?: number
  /** Bodies this close in front of the screen do not count, in meters: the collision shape of a television. Default 0.05. */
  occlusionMargin?: number
  /** Bodies that never count. The ones above and below the screen in the tree do not either. */
  occlusionIgnore?: readonly CollisionObject3D[]
  /** How far away a pointer can use the screen, in meters. */
  maxDistance?: number
}

export interface Screen3DOptions extends Screen3DSettings {
  /** A mesh of a model that is there already. The screen replaces the material of one surface until `dispose()`. */
  target?: MeshInstance3D
  /** The surface of `mesh` or `target` with the picture. Default 0. */
  surface?: number
  /** A viewport of your own for the content. `dispose()` does not free it. */
  viewport?: SubViewport
  /** For content that paints itself. `PageScreen3D` of `@vue-godot/dom` sets it. */
  content?: ScreenContent
  /** The keys are for the screen now, or for the game again. */
  onKeyboard?: (active: boolean) => void
  onPointerEnter?: () => void
  onPointerLeave?: () => void
}

type Settings = Required<Screen3DSettings>

function complete(options: Screen3DSettings): Settings {
  return {
    resolution: options.resolution ?? [1280, 720],
    width: options.width ?? 1.6,
    pixelRatio: options.pixelRatio ?? 1,
    mesh: options.mesh ?? null,
    transparent: options.transparent ?? false,
    lit: options.lit ?? false,
    doubleSided: options.doubleSided ?? false,
    update: options.update ?? 'auto',
    keyboard: options.keyboard ?? 'text',
    interactive: options.interactive ?? true,
    occlusionMask: options.occlusionMask ?? 0xffffffff,
    occlusionMargin: options.occlusionMargin ?? 0.05,
    occlusionIgnore: options.occlusionIgnore ?? [],
    maxDistance: options.maxDistance ?? Infinity,
  }
}

/** Whether Godot has freed a node, for example with its scene. Every call throws then. */
function isFreed(node: Node): boolean {
  try {
    node.get_instance_id()
    return false
  } catch {
    return true
  }
}

/** An array counts by its elements: a template makes a new one in each render. */
function isSame(a: Settings, b: Settings): boolean {
  const left: unknown[] = Object.values(a)
  const right: unknown[] = Object.values(b)
  return left.every((value, index) => {
    const other = right[index]
    if (!Array.isArray(value) || !Array.isArray(other)) return Object.is(value, other)
    return value.length === other.length && value.every((item, at) => Object.is(item, other[at]))
  })
}

/**
 * Not in browsers: a user interface on a mesh in the 3D world. Add the content
 * to `viewport` and `node` to the scene. The mouse, touches, the wheel and the
 * keys work on it; what does not meet it stays with the game. Call `dispose()`
 * at the end.
 */
export class Screen3D {
  /** The mesh with the picture. */
  readonly node: MeshInstance3D
  /** The parent for the content. */
  readonly viewport: SubViewport
  onKeyboard: ((active: boolean) => void) | null
  onPointerEnter: (() => void) | null
  onPointerLeave: (() => void) | null

  /** @internal */
  readonly focus: ScreenFocus
  private settings: Settings
  private readonly surface: number
  private readonly content: ScreenContent | null
  private readonly painter: Node
  private readonly notifier = new VisibleOnScreenNotifier3D()
  private readonly ownsNode: boolean
  private readonly ownsViewport: boolean
  /** The mesh and the material of a `target`. */
  private meshBefore: Mesh | null
  private before: Material | null
  private readonly disconnect: (() => void)[]
  private shape: ScreenSurface | null = null
  private quad: QuadMesh | null = null
  private look = ''
  private input: ScreenInput | null = null
  private hovers = 0
  private typing = false
  private isDisposed = false

  constructor(options: Screen3DOptions = {}) {
    const { target, viewport, surface = 0, content = null } = options
    this.settings = complete(options)
    this.surface = surface
    this.content = content
    this.onKeyboard = options.onKeyboard ?? null
    this.onPointerEnter = options.onPointerEnter ?? null
    this.onPointerLeave = options.onPointerLeave ?? null
    this.ownsNode = !target
    this.ownsViewport = !viewport
    this.node = target ?? new MeshInstance3D()
    this.meshBefore = this.node.mesh as Mesh | null
    this.viewport = viewport ?? new SubViewport()
    if (this.ownsNode) this.node.name = 'Screen3D'
    if (this.ownsViewport) this.node.add_child(this.viewport)
    this.viewport.gui_embed_subwindows = true
    this.viewport.disable_3d = true
    this.viewport.size_2d_override_stretch = true
    this.viewport.render_target_update_mode = SubViewport.UpdateMode.UPDATE_DISABLED
    this.focus = new ScreenFocus(this.viewport, content, this.settings.keyboard)

    this.painter = createScriptNode(PAINTER_SCRIPT, 'Painter')
    this.viewport.add_child(this.painter, false, Node.InternalMode.INTERNAL_MODE_FRONT)
    this.node.add_child(this.notifier, false, Node.InternalMode.INTERNAL_MODE_BACK)
    this.painter.set('notifier', this.notifier)
    this.painter.call('begin', this.node, this.viewport)
    this.before =
      this.surface < this.node.get_surface_override_material_count()
        ? this.node.get_surface_override_material(this.surface)
        : null
    this.apply()

    this.disconnect = [
      connectSignal(this.node.tree_entered, () => this.join()),
      connectSignal(this.node.tree_exiting, () => {
        this.part()
        // Only out of the tree, or gone with its scene?
        void Promise.resolve().then(() => isFreed(this.node) && this.dispose())
      }),
      // Before the one above when it is a child: Godot tells it only inside of the tree that the mouse has left.
      connectSignal(this.viewport.tree_exiting, () => this.part()),
      connectSignal(this.viewport.gui_focus_changed, () => this.updateKeyboard()),
    ]
    if (this.node.is_inside_tree()) this.join()
  }

  /** The picture, for a material of your own. */
  get texture(): ViewportTexture {
    return this.viewport.get_texture()
  }
  get resolution(): readonly [width: number, height: number] {
    return this.settings.resolution
  }
  get pixelRatio(): number {
    return this.settings.pixelRatio
  }
  /** Whether the keys are for this screen now. */
  get hasKeyboard(): boolean {
    return this.typing
  }
  /** Whether a pointer is on the screen. */
  get isHovered(): boolean {
    return this.hovers > 0
  }
  /** How often the picture was drawn. */
  get drawCount(): number {
    return Number(this.painter.get('drawn'))
  }

  /** Changes some of the settings. `undefined` brings a default back. */
  configure(changes: Screen3DSettings): void {
    const next = complete({ ...this.settings, ...changes })
    if (isSame(next, this.settings)) return
    this.settings = next
    this.apply()
  }

  /** After a change that Godot does not tell, such as a new `modulate` or a new parameter of a shader. */
  redraw(): void {
    this.painter.call('redraw')
  }

  /** The keys go back to the game, and open lists close. */
  releaseKeyboard(): void {
    this.focus.release()
    if (this.typing) this.input?.setTyping(null)
  }

  /** After the content took the focus or gave it back without an input event. */
  updateKeyboard(): void {
    this.input?.focusMoved(this)
  }

  /** The place in the world of a point of the content; `null` where the mesh does not show it. */
  toWorld(x: number, y: number): Vector3 | null {
    const [width, height] = this.settings.resolution
    const place = this.ready().locate(x / width, y / height)
    return place && this.node.to_global(new Vector3(...place))
  }

  dispose(): void {
    if (this.isDisposed) return
    this.isDisposed = true
    const isShown = !isFreed(this.node)
    if (!isFreed(this.viewport)) {
      this.releaseKeyboard()
      this.part()
      this.painter.call('end')
      if (!this.ownsViewport) this.painter.queue_free()
    }
    // Each holds a Callable, which holds this object: JavaScript frees no circle through the engine.
    for (const stop of this.disconnect.splice(0)) stop()
    // Without this node there is nothing left to free: it went with its scene.
    if (isShown) this.giveBack()
    // Somebody can still hold this object.
    this.quad = this.shape = this.before = this.meshBefore = null
    this.content?.ended()
  }

  private giveBack(): void {
    if (this.ownsNode) {
      this.node.queue_free()
      return
    }
    if (this.surface < this.node.get_surface_override_material_count()) {
      this.node.set_surface_override_material(this.surface, this.before as Material)
    }
    this.node.mesh = this.meshBefore as Mesh
    this.notifier.queue_free()
    if (this.ownsViewport) this.viewport.queue_free()
  }

  private apply(): void {
    const { node, viewport, settings } = this
    const { resolution, pixelRatio, mesh, transparent, lit, doubleSided } = settings
    const [width, height] = resolution
    viewport.size = new Vector2i(Math.round(width * pixelRatio), Math.round(height * pixelRatio))
    viewport.size_2d_override = new Vector2i(Math.round(width), Math.round(height))
    viewport.transparent_bg = transparent

    this.shape = null
    const shown = mesh ?? this.meshBefore
    if (shown) {
      node.mesh = shown
      this.quad = null
    } else {
      this.quad ??= new QuadMesh()
      this.quad.size = new Vector2(settings.width, (settings.width * height) / width)
      node.mesh = this.quad
    }
    this.notifier.aabb = node.get_aabb()

    const look = `${transparent} ${lit} ${doubleSided}`
    if (look !== this.look) {
      this.look = look
      node.set_surface_override_material(
        this.surface,
        createScreenMaterial(this.texture, { transparent, lit, doubleSided }),
      )
    }
    this.focus.mode = settings.keyboard
    this.painter.set('always', settings.update === 'always')
    this.redraw()
  }

  /** The triangles, read when a pointer first needs them. */
  private ready(): ScreenSurface {
    if (this.shape) return this.shape
    const { quad } = this
    this.shape = quad
      ? new FlatSurface(quad.size.x, quad.size.y)
      : new MeshSurface(this.node.mesh, this.surface)
    return this.shape
  }

  private join(): void {
    this.input = ScreenInput.of(this.node.get_viewport())
    this.input.add(this)
    this.updateKeyboard()
  }
  private part(): void {
    this.input?.remove(this)
    this.input = null
  }

  // ---------------------------------------------------- for `ScreenInput`

  /** @internal */
  get canInteract(): boolean {
    return this.settings.interactive && this.node.is_visible_in_tree() && this.viewport.can_process()
  }
  /** @internal */
  get occlusion(): Pick<Settings, 'occlusionMask' | 'occlusionMargin' | 'occlusionIgnore'> {
    return this.settings
  }
  /** @internal */
  get isTransparent(): boolean {
    return this.settings.transparent
  }

  /** @internal `direction` has a length of one. */
  aim(origin: Vector3, direction: Vector3): SurfaceHit | null {
    const hit = this.ready().hit(this.localRay(origin, direction))
    if (!hit || hit.t > this.settings.maxDistance) return null
    return hit.front || this.settings.doubleSided ? hit : null
  }
  /** @internal The same for a drag, which can go on next to the screen. */
  follow(origin: Vector3, direction: Vector3, triangle: number): SurfaceHit | null {
    const ray = this.localRay(origin, direction)
    const shape = this.ready()
    return shape.hit(ray) ?? shape.extend(ray, triangle)
  }
  private localRay(origin: Vector3, direction: Vector3): LocalRay {
    const from = this.node.to_local(origin)
    const to = this.node.to_local(
      new Vector3(origin.x + direction.x, origin.y + direction.y, origin.z + direction.z),
    )
    return {
      origin: toTriple(from),
      direction: [to.x - from.x, to.y - from.y, to.z - from.z],
    }
  }

  /** @internal A drag is at most one screen away from its screen. */
  place(hit: SurfaceHit): Vector2 {
    const [width, height] = this.settings.resolution
    const limit = (value: number): number => Math.min(2, Math.max(-1, value))
    return new Vector2(limit(hit.u) * width, limit(hit.v) * height)
  }

  /** @internal */
  enter(): void {
    if (this.hovers++ > 0) return
    this.viewport.notify_mouse_entered()
    this.onPointerEnter?.()
  }
  /** @internal */
  leave(): void {
    if (--this.hovers > 0) return
    this.viewport.notify_mouse_exited()
    this.onPointerLeave?.()
  }

  /** @internal Whether something in the content took the event. */
  push(event: InputEvent): boolean {
    this.viewport.push_input(event, true)
    // Godot does not tell when a window inside of the viewport moves.
    if (Number(this.viewport.get_embedded_subwindows().size()) > 0) this.painter.call('mark')
    return this.viewport.is_input_handled()
  }

  /** @internal */
  setTyping(on: boolean): void {
    if (this.typing === on) return
    this.typing = on
    this.onKeyboard?.(on)
  }
}
