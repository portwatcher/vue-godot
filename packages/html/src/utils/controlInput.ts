import {
  InputEvent,
  InputEventMouseButton,
  InputEventScreenTouch,
  MouseButton,
} from 'godot'

export const FocusMode = {
  NONE: 0,
  ALL: 2,
} as const

export const MouseFilter = {
  STOP: 0,
  PASS: 1,
  IGNORE: 2,
} as const

/** Meta data of an event. The copies that Godot makes for the controls around keep it. */
const TAKEN = '_vue_godot_taken'

type PointerEvent = InputEventScreenTouch | InputEventMouseButton

/** The main mouse button or a finger goes down or up, also in the copy that Godot makes of one for the other. */
function isPointer(event: unknown): event is PointerEvent {
  return (
    InputEventScreenTouch.is_instance(event) ||
    (InputEventMouseButton.is_instance(event) &&
      Number(event.button_index) === MouseButton.MOUSE_BUTTON_LEFT)
  )
}

/** Marks a press or a release as used by a control that lets the list around it have it too. */
export function takePointer(event: unknown): void {
  if (isPointer(event)) event.set_meta(TAKEN, true)
}

export function isTaken(event: InputEvent): boolean {
  return event.has_meta(TAKEN)
}

/** `cancel` is a release that is no click: the system has taken the finger or the mouse away. */
export type PressInput = 'press' | 'release' | 'cancel'

/**
 * What the main mouse button or a finger does in `event`; `null` for a move, the wheel, the other buttons and keys.
 *
 * Godot makes mouse events of a touch, or touches of the mouse, as the project says, and a control gets both. The copy
 * does not count: one tap is one press. Neither does what a control in a list has taken.
 */
export function readPointerPress(event: unknown): PressInput | null {
  if (
    !isPointer(event) ||
    Number(event.device) === InputEvent.DEVICE_ID_EMULATION ||
    isTaken(event)
  ) {
    return null
  }
  if (event.pressed) {
    return 'press'
  }
  return event.canceled ? 'cancel' : 'release'
}

/** Whether `event` presses an input action of the project, such as `ui_accept`. A held key does it once. */
export function isPressedInputAction(event: unknown, action: string): boolean {
  return InputEvent.is_instance(event) && event.is_action_pressed(action)
}

/**
 * What presses a button in a browser: the main mouse button, a finger, Enter and Space. The keys are those of the action
 * `ui_accept`, as for the buttons of Godot, so a project can add a button of a gamepad.
 */
export function readButtonPress(event: unknown): PressInput | null {
  const pointer = readPointerPress(event)
  if (pointer) {
    return pointer
  }
  if (isPressedInputAction(event, 'ui_accept')) {
    return 'press'
  }
  return InputEvent.is_instance(event) && event.is_action_released('ui_accept')
    ? 'release'
    : null
}
