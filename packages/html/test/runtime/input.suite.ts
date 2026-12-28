// What a person does with a mouse, a finger, a keyboard and a gamepad on the components, with the events of Godot.
import {
  A,
  createHtmlStyleSheet,
  Form,
  Input as HtmlInput,
  Overlay,
  Pressable,
} from '@vue-godot/html'
import { h, ref } from '@vue/runtime-core'
import {
  Control,
  HSlider,
  Input,
  InputEventJoypadButton,
  InputEventScreenTouch,
  InputMap,
  JoyButton,
  Key,
  MouseButton,
  Vector2,
  Vector2i,
} from 'godot'
import {
  assert,
  equal,
  frames,
  near,
  root,
} from '../../../browser/test/runtime/screen-3d-world'
import { createSuite, type RuntimeCase } from '../../../browser/test/runtime/suite-runner'
import { MountedApp } from './mounted-app'

const { KEY_A, KEY_ENTER, KEY_ESCAPE, KEY_RIGHT, KEY_SPACE } = Key
const { JOY_BUTTON_A, JOY_BUTTON_DPAD_UP } = JoyButton
const { MOUSE_BUTTON_MIDDLE, MOUSE_BUTTON_RIGHT, MOUSE_BUTTON_WHEEL_DOWN } = MouseButton
const SIZE = { width: 200, height: 100 }
const INSIDE = new Vector2(100, 50)
const OUTSIDE = new Vector2(500, 400)

/** An app with one component, and the names of the events that it has emitted. */
class Desk extends MountedApp {
  private seen: string[] = []

