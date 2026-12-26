import { connectSignal } from '@vue-godot/device/native'
import {
  Callable,
  DisplayServer,
  Input,
  InputEventKey,
  InputEventMouse,
  InputEventMouseMotion,
  InputEventScreenDrag,
  InputEventScreenTouch,
  Key,
  Node,
  PhysicsRayQueryParameters3D,
  Rect2i,
  RenderingServer,
  Vector2,
  Vector2i,
  Vector3,
  type Camera3D,
  type InputEvent,
  type RID,
  type Transform2D,
  type Viewport,
} from 'godot'
import type { SurfaceHit } from './geometry.js'
import {
  buttonMask,
  changedButton,
  isPress,
  motionEvent,
  moveEvent,
  passesControls,
  type PointerInputEvent,
} from './pointer-events.js'
import type { Screen3D } from './screen.js'
import { createScriptNode, INPUT_SCRIPT } from './scripts.js'

export interface Ray {
  origin: Vector3
  /** Has a length of one. */
  direction: Vector3
}

interface Found {
  screen: Screen3D
  hit: SurfaceHit
}

/** The mouse, one finger or one `ScreenPointer3D`. */
export class Pointer {
  /** The screens under it: more than one only through empty places of a transparent one. */
  over: Screen3D[] = []
  /** The nearest of them that took the last event. */
  found: Found | null = null
  /** The screen of a press: everything until the release is for it. */
  held: Found | null = null
  /** A dialog kept that press away from the content. */
  isBlocked = false
  readonly buttons = new Set<number>()
  /** Where it was on `held` or `found`, in pixels of the screen. */
  at: Vector2 | null = null
  /** Where the mouse is in the window. Not known while the interface of the game covers it. */
  inWindow: Vector2 | null = null

  /** Fingers do not hover. */
  constructor(readonly hovers: boolean) {}
}

/** How many bodies that do not count a pointer goes through. */
const MOST_IGNORED = 8

const isFunctionKey = (key: number): boolean => key >= Key.KEY_F1 && key <= Key.KEY_F35

/**
 * The input of all screens in one viewport of the game. It stands behind the
 * interface of the game and before the rest: an event goes to the nearest
 * screen in its way, and to the game when there is none.
 */
export class ScreenInput {
  private static readonly all = new Map<unknown, ScreenInput>()

  static of(viewport: Viewport): ScreenInput {
    const id = viewport.get_instance_id()
    let input = ScreenInput.all.get(id)
    if (!input) {
      input = new ScreenInput(viewport, () => ScreenInput.all.delete(id))
      ScreenInput.all.set(id, input)
    }
    return input
  }

  private readonly node = createScriptNode(INPUT_SCRIPT, 'Screen3DInput')
  private readonly screens = new Set<Screen3D>()
  private readonly pointers = new Set<Pointer>()
  private readonly mouse = this.createPointer(true)
  private readonly fingers = new Map<number, Pointer>()
  private guests = 0
  /** The screen that gets the keys. */
  private typing: Screen3D | null = null
  /** The keys that went down on a screen: their release is not for the game. */
  private readonly keysDown = new Map<number, Screen3D>()
  /** Inside of an event of our own: the focus moves with it, and we look after it. */
  private isBusy = false
  private pressIsPending = false
  private stopCaret: (() => void) | null = null

  private constructor(
    private readonly viewport: Viewport,
    private readonly forget: () => void,
  ) {
    const { node } = this
    node.set('on_early', new Callable((event) => this.early(event as InputEvent)))
    node.set('on_event', new Callable((event) => this.event(event as PointerInputEvent)))
    node.set('on_covered', new Callable(() => this.covered()))
    node.set('on_aim', new Callable(() => this.cameraMoved()))
    node.set('on_focus', new Callable(() => this.typing && this.focusMoved(this.typing)))
    node.set('on_away', new Callable(() => this.windowLeft()))
    // Behind all the other children: Godot asks the last node first.
    // The viewport can be busy with the children that it has.
    viewport.call_deferred('add_child', node, false, Node.InternalMode.INTERNAL_MODE_BACK)
  }

