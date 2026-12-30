// Input events for the mock of godot-browser-loader.mjs. Import it after the loader is registered.
import {
  InputEventAction,
  InputEventKey,
  InputEventMouseButton,
  InputEventMouseMotion,
  InputEventScreenTouch,
} from 'godot'

export const KEY_ESCAPE = 4194305
export const KEY_ENTER = 4194309
export const KEY_SPACE = 32
export const KEY_A = 65

const create = (Event) => (fields = {}) => Object.assign(new Event(), fields)

export const actionEvent = create(InputEventAction)
export const keyEvent = create(InputEventKey)
export const mouseButtonEvent = create(InputEventMouseButton)
export const mouseMotionEvent = create(InputEventMouseMotion)
export const touchEvent = create(InputEventScreenTouch)

/** The mouse event that Godot makes of a touch. */
export const emulatedMouseEvent = (fields) =>
  mouseButtonEvent({ device: -1, button_index: 1, ...fields })
