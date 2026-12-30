/**
 * The events of the system reach the root window while the app listens to them and after it stopped: the window can close, and
 * controls get the hover. `scripts/smoke-window-events.mjs` runs this on Linux, where another program moves the pointer
 * and asks the window to close.
 */
import { onAppLifecycleEvent, onAppStateChange } from '@vue-godot/device/system'
import { Button, Control, DisplayServer, Engine, OS, SceneTree, Vector2i, Window } from 'godot'
import { check, equal } from '../../../browser/test/runtime/shared-cases.mjs'
import { createSuite } from '../../../browser/test/runtime/suite-runner'

const WAIT_MS = 10_000

const loop: unknown = Engine.get_main_loop()
if (!(loop instanceof SceneTree)) throw new Error('No SceneTree')
const tree = loop
const root = tree.root as Window
const button = new Button()

/** What the window node itself got, next to what the app got. */
const node = { entered: 0, exited: 0, closed: 0 }
root.mouse_entered.connect(() => void node.entered++)
root.mouse_exited.connect(() => void node.exited++)
root.close_requested.connect(() => void node.closed++)

const frame = () => new Promise<void>((resolve) => tree.process_frame.connect(() => resolve(), 4 /* one shot */))

async function until(what: string, holds: () => boolean): Promise<void> {
  const end = Date.now() + WAIT_MS
  while (!holds()) {
    check(Date.now() < end, `waited for: ${what}`)
    await frame()
  }
}

function act(...action: (string | number)[]): void {
  const window = DisplayServer.window_get_native_handle(DisplayServer.HandleType.WINDOW_HANDLE)
  const code = OS.execute('python3', [OS.get_environment('VG_WINDOW_EVENTS'), window, ...action].map(String))
  equal(code, 0, 'the exit code of window-events.py')
}
/** Moves the pointer to a place that is so far from the corner of the window, to the right and down. */
const move = (distance: number) => act('move', Number(root.position.x) + distance, Number(root.position.y) + distance)

/** The pointer goes over the window, and the close button is pressed. */
async function useWindow(): Promise<void> {
  Object.assign(node, { entered: 0, exited: 0, closed: 0 })
  move(50)
  await until('the pointer enters the window', () => node.entered === 1)
  await until('the button gets the hover', () => button.is_hovered())
  move(-50)
  await until('the pointer leaves the window', () => node.exited === 1)
  equal(button.is_hovered(), false, 'hover after the pointer left')
  act('close')
  await until('the close request', () => node.closed === 1)
}

export default createSuite(() => [
  [
    'a window that no one listens to',
    async () => {
      // The root takes no children while it starts.
      await frame()
      equal(tree.auto_accept_quit, true, 'Godot ends the app at a close request')
      tree.auto_accept_quit = false
      root.position = new Vector2i(200, 200)
      root.add_child(button)
      button.set_anchors_and_offsets_preset(Control.LayoutPreset.PRESET_FULL_RECT)
      move(-50)
      for (let i = 0; i < 30; i++) await frame()
      await useWindow()
    },
  ],
  [
    'the app and the window node get the events, and the node still gets them later',
    async () => {
      const events: string[] = []
      const lifecycle = onAppLifecycleEvent(({ type }) => events.push(type))
      const appState = onAppStateChange(() => undefined)
      await useWindow()
      const got = ['mouse-enter', 'mouse-exit', 'quit-request']
      equal(events.join(), got.join(), 'the events of the app')
      equal(tree.auto_accept_quit, false, 'auto_accept_quit stays as the app set it')

      lifecycle?.disconnect()
      appState?.disconnect()
      await useWindow()
      equal(events.join(), got.join(), 'events after disconnect()')
    },
  ],
  [
    'a window that Godot draws inside does not take the focus of the app',
    async () => {
      root.grab_focus()
      await until('the focus of the system', () => DisplayServer.window_is_focused())
      const states: string[] = []
      let lost = 0
      root.focus_exited.connect(() => void lost++)
      const appState = onAppStateChange(({ state }) => states.push(state))
      const inside = new Window()
      root.add_child(inside)
      inside.grab_focus()
      await until('the node loses its focus', () => lost === 1)
      check(inside.is_embedded(), 'the window is inside')
      inside.queue_free()
      await until('the node has its focus again', () => root.has_focus())
      equal(states, [], 'states of the app')
      appState?.disconnect()
    },
  ],
])
