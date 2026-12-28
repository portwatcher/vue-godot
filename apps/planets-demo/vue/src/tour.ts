import { type Control, type HSlider, InputEventMouseButton, InputEventMouseMotion, type Node, MouseButton, MouseButtonMask, Panel, StyleBoxFlat, Color, Vector2 } from 'godot'
import { onFrame } from './frames'

// Uses the app as a hand would, with real input events, at the same seconds on every system.
// The picture in the root README comes from it: see the README of this app.
type Step = { at: number; press: string } | { at: number; slideTo: number; seconds: number }
const steps: Step[] = [
  { at: 1, press: 'Mars' },
  { at: 2.5, slideTo: 0.75, seconds: 1 },
  { at: 4.2, press: 'Saturn' },
  { at: 5.7, press: 'Trip' },
  { at: 6.6, press: 'Skin' },
  { at: 7.8, press: 'Jupiter' },
  { at: 9.3, press: 'Skin' },
  { at: 10, press: 'Earth' },
]
const HOLD = 0.16
const FINGER = 44

function find(root: Node, name: string): Control {
  const node = root.find_child(name, true, false)
  if (!node) throw new Error(`The tour finds no ${name}`)
  return node as Control
}

export const findSlider = (root: Node): HSlider => root.find_children('*', 'HSlider', true, false).get(0) as HSlider

export function startTour(root: Node): void {
  const viewport = root.get_viewport()
  const finger = createFinger()
  root.add_child(finger)

  const move = (at: Vector2, pressed: boolean): void => {
    const event = new InputEventMouseMotion()
    event.position = at
    event.global_position = at
    event.button_mask = (pressed ? MouseButtonMask.MOUSE_BUTTON_MASK_LEFT : 0) as MouseButtonMask
    viewport.push_input(event, true)
    finger.position = new Vector2(at.x - FINGER / 2, at.y - FINGER / 2)
  }
  const press = (at: Vector2, pressed: boolean): void => {
    move(at, !pressed)
    const event = new InputEventMouseButton()
    event.button_index = MouseButton.MOUSE_BUTTON_LEFT
    event.button_mask = (pressed ? MouseButtonMask.MOUSE_BUTTON_MASK_LEFT : 0) as MouseButtonMask
    event.pressed = pressed
    event.position = at
    event.global_position = at
    viewport.push_input(event, true)
    finger.visible = pressed
    // Nothing stays in the state of a hover, as on a phone.
    if (!pressed) move(new Vector2(-FINGER, -FINGER), false)
  }

  const actions = steps.flatMap((step) => {
    if ('press' in step) {
      const at = (): Vector2 => find(root, step.press).get_global_rect().get_center()
      return [
        { at: step.at, run: () => press(at(), true) },
        { at: step.at + HOLD, run: () => press(at(), false) },
      ]
    }
    let from = 0
    const on = (part: number): Vector2 => {
      const rect = findSlider(root).get_global_rect()
      return new Vector2(rect.position.x + rect.size.x * part, rect.get_center().y)
    }
    const moves = Array.from({ length: 40 }, (_, index) => {
      const part = (index + 1) / 40
      const eased = part * part * (3 - 2 * part)
      return { at: step.at + HOLD + part * step.seconds, run: () => move(on(from + (step.slideTo - from) * eased), true) }
    })
    return [
      {
        at: step.at,
        run: () => {
          const slider = findSlider(root)
          from = (slider.value - slider.min_value) / (slider.max_value - slider.min_value)
          press(on(from), true)
        },
      },
      ...moves,
      { at: step.at + step.seconds + HOLD * 2, run: () => press(on(step.slideTo), false) },
    ]
  })

  let time = 0
  const stop = onFrame((delta) => {
    time += delta
    while (actions.length && actions[0].at <= time) actions.shift()?.run()
    if (!actions.length) stop()
  })
}

/** Shows where the finger is. */
function createFinger(): Panel {
  const look = new StyleBoxFlat()
  look.bg_color = Color.html('#ffffff66')
  look.border_color = Color.html('#131a3366')
  look.set_border_width_all(2)
  look.set_corner_radius_all(FINGER / 2)
  const finger = new Panel()
  finger.add_theme_stylebox_override('panel', look)
  finger.size = new Vector2(FINGER, FINGER)
  finger.mouse_filter = 2
  finger.visible = false
  return finger
}
