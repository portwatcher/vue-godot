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

/** `cancel` is a release that is no click: the system has taken the finger or the mouse away. */
export type PressInput = 'press' | 'release' | 'cancel'

/**
 * What the main mouse button or a finger does in `event`; `null` for a move, the wheel, the other buttons and keys.
 *
 * Godot makes mouse events of a touch, or touches of the mouse, as the project says, and a control gets both. The copy
 * does not count: one tap is one press.
 */
export function readPointerPress(event: unknown): PressInput | null {
  const isPointer =
    InputEventScreenTouch.is_instance(event) ||
    (InputEventMouseButton.is_instance(event) &&
      Number(event.button_index) === MouseButton.MOUSE_BUTTON_LEFT)
  if (!isPointer || Number(event.device) === InputEvent.DEVICE_ID_EMULATION) {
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