  add(screen: Screen3D): void {
    this.screens.add(screen)
  }

  remove(screen: Screen3D): void {
    if (!this.screens.delete(screen)) return
    for (const pointer of this.pointers) {
      if (pointer.held?.screen === screen) this.letGo(pointer)
      this.hover(
        pointer,
        pointer.over.filter((other) => other !== screen),
      )
      if (pointer.found?.screen === screen) pointer.found = null
    }
    if (this.typing === screen) this.setTyping(null)
    for (const [key, owner] of this.keysDown) if (owner === screen) this.keysDown.delete(key)
    this.listen()
    this.end()
  }

  private createPointer(hovers: boolean): Pointer {
    const pointer = new Pointer(hovers)
    this.pointers.add(pointer)
    return pointer
  }
  /** For a `ScreenPointer3D`. */
  addPointer(): Pointer {
    this.guests++
    return this.createPointer(true)
  }
  removePointer(pointer: Pointer): void {
    if (!this.pointers.delete(pointer)) return
    this.leave(pointer)
    this.guests--
    this.end()
  }

  /** When nobody needs it any more. */
  private end(): void {
    if (this.screens.size > 0 || this.guests > 0) return
    this.forget()
    // Also deferred: it can still wait for its own `add_child()`.
    this.node.call_deferred('queue_free')
  }

  // --------------------------------------------------------------- pointers

  /** An event that the interface of the game did not take. */
  private event(event: PointerInputEvent): boolean {
    const pointer = this.pointerOf(event)
    this.pressIsPending = false
    const isMove = InputEventMouseMotion.is_instance(event)
    if (this.isCaptured(event)) {
      // The game turns the camera with it, and `cameraMoved` follows.
      return !isMove && this.sendFrom(pointer, event, this.middle())
    }
    const { position } = event
    if (pointer === this.mouse) pointer.inWindow = position
    if (passesControls(event) && this.isCovered(position)) return false
    return this.sendFrom(pointer, event, position)
  }
  /** Whether the interface of the game is there, in front of a screen. */
  private isCovered(at: Vector2): boolean {
    const ray = this.rayAt(at)
    return ray !== null && this.find(ray).length > 0 && this.covers(at, this.viewport)
  }
  private covers(at: Vector2, viewport: Viewport): boolean {
    return this.node.call('is_covered', at, viewport) === true
  }

  /** An event before the interface of the game gets it, while a screen needs that. */
  private early(event: InputEvent): boolean {
    if (InputEventKey.is_instance(event)) return this.key(event)
    if (!isPointerEvent(event)) return false
    const pointer = this.pointerOf(event)
    if (!pointer.held) {
      this.pressIsPending = isPress(event)
      return false
    }
    if (this.isCaptured(event)) {
      return !InputEventMouseMotion.is_instance(event) && this.sendFrom(pointer, event, this.middle())
    }
    if (pointer === this.mouse) pointer.inWindow = event.position
    return this.sendFrom(pointer, event, event.position)
  }

  /** The interface of the game took the last event. */
  private covered(): void {
    this.mouse.inWindow = null
    if (!this.mouse.held) this.leave(this.mouse)
    if (!this.pressIsPending) return
    this.pressIsPending = false
    this.pressedOn(null)
  }

  /** The mouse meets something else, or the same screen at another place. */
  private cameraMoved(): void {
    const { mouse } = this
    const captured = Input.get_mouse_mode() === Input.MouseMode.MOUSE_MODE_CAPTURED
    const at = captured ? this.middle() : mouse.inWindow
    if (at) this.sendFrom(mouse, motionEvent(buttonMask(mouse.buttons)), at)
  }

  private pointerOf(event: PointerInputEvent): Pointer {
    if (!InputEventScreenTouch.is_instance(event) && !InputEventScreenDrag.is_instance(event)) {
      return this.mouse
    }
    const index = Number(event.index)
    let finger = this.fingers.get(index)
    if (!finger) {
      finger = this.createPointer(false)
      this.fingers.set(index, finger)
    }
    return finger
  }