  constructor(render: (on: (name: string) => () => void) => ReturnType<typeof h>) {
    super(
      () => render((name) => () => this.seen.push(name)),
      {
        // Only a component that tells its state gets these.
        stylesheets: [
          createHtmlStyleSheet(`
            .link:hover, .form:hover { opacity: 0.5; }
            .link:focus, .form:focus { opacity: 0.25; }
            .button:active { opacity: 0.125; }
            .button:hover { color: #ff0000; }
          `),
        ],
      },
    )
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
  finger(at: Vector2, pressed: boolean, canceled = false): void {
    const event = new InputEventScreenTouch()
    event.position = at
    event.pressed = pressed
    event.canceled = canceled
    Input.parse_input_event(event)
    Input.flush_buffered_events()
  }
  tap(at: Vector2): void {
    this.finger(at, true)
    this.finger(at, false)
  }

  gamepad(button: number): void {
    for (const pressed of [true, false]) this.player.send(gamepadEvent(button, pressed))
  }
}

function gamepadEvent(button: number, pressed: boolean): InputEventJoypadButton {
  const event = new InputEventJoypadButton()
  event.button_index = button
  event.pressed = pressed
  return event
}

/** `ui_accept` has only keys at first. A project adds the button of its gamepad, also for the buttons of Godot. */
async function withGamepad(work: () => Promise<void>): Promise<void> {
  const button = gamepadEvent(JOY_BUTTON_A, true)
  InputMap.action_add_event('ui_accept', button)
  try {
    await work()
  } finally {
    InputMap.action_erase_event('ui_accept', button)
  }
}

type Render = ConstructorParameters<typeof Desk>[0]

function withDesk(render: Render, work: (desk: Desk) => Promise<void>): () => Promise<void> {
  return async () => {
    // Without a display the window has 64 × 64 pixels.
    root().size = new Vector2i(960, 640)
    await frames(2)
    const desk = new Desk(render)
    try {
      await frames(2)
      await work(desk)
    } finally {
      desk.close()
      await frames(2)
    }
  }
}

/** What is no press in a browser: a move, the other buttons, the wheel and a key that is no Enter and no Space. */
function doOtherThings(desk: Desk): void {
  const { player } = desk
  player.move(INSIDE)
  player.move(new Vector2(101, 51))
  for (const button of [MOUSE_BUTTON_RIGHT, MOUSE_BUTTON_MIDDLE, MOUSE_BUTTON_WHEEL_DOWN]) {
    player.click(INSIDE, button)
  }
  player.type(KEY_A)
  desk.gamepad(JOY_BUTTON_DPAD_UP)
}

const overlay: Render = (on) =>
  h(Overlay, {
    closeOnClick: true,
    style: SIZE,
    onClick: on('click'),
    onBackdropClick: on('backdrop'),
    'onUpdate:modelValue': on('close'),
  })

const pressable: Render = (on) =>
  h(Pressable, {
    style: SIZE,
    onPress: on('press'),
    onPressIn: on('in'),
    onPressOut: on('out'),
  })

const form: Render = (on) =>
  h(Form, {
    class: 'form',
    resetOnCancel: true,
    style: SIZE,
    onSubmit: on('submit'),
    onReset: on('reset'),
  })

const cases: readonly RuntimeCase[] = [
  [
    '<Overlay>: a move, the wheel, the other buttons and keys are no click',
    withDesk(overlay, async (desk) => {
      doOtherThings(desk)
      desk.player.type(KEY_ENTER)
      equal(await desk.take(), '', 'the events')
    }),
  ],
  [
    '<Overlay>: one click for a press of the main button',
    withDesk(overlay, async (desk) => {
      desk.player.button(INSIDE, true)
      equal(await desk.take(), 'click backdrop close', 'the events of the press')
      desk.player.button(INSIDE, false)
      equal(await desk.take(), '', 'the events of the release')
    }),
  ],
  [
    '<Overlay>: one click for a tap',
    withDesk(overlay, async (desk) => {
      desk.tap(INSIDE)
      equal(await desk.take(), 'click backdrop close', 'the events')
    }),
  ],
  [
    '<Form>: Enter, Space and a gamepad submit',
    withDesk(form, async (desk) => {
      desk.control.grab_focus()
      desk.player.type(KEY_ENTER)
      equal(await desk.take(), 'submit', 'the events of Enter')
      desk.player.type(KEY_SPACE)
      equal(await desk.take(), 'submit', 'the events of Space')
      await withGamepad(async () => {
        desk.gamepad(JOY_BUTTON_A)
        equal(await desk.take(), 'submit', 'the events of the gamepad')
      })
    }),
  ],
  [
    '<Form>: a key that is held submits once',
    withDesk(form, async (desk) => {
      desk.control.grab_focus()
      desk.player.key(KEY_ENTER, true)
      desk.player.key(KEY_ENTER, true, { echo: true })
      desk.player.key(KEY_ENTER, false)
      equal(await desk.take(), 'submit', 'the events')
    }),
  ],
  [
    '<Form>: Escape resets',
    withDesk(form, async (desk) => {
      desk.control.grab_focus()
      desk.player.type(KEY_ESCAPE)
      equal(await desk.take(), 'reset', 'the events')
    }),
  ],
  [
    '<Pressable>: a move, the wheel, the other buttons and keys do not press',
    withDesk(pressable, async (desk) => {
      desk.control.grab_focus()
      doOtherThings(desk)
      equal(await desk.take(), '', 'the events')
    }),
  ],
  [
    '<Pressable>: another button or key does not end a press',
    withDesk(pressable, async (desk) => {
      desk.player.move(INSIDE)
      desk.player.button(INSIDE, true)
      desk.player.click(INSIDE, MOUSE_BUTTON_RIGHT)
      desk.player.type(KEY_A)
      equal(await desk.take(), 'in', 'the events while the main button is down')
      desk.player.button(INSIDE, false)
      equal(await desk.take(), 'out press', 'the events of the release')
    }),
  ],
  [
    '<Pressable>: the main button, a tap, Enter, Space and a gamepad press once',
    withDesk(pressable, async (desk) => {
      desk.player.click(INSIDE)
      equal(await desk.take(), 'in out press', 'the events of the mouse')
      desk.tap(INSIDE)
      equal(await desk.take(), 'in out press', 'the events of the finger')
      desk.control.grab_focus()
      for (const key of [KEY_ENTER, KEY_SPACE]) {
        desk.player.key(key, true)
        desk.player.key(key, true, { echo: true })
        desk.player.key(key, false)
        equal(await desk.take(), 'in out press', `the events of the key ${key}`)
      }
      await withGamepad(async () => {
        desk.gamepad(JOY_BUTTON_A)
        equal(await desk.take(), 'in out press', 'the events of the gamepad')
      })
    }),
  ],
  [
    '<Pressable>: no press when the system takes the finger away',
    withDesk(pressable, async (desk) => {
      desk.finger(INSIDE, true)
      desk.finger(INSIDE, false, true)
      equal(await desk.take(), 'in out', 'the events')
    }),
  ],
  [
    '<Pressable>: no press when the mouse leaves it before the release',
    withDesk(pressable, async (desk) => {
      desk.player.move(INSIDE)
      desk.player.button(INSIDE, true)
      desk.player.move(OUTSIDE)
      desk.player.button(OUTSIDE, false)
      equal(await desk.take(), 'in out', 'the events')
    }),
  ],
  [
    '<Input type="range">: a disabled one does not move',
    async () => {
      const disabled = ref(true)
      const slider: Render = (on) =>
        h(HtmlInput, {
          type: 'range',
          modelValue: 20,
          min: 0,
          max: 100,
          disabled: disabled.value,
          style: SIZE,
          'onUpdate:modelValue': on('update'),
        })
      await withDesk(slider, async (desk) => {
        const { control } = desk
        assert(control instanceof HSlider, 'no HSlider')
        desk.player.click(new Vector2(150, 50))
        control.grab_focus()
        desk.player.type(KEY_RIGHT)
        equal(await desk.take(), '', 'the events of a disabled one')
        equal(Number(control.value), 20, 'the value of a disabled one')
        disabled.value = false
        await frames(2)
        desk.player.click(new Vector2(150, 50))
        assert((await desk.take()).startsWith('update'), 'an enabled one does not move')
        assert(Number(control.value) > 60, `an enabled one is at ${control.value}`)
      })()
    },
  ],
]

/** `:hover`, `:focus` and `:active` in a style sheet. */
function opacity(desk: Desk, expected: number, when: string): void {
  near(Number(desk.control.modulate.a), expected, `the opacity ${when}`, 0.01)
}

const states = (render: Render): (() => Promise<void>) =>
  withDesk(render, async (desk) => {
    opacity(desk, 1, 'at first')
    desk.player.move(INSIDE)
    await frames(2)
    opacity(desk, 0.5, 'below the mouse')
    desk.player.move(OUTSIDE)
    await frames(2)
    opacity(desk, 1, 'after the mouse')
    desk.control.grab_focus()
    await frames(2)
    opacity(desk, 0.25, 'with the focus')
    desk.control.release_focus()
    await frames(2)
    opacity(desk, 1, 'after the focus')
  })

const link =
  (props: Record<string, unknown>): Render =>
  (on) =>
    h(A, { style: SIZE, onClick: on('click'), ...props }, () => 'Link')

export default createSuite(() => [
  ...cases,
  [
    '<A>: it takes the focus, and Enter clicks it',
    withDesk(link({ autoFocus: true }), async (desk) => {
      equal(desk.control.has_focus(), true, 'the focus')
      desk.player.type(KEY_ENTER)
      equal(await desk.take(), 'click', 'the events of Enter')
    }),
  ],
  ['<A>: rules with :hover and :focus', states(link({ class: 'link' }))],
  ['<Form>: rules with :hover and :focus', states(form)],
  [
    '<A>: rules with :active, and the color of :hover',
    withDesk(link({ class: 'button' }), async (desk) => {
      // What a LinkButton takes for its text below the mouse.
      equal(desk.control.get_theme_color('font_hover_color').to_html(), 'ff0000ff', 'the color')
      desk.player.move(INSIDE)
      desk.player.button(INSIDE, true)
      await frames(2)
      opacity(desk, 0.125, 'below the main button')
      desk.player.button(INSIDE, false)
      await frames(2)
      opacity(desk, 1, 'after the release')
    }),
  ],
])
