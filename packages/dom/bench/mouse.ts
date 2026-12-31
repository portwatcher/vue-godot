// Mouse and keyboard of a desktop computer as real input events of Godot.
import { type InputEvent, InputEventKey, InputEventMouseButton, InputEventMouseMotion, Key, MouseButton, OS, Vector2, type Viewport } from 'godot'

export const KEYS: Record<string, Key> = {
  Backspace: Key.KEY_BACKSPACE, Delete: Key.KEY_DELETE, Tab: Key.KEY_TAB, Escape: Key.KEY_ESCAPE, Enter: Key.KEY_ENTER, Home: Key.KEY_HOME, End: Key.KEY_END,
  ArrowRight: Key.KEY_RIGHT, ArrowLeft: Key.KEY_LEFT, ArrowUp: Key.KEY_UP, ArrowDown: Key.KEY_DOWN, PageUp: Key.KEY_PAGEUP, PageDown: Key.KEY_PAGEDOWN, F10: Key.KEY_F10, ContextMenu: Key.KEY_MENU,
}
export type ButtonName = 'left' | 'middle' | 'right' | 'back' | 'forward'
const BUTTONS: Record<ButtonName, [MouseButton, mask: number]> = {
  left: [MouseButton.MOUSE_BUTTON_LEFT, 1], right: [MouseButton.MOUSE_BUTTON_RIGHT, 2], middle: [MouseButton.MOUSE_BUTTON_MIDDLE, 4],
  back: [MouseButton.MOUSE_BUTTON_XBUTTON1, 128], forward: [MouseButton.MOUSE_BUTTON_XBUTTON2, 256],
}
export interface Held {
  alt?: boolean
  /** Command on macOS, Control elsewhere. */
  command?: boolean
  ctrl?: boolean
  shift?: boolean
}

/** Pixels of one step of the wheel. */
export const NOTCH = OS.get_name() === 'macOS' ? 40 : 100
interface Boxed {
  getBoundingClientRect(): { x: number; y: number; width: number; height: number }
}

/** Sends to one window. Godot drops a motion outside its size, which is 64 x 64 without a display. Each call resolves when the page has handled it. */
export class Mouse {
  private held = 0
  private at = new Vector2()

  constructor(private readonly viewport: Viewport, private readonly frames: (count: number) => Promise<void>) {}

  private async send(...events: InputEvent[]): Promise<void> {
    for (const event of events) this.viewport.push_input(event, true)
    await this.frames(3)
  }
  private button(name: ButtonName, pressed: boolean): InputEvent {
    const [index, mask] = BUTTONS[name]
    this.held = pressed ? this.held | mask : this.held & ~mask
    const event = new InputEventMouseButton()
    event.position = this.at
    event.button_index = index
    event.button_mask = this.held
    event.pressed = pressed
    return event
  }
  private motion(x: number, y: number): InputEvent {
    const event = new InputEventMouseMotion()
    this.at = event.position = new Vector2(x, y)
    event.button_mask = this.held
    return event
  }

  move(x: number, y: number): Promise<void> {
    return this.send(this.motion(x, y))
  }
  over(element: Boxed): Promise<void> {
    return this.move(...middle(element))
  }
  down(name: ButtonName = 'left'): Promise<void> {
    return this.send(this.button(name, true))
  }
  up(name: ButtonName = 'left'): Promise<void> {
    return this.send(this.button(name, false))
  }
  /** At an element, or at a place. */
  click(target: Boxed | [number, number], name: ButtonName = 'left'): Promise<void> {
    const at = Array.isArray(target) ? target : middle(target)
    return this.send(this.motion(...at), this.button(name, true), this.button(name, false))
  }
  /** One step of the wheel where the mouse is. */
  wheel(down = true): Promise<void> {
    const index = down ? MouseButton.MOUSE_BUTTON_WHEEL_DOWN : MouseButton.MOUSE_BUTTON_WHEEL_UP
    return this.send(...[true, false].map((pressed) => {
      const event = new InputEventMouseButton()
      event.position = this.at
      event.button_index = index
      event.factor = 1
      event.pressed = pressed
      return event
    }))
  }
  /** One key by its DOM name, or a letter. */
  key(name: string, { alt = false, command = false, ctrl = false, shift = false }: Held = {}): Promise<void> {
    const code = KEYS[name] ?? (name.toUpperCase().codePointAt(0) as Key)
    return this.send(...[true, false].map((pressed) => {
      const event = new InputEventKey()
      event.keycode = event.physical_keycode = code
      event.unicode = pressed && !(name in KEYS) ? name.codePointAt(0)! : 0
      event.alt_pressed = alt
      event.ctrl_pressed = ctrl
      event.shift_pressed = shift
      if (command) event.command_or_control_autoremap = true
      event.pressed = pressed
      return event
    }))
  }
}

export function middle(element: Boxed): [number, number] {
  const box = element.getBoundingClientRect()
  return [box.x + box.width / 2, box.y + box.height / 2]
}