  private isCaptured(event: PointerInputEvent): boolean {
    return (
      InputEventMouse.is_instance(event) &&
      Input.get_mouse_mode() === Input.MouseMode.MOUSE_MODE_CAPTURED
    )
  }
  private middle(): Vector2 {
    const { size } = this.viewport.get_visible_rect()
    return new Vector2(size.x / 2, size.y / 2)
  }

  private rayAt(at: Vector2): Ray | null {
    const camera = this.viewport.get_camera_3d() as Camera3D | null
    if (!camera) return null
    return { origin: camera.project_ray_origin(at), direction: camera.project_ray_normal(at) }
  }
  private sendFrom(pointer: Pointer, event: PointerInputEvent, at: Vector2): boolean {
    const ray = this.rayAt(at)
    return ray !== null && this.send(pointer, event, ray)
  }

  /** Whether the event is for a screen, and not for the game. A plain move is for both. */
  send(pointer: Pointer, event: PointerInputEvent, ray: Ray): boolean {
    if (pointer.held) return this.drag(pointer, pointer.held, event, ray)
    const button = changedButton(event)
    const press = isPress(event)
    // The press of this release was for the game.
    if (button !== null && !press) return false
    const isMove = InputEventMouseMotion.is_instance(event)

    const over: Screen3D[] = []
    let taken: Found | null = null
    let isBlocked = false
    for (const found of this.find(ray)) {
      const { screen } = found
      over.push(screen)
      if (pointer.hovers && !pointer.over.includes(screen)) {
        pointer.over.push(screen)
        screen.enter()
      }
      const at = screen.place(found.hit)
      const last = pointer.found?.screen === screen ? pointer.at : null
      isBlocked = !isMove && screen.focus.isBlocked(at)
      const took =
        isBlocked ||
        (press
          ? this.press(screen, event, at, pointer)
          : this.push(screen, moveEvent(event, at, last)))
      if (!took && screen.isTransparent && !this.isTouched(screen, event, at)) continue
      taken = found
      pointer.at = at
      break
    }
    this.hover(pointer, over)
    pointer.found = taken
    if (press) {
      if (taken && button !== null) {
        pointer.held = taken
        pointer.isBlocked = isBlocked
        pointer.buttons.add(button)
      }
      this.pressedOn(taken?.screen ?? null)
    }
    this.listen()
    return taken !== null && !isMove
  }

  /** Godot does not say that a control took such an event. */
  private isTouched(screen: Screen3D, event: PointerInputEvent, at: Vector2): boolean {
    return passesControls(event) && this.covers(at, screen.viewport)
  }

  private press(screen: Screen3D, event: PointerInputEvent, at: Vector2, pointer: Pointer): boolean {
    const { focus } = screen
    const popups = focus.openPopups()
    const took = this.push(screen, moveEvent(event, at, null))
    if (popups.length > 0) focus.closePopups(popups, at)
    // A finger comes a second time, as the mouse.
    else if (pointer.hovers && !focus.hasOpenLayer()) focus.blurByPress(at)
    return took
  }

  private drag(pointer: Pointer, held: Found, event: PointerInputEvent, ray: Ray): boolean {
    const { screen } = held
    const hit = screen.follow(ray.origin, ray.direction, held.hit.triangle)
    if (hit) held.hit = hit
    // Without a hit the pointer looks away from the screen: it stays where it was.
    const at = hit ? screen.place(hit) : (pointer.at ?? screen.place(held.hit))
    const hadWindow = screen.focus.hasWindow()
    if (!pointer.isBlocked) this.push(screen, moveEvent(event, at, pointer.at))
    pointer.at = at

    const button = changedButton(event)
    if (button === null) return true
    if (isPress(event)) {
      pointer.buttons.add(button)
      return true
    }
    pointer.buttons.delete(button)
    if (pointer.buttons.size > 0) return true
    if (hadWindow) screen.focus.forgetPress()
    this.letGo(pointer)
    this.focusPressed(screen)
    // A finger is gone, also as the mouse that Godot makes of it.
    if (!pointer.hovers || event.device === DEVICE_ID_EMULATION) this.leave(pointer)
    else this.send(pointer, motionEvent(0), ray)
    return true
  }

