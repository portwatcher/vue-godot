import {
  InputEventMouse,
  InputEventMouseButton,
  InputEventMouseMotion,
  InputEventScreenDrag,
  InputEventScreenTouch,
  MouseButton,
  Transform2D,
  Vector2,
  type InputEvent,
  type InputEventGesture,
} from 'godot'

export type PointerInputEvent =
  | InputEventMouse
  | InputEventScreenTouch
  | InputEventScreenDrag
  | InputEventGesture

/** A copy of an event of the window at a place of the screen. It keeps its buttons, keys, pressure and meta data. */
export function moveEvent(event: PointerInputEvent, at: Vector2, last: Vector2 | null): InputEvent {
  const copy = event.xformed_by(new Transform2D()) as PointerInputEvent
  copy.position = at
  if (InputEventMouse.is_instance(copy)) copy.global_position = at
  if (InputEventMouseMotion.is_instance(copy) || InputEventScreenDrag.is_instance(copy)) {
    const before = last ?? at
    copy.relative = new Vector2(at.x - before.x, at.y - before.y)
  }
  return copy
}

const isWheelButton = (button: number): boolean =>
  button >= MouseButton.MOUSE_BUTTON_WHEEL_UP && button <= MouseButton.MOUSE_BUTTON_WHEEL_RIGHT

/** Whether Godot goes on with an event that a control has already had: a touch, a gesture or a wheel. */
export function passesControls(event: InputEvent): boolean {
  return (
    !InputEventMouse.is_instance(event) ||
    (InputEventMouseButton.is_instance(event) && isWheelButton(Number(event.button_index)))
  )
}

/** The button that an event presses or releases; 0 for a finger, `null` for a move or a wheel. */
export function changedButton(event: InputEvent): number | null {
  if (InputEventScreenTouch.is_instance(event)) return 0
  if (!InputEventMouseButton.is_instance(event)) return null
  const button = Number(event.button_index)
  return isWheelButton(button) ? null : button
}

export function isPress(event: InputEvent): boolean {
  return (
    (InputEventScreenTouch.is_instance(event) || InputEventMouseButton.is_instance(event)) &&
    event.pressed &&
    changedButton(event) !== null
  )
}

/** The bits of `button_mask` for buttons that are down. */
export function buttonMask(buttons: Iterable<number>): number {
  let mask = 0
  for (const button of buttons) if (button > 0) mask |= 1 << (button - 1)
  return mask
}

export function motionEvent(mask: number): InputEventMouseMotion {
  const event = new InputEventMouseMotion()
  event.button_mask = mask
  return event
}

export function buttonEvent(button: number, pressed: boolean, mask: number): InputEventMouseButton {
  const event = new InputEventMouseButton()
  event.button_index = button
  event.pressed = pressed
  event.button_mask = mask
  return event
}
