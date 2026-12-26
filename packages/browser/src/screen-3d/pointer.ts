import { Engine, MouseButton, SceneTree, Vector2, Vector3, type Viewport, type Window } from 'godot'
import { ScreenInput, type Pointer, type Ray } from './input.js'
import { buttonEvent, buttonMask, motionEvent } from './pointer-events.js'
import type { Screen3D } from './screen.js'

export interface ScreenPointerHit {
  screen: Screen3D
  /** On the screen, in the pixels of `resolution`. */
  position: Vector2
  /** In meters, for the length of a laser. */
  distance: number
}

/**
 * A pointer that is not the mouse, such as the laser of a controller. Tell it
 * each frame where it points, and when its button goes down and up. Several of
 * them can drag on several screens at the same time.
 */
export class ScreenPointer3D {
  private readonly input: ScreenInput
  private readonly pointer: Pointer
  private ray: Ray | null = null

  /** `viewport` is the one of the 3D world. Default the root window. */
  constructor(viewport?: Viewport) {
    const tree: unknown = Engine.get_main_loop()
    const world = viewport ?? (tree instanceof SceneTree ? (tree.root as Window) : null)
    if (!world) throw new Error('A ScreenPointer3D needs a viewport.')
    this.input = ScreenInput.of(world)
    this.pointer = this.input.addPointer()
  }

  /** What it points at now. A drag stays with its screen. */
  get hit(): ScreenPointerHit | null {
    const { held, found, at } = this.pointer
    const target = held ?? found
    return target && at ? { screen: target.screen, position: at, distance: target.hit.t } : null
  }

  /** The ray in the world. Whether it meets a screen; the game can use it when not. */
  aim(origin: Vector3, direction: Vector3): boolean {
    this.ray = { origin, direction: direction.normalized() }
    this.input.send(this.pointer, motionEvent(buttonMask(this.pointer.buttons)), this.ray)
    return this.hit !== null
  }

  /** Whether the press is for a screen. */
  press(button: number = MouseButton.MOUSE_BUTTON_LEFT): boolean {
    return this.button(button, true)
  }
  release(button: number = MouseButton.MOUSE_BUTTON_LEFT): boolean {
    return this.button(button, false)
  }

  /** One step of the wheel is 1. Down and to the right are positive. */
  wheel(deltaY: number, deltaX = 0): boolean {
    let took = false
    for (const [delta, back, forward] of [
      [deltaY, MouseButton.MOUSE_BUTTON_WHEEL_UP, MouseButton.MOUSE_BUTTON_WHEEL_DOWN],
      [deltaX, MouseButton.MOUSE_BUTTON_WHEEL_LEFT, MouseButton.MOUSE_BUTTON_WHEEL_RIGHT],
    ]) {
      if (delta === 0 || !this.ray) continue
      for (const pressed of [true, false]) {
        const event = buttonEvent(delta < 0 ? back : forward, pressed, buttonMask(this.pointer.buttons))
        event.factor = Math.abs(delta)
        took = this.input.send(this.pointer, event, this.ray) || took
      }
    }
    return took
  }

  /** It points nowhere now, for example because the controller is off. */
  leave(): void {
    for (const button of [...this.pointer.buttons]) this.release(button)
    this.ray = null
    this.input.leave(this.pointer)
  }

  dispose(): void {
    this.leave()
    this.input.removePointer(this.pointer)
  }

  private button(button: number, pressed: boolean): boolean {
    if (!this.ray) return false
    const buttons = new Set(this.pointer.buttons)
    if (pressed) buttons.add(button)
    else buttons.delete(button)
    return this.input.send(this.pointer, buttonEvent(button, pressed, buttonMask(buttons)), this.ray)
  }
}