  private letGo(pointer: Pointer): void {
    pointer.held = null
    pointer.buttons.clear()
    this.listen()
  }

  leave(pointer: Pointer): void {
    pointer.found = null
    this.hover(pointer, [])
    this.listen()
  }

  private hover(pointer: Pointer, over: Screen3D[]): void {
    if (!pointer.hovers) return
    const left = pointer.over.filter((screen) => !over.includes(screen))
    pointer.over = over
    for (const screen of left) screen.leave()
  }

  private push(screen: Screen3D, event: InputEvent): boolean {
    const wasBusy = this.isBusy
    this.isBusy = true
    try {
      return screen.push(event)
    } finally {
      this.isBusy = wasBusy
    }
  }

  // ------------------------------------------------------------------- rays

  /** The screens in the way of a ray, the nearest first, up to the first body. */
  private find({ origin, direction }: Ray): Found[] {
    const all: Found[] = []
    for (const screen of this.screens) {
      const hit = screen.canInteract ? screen.aim(origin, direction) : null
      if (hit) all.push({ screen, hit })
    }
    all.sort((a, b) => a.hit.t - b.hit.t)
    const free = all.findIndex((found) => this.isBlocked(found, origin, direction))
    return free < 0 ? all : all.slice(0, free)
  }

  private isBlocked({ screen, hit }: Found, origin: Vector3, direction: Vector3): boolean {
    const { occlusionMask, occlusionMargin, occlusionIgnore } = screen.occlusion
    const length = hit.t - occlusionMargin
    if (occlusionMask === 0 || length <= 0) return false
    // Not there while the physics runs in its own thread and is busy.
    const space = screen.node.get_world_3d()?.direct_space_state
    if (!space) return false
    const end = new Vector3(
      origin.x + direction.x * length,
      origin.y + direction.y * length,
      origin.z + direction.z * length,
    )
    const ignored: RID[] = occlusionIgnore.map((body) => body.get_rid())
    for (let round = 0; round < MOST_IGNORED; round++) {
      const query = PhysicsRayQueryParameters3D.create(origin, end, occlusionMask, ignored)
      const result = space.intersect_ray(query)
      const body: unknown = result.get('collider')
      if (!Node.is_instance(body)) return result.size() > 0
      if (!body.is_ancestor_of(screen.node) && !screen.node.is_ancestor_of(body)) return true
      ignored.push(result.get('rid') as RID)
    }
    return true
  }

  // ------------------------------------------------------------------- keys

  private key(event: InputEventKey): boolean {
    const id = Number(event.physical_keycode) || Number(event.keycode)
    if (!event.pressed) {
      const owner = this.keysDown.get(id)
      if (!owner) return false
      this.keysDown.delete(id)
      this.push(owner, event)
      this.listen()
      return true
    }
    const screen = this.typing
    if (!screen) {
      // Its last release did not come, as those next to the Command key of a Mac.
      if (!event.echo && this.keysDown.delete(id)) this.listen()
      return false
    }
    // The player walked with this key when the text field got the focus.
    if (event.echo && !this.keysDown.has(id)) return false

    const hadLayer = screen.focus.hasOpenLayer()
    const took = this.push(screen, event)
    if (!took && isFunctionKey(Number(event.keycode))) return false
    if (id !== 0) this.keysDown.set(id, screen)
    if (Number(event.keycode) === Key.KEY_ESCAPE && !hadLayer) screen.releaseKeyboard()
    else if (this.typing === screen && !screen.focus.afterKey(hadLayer)) this.setTyping(null)
    return true
  }

