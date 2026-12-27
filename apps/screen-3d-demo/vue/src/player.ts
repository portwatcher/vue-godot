import { type Camera3D, Input, type InputEvent, InputEventKey, InputEventMouseMotion, Key, MouseButton, Vector3 } from 'godot'
import { ref } from 'vue'

const SPEED = 2.5
const TURN = 0.003
const DIRECTIONS: [key: Key, x: number, z: number][] = [
  [Key.KEY_W, 0, -1],
  [Key.KEY_S, 0, 1],
  [Key.KEY_A, -1, 0],
  [Key.KEY_D, 1, 0],
]

/** The keys are for a screen. */
export const typing = ref(false)
/** The mouse is captured: the middle of the view points, as in a first-person game. */
export const aiming = ref(false)

export function aim(on: boolean): void {
  aiming.value = on
  Input.mouse_mode = on ? Input.MouseMode.MOUSE_MODE_CAPTURED : Input.MouseMode.MOUSE_MODE_VISIBLE
}

/** `_unhandled_input()` of the game: only what no screen took comes here. */
export function handle(event: InputEvent, camera: Camera3D): void {
  if (event instanceof InputEventMouseMotion) {
    if (!aiming.value && !Input.is_mouse_button_pressed(MouseButton.MOUSE_BUTTON_RIGHT)) return
    const { x, y, z } = camera.rotation
    const pitch = Math.max(-1.4, Math.min(1.4, Number(x) - event.relative.y * TURN))
    camera.rotation = new Vector3(pitch, Number(y) - event.relative.x * TURN, z)
  } else if (event instanceof InputEventKey && event.pressed && !event.echo) {
    if (event.keycode === Key.KEY_F) aim(!aiming.value)
    if (event.keycode === Key.KEY_ESCAPE) aim(false)
  }
}

/**
 * Walks while a key is down. `Input.is_physical_key_pressed()` asks the keyboard, which no screen can
 * hide from the game. So the game asks `typing` first.
 */
export function walk(camera: Camera3D, delta: number): void {
  if (typing.value) return
  let [right, back] = [0, 0]
  for (const [key, x, z] of DIRECTIONS) {
    if (!Input.is_physical_key_pressed(key)) continue
    right += x
    back += z
  }
  if (!right && !back) return
  const step = (SPEED * delta) / Math.hypot(right, back)
  const yaw = Number(camera.rotation.y)
  const { x, y, z } = camera.position
  camera.position = new Vector3(
    Math.max(-3.5, Math.min(3.5, Number(x) + (right * Math.cos(yaw) + back * Math.sin(yaw)) * step)),
    y,
    Math.max(-2.2, Math.min(3.5, Number(z) + (back * Math.cos(yaw) - right * Math.sin(yaw)) * step)),
  )
}
