// A room with a camera, a game that listens and the events of a mouse, a keyboard and fingers.
import type { Screen3D } from '@vue-godot/browser/screen-3d'
import {
  Camera3D,
  Engine,
  GDScript,
  InputEventKey,
  InputEventMouseButton,
  InputEventMouseMotion,
  InputEventScreenDrag,
  InputEventScreenTouch,
  Node,
  Node3D,
  RenderingServer,
  SceneTree,
  Vector2,
  Vector2i,
  Vector3,
  type InputEvent,
  type Window,
} from 'godot'

export function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

export function equal(actual: unknown, expected: unknown, message: string): void {
  const [a, b] = [JSON.stringify(actual), JSON.stringify(expected)]
  if (a !== b) throw new Error(`${message}: ${a} instead of ${b}`)
}

export function near(actual: number, expected: number, message: string, by = 0.6): void {
  if (!(Math.abs(actual - expected) <= by)) {
    throw new Error(`${message}: ${actual} instead of ${expected}`)
  }
}

export function tree(): SceneTree {
  const loop: unknown = Engine.get_main_loop()
  assert(loop instanceof SceneTree, 'no scene tree')
  return loop
}
export const root = (): Window => tree().root as Window

export function frames(count = 1): Promise<void> {
  return new Promise((resolve) => {
    let left = count
    const next = (): void => {
      if (left-- <= 0) resolve()
      else requestAnimationFrame(next)
    }
    requestAnimationFrame(next)
  })
}

/** What Godot does before each frame that it draws. Without a display it does not. */
export function drawFrame(): void {
  RenderingServer.frame_pre_draw.emit()
}

export function nodeWithScript(source: string): Node {
  const script = new GDScript()
  script.source_code = source
  assert(Number(script.reload()) === 0, 'a script of the test does not compile')
  const node = new Node()
  node.set_script(script)
  return node
}

const GAME = `extends Node
var seen: Array[String] = []
func _unhandled_input(event: InputEvent) -> void:
	if event is InputEventKey:
		seen.append(("+" if event.pressed else "-") + OS.get_keycode_string(event.keycode))
	elif event is InputEventMouseButton:
		seen.append("%sbutton%d" % ["+" if event.pressed else "-", event.button_index])
	elif event is InputEventScreenTouch:
		seen.append("%stouch%d" % ["+" if event.pressed else "-", event.index])
	elif event is InputEventMouseMotion:
		seen.append("move")
func take() -> String:
	var all := " ".join(seen)
	seen.clear()
	return all
`

/** One room for each test. `close()` frees all of it. */
export class Room {
  readonly node = new Node3D()
  readonly camera = new Camera3D()
  private readonly game = nodeWithScript(GAME)
  private readonly screens: Screen3D[] = []
  private mask = 0

  constructor() {
    // Without a display the window has 64 × 64 pixels.
    root().size = new Vector2i(960, 640)
    this.node.add_child(this.camera)
    this.node.add_child(this.game)
    root().add_child(this.node)
    this.camera.position = new Vector3(0, 0, 2)
    this.camera.make_current()
  }

  add<Item extends Screen3D>(screen: Item, x = 0, y = 0, z = 0): Item {
    screen.node.position = new Vector3(x, y, z)
    this.node.add_child(screen.node)
    this.screens.push(screen)
    return screen
  }

  async close(): Promise<void> {
    for (const screen of this.screens) screen.dispose()
    this.node.queue_free()
    await frames(2)
  }

  /** What reached the game since the last call. */
  gameSaw(): string {
    return String(this.game.call('take'))
  }

  /** Where a point of a screen is in the window. */
  spot(screen: Screen3D, x: number, y: number): Vector2 {
    const place = screen.toWorld(x, y)
    assert(place, `the screen does not show ${x}, ${y}`)
    return this.camera.unproject_position(place)
  }

  send(event: InputEvent): void {
    root().push_input(event)
  }

  move(at: Vector2): void {
    const event = new InputEventMouseMotion()
    event.position = at
    event.global_position = at
    event.button_mask = this.mask
    this.send(event)
  }
  button(at: Vector2, pressed: boolean, button = 1): void {
    const event = new InputEventMouseButton()
    event.position = at
    event.global_position = at
    event.button_index = button
    event.pressed = pressed
    const bit = 1 << (button - 1)
    if (button < 4) this.mask = pressed ? this.mask | bit : this.mask & ~bit
    event.button_mask = this.mask
    this.send(event)
  }
  click(at: Vector2, button = 1): void {
    this.move(at)
    this.button(at, true, button)
    this.button(at, false, button)
  }
  touch(index: number, at: Vector2, pressed: boolean): void {
    const event = new InputEventScreenTouch()
    event.index = index
    event.position = at
    event.pressed = pressed
    this.send(event)
  }
  dragTouch(index: number, at: Vector2): void {
    const event = new InputEventScreenDrag()
    event.index = index
    event.position = at
    this.send(event)
  }
  key(keycode: number, pressed: boolean, { echo = false } = {}): void {
    const event = new InputEventKey()
    event.keycode = keycode
    event.physical_keycode = keycode
    event.pressed = pressed
    event.echo = echo
    if (pressed && keycode >= 32 && keycode < 127) {
      event.unicode = String.fromCharCode(keycode).toLowerCase().charCodeAt(0)
    }
    this.send(event)
  }
  type(keycode: number): void {
    this.key(keycode, true)
    this.key(keycode, false)
  }
}