  /** Another window has the keyboard: lists close, and the keys that are down come up unseen. */
  private windowLeft(): void {
    this.keysDown.clear()
    for (const screen of this.screens) screen.focus.closeLists()
    if (this.typing) this.focusMoved(this.typing)
    this.listen()
  }

  /** A press on a screen, or on none of them. */
  private pressedOn(target: Screen3D | null): void {
    for (const screen of this.screens) {
      if (screen === target) continue
      if (screen === this.typing) screen.releaseKeyboard()
      else screen.focus.closeLayers()
    }
    if (target) this.focusPressed(target)
  }

  private focusPressed(screen: Screen3D): void {
    if (!this.screens.has(screen)) return
    if (screen.focus.afterPress()) this.setTyping(screen)
    else if (this.typing === screen) this.setTyping(null)
  }

  /** The focus moved without an event of a pointer or a key. */
  focusMoved(screen: Screen3D): void {
    if (this.isBusy || !this.screens.has(screen)) return
    if (screen.focus.afterMove()) this.setTyping(screen)
    else if (this.typing === screen) this.setTyping(null)
  }

  setTyping(screen: Screen3D | null): void {
    const before = this.typing
    if (before === screen) return
    this.typing = screen
    this.node.set('typing', screen?.viewport ?? null)
    // The focus can already be somewhere else in the next frame.
    this.node.set('focus_seen', -1)
    this.listen()
    before?.setTyping(false)
    screen?.setTyping(true)
    this.stopCaret?.()
    this.stopCaret =
      screen && DisplayServer.has_feature(DisplayServer.Feature.FEATURE_IME)
        ? connectSignal(RenderingServer.frame_pre_draw, () => this.showCaret(screen))
        : null
  }

  /**
   * The window with the candidates of an input method belongs next to the text
   * caret. Godot puts it where the caret would be if the screen was the window,
   * each time that the text field is drawn. This runs after that.
   */
  private showCaret(screen: Screen3D): void {
    const caret = screen.focus.caret()
    const camera = this.viewport.get_camera_3d() as Camera3D | null
    if (!caret || !camera) return
    const { position, size } = caret
    const toWindow = this.viewport.get_screen_transform()
    const corners: Vector2[] = []
    for (const [x, y] of [
      [position.x, position.y + size.y],
      [position.x, position.y],
      [position.x + size.x, position.y],
      [position.x + size.x, position.y + size.y],
    ]) {
      const place = screen.toWorld(x, y)
      if (!place || camera.is_position_behind(place)) return
      corners.push(transformed(toWindow, camera.unproject_position(place)))
    }
    const xs = corners.map((corner) => corner.x)
    const ys = corners.map((corner) => corner.y)
    const left = Math.min(...xs)
    const top = Math.min(...ys)
    const window = this.viewport.get_window().get_window_id()
    DisplayServer.window_set_ime_position(new Vector2i(corners[0]), window)
    DisplayServer.window_set_ime_rect(
      new Rect2i(
        new Vector2i(Math.floor(left), Math.floor(top)),
        new Vector2i(Math.ceil(Math.max(...xs) - left), Math.ceil(Math.max(...ys) - top)),
      ),
      window,
    )
  }

  /** `_input()` runs only while a screen needs it. */
  private listen(): void {
    const needed =
      this.typing !== null ||
      this.keysDown.size > 0 ||
      [...this.pointers].some((pointer) => pointer.held !== null || pointer.over.length > 0)
    this.node.set_process_input(needed)
  }
}

/** The device of the mouse events that Godot makes of touches. */
const DEVICE_ID_EMULATION = -1

function isPointerEvent(event: InputEvent): event is PointerInputEvent {
  return (
    InputEventMouse.is_instance(event) ||
    InputEventScreenTouch.is_instance(event) ||
    InputEventScreenDrag.is_instance(event)
  )
}

function transformed(transform: Transform2D, point: Vector2): Vector2 {
  const turned = transform.basis_xform(point)
  const origin = transform.get_origin()
  return new Vector2(turned.x + origin.x, turned.y + origin.y)
}
