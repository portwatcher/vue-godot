// An app with one component, and a person who uses it.
import type { HtmlPluginOptions } from '@vue-godot/html'
import type { VNodeChild } from '@vue/runtime-core'
import {
  Control,
  Input,
  InputEventJoypadButton,
  InputEventScreenDrag,
  InputEventScreenTouch,
  Vector2,
  Vector2i,
  type InputEvent,
} from 'godot'
import { assert, frames, root } from '../../../browser/test/runtime/screen-3d-world'
import { MountedApp } from './mounted-app'

/** What the app shows. A handler from `on` keeps the name of its event. */
export type Render = (on: (name: string) => () => void) => VNodeChild

/** An app with one component, and the names of the events that it has emitted. */
export class Desk extends MountedApp {
  private seen: string[] = []
  private fingerAt = new Vector2()

  constructor(render: Render, options?: HtmlPluginOptions) {
    super(() => render((name) => () => this.seen.push(name)), options)
  }

  get control(): Control {
    const { node } = this
    assert(node instanceof Control, 'no Control')
    return node
  }

  /** The events since the last call. */
  async take(): Promise<string> {
    await frames(2)
    const all = this.seen.join(' ')
    this.seen = []
    return all
  }

  /** As the system sends it: Godot makes the events of a mouse for the finger too. */
  private fromSystem(event: InputEvent): void {
    Input.parse_input_event(event)
    Input.flush_buffered_events()
  }
  finger(at: Vector2, pressed: boolean, canceled = false): void {
    const event = new InputEventScreenTouch()
    event.position = at
    event.pressed = pressed
    event.canceled = canceled
    this.fingerAt = at
    this.fromSystem(event)
  }
  moveFinger(to: Vector2): void {
    const event = new InputEventScreenDrag()
    event.position = to
    event.relative = new Vector2(Number(to.x) - Number(this.fingerAt.x), Number(to.y) - Number(this.fingerAt.y))
    this.fingerAt = to
    this.fromSystem(event)
  }
  tap(at: Vector2): void {
    this.finger(at, true)
    this.finger(at, false)
  }

  gamepad(button: number): void {
    for (const pressed of [true, false]) this.player.send(gamepadEvent(button, pressed))
  }
}

export function gamepadEvent(button: number, pressed: boolean): InputEventJoypadButton {
  const event = new InputEventJoypadButton()
  event.button_index = button
  event.pressed = pressed
  return event
}

export function withDesk(
  render: Render,
  work: (desk: Desk) => Promise<void>,
  options?: HtmlPluginOptions,
): () => Promise<void> {
  return async () => {
    // Without a display the window has 64 × 64 pixels.
    root().size = new Vector2i(960, 640)
    await frames(2)
    const desk = new Desk(render, options)
    try {
      await frames(2)
      await work(desk)
    } finally {
      desk.close()
      await frames(2)
    }
  }
}
