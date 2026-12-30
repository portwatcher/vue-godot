/**
 * Where the title bar of a window is, in a real Godot: `scripts/smoke-title-bar.mjs` runs this. Each window here is taller
 * than the screen, or its content starts in the top left corner. A headless Godot has no title bars, and then a window has
 * to be exactly where the app asked for it.
 */
import { createMemoryWindowStateStore, getMainDesktopWindow, listScreens, openDesktopWindow } from '@vue-godot/desktop'
import type { DesktopWindow, DesktopWindowOptions } from '@vue-godot/desktop'
import { DisplayServer, Engine, SceneTree, Vector2i, Window } from 'godot'
import { check, equal } from '../../../browser/test/runtime/shared-cases.mjs'
import { createSuite } from '../../../browser/test/runtime/suite-runner'

const loop: unknown = Engine.get_main_loop()
if (!(loop instanceof SceneTree)) throw new Error('No SceneTree')
const tree = loop
const root = tree.root as Window
root.gui_embed_subwindows = false

const system = String(DisplayServer.get_name())
const hasTitleBars = system !== 'headless'
const [screen] = listScreens()
const { scale } = screen
/** Read each time: it changes while the app runs, see the first case. */
const usableArea = () => listScreens()[0].usable
const TALL = { width: 400, height: screen.bounds.height / scale + 200 }
const SMALL = { width: 400, height: 300 }

const frame = () => new Promise<void>((resolve) => tree.process_frame.connect(() => resolve(), 4 /* one shot */))

/** The system can move a window after the call that made it. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await frame()
}

/** A full Dock gets smaller when the icon of this app comes, so the usable area grows. Resolves when it stays the same. */
async function usableAreaStays(): Promise<string> {
  const first = JSON.stringify(screen.usable)
  let last = first
  const start = Date.now()
  for (let since = start; Date.now() - since < 1500; await frame()) {
    const now = JSON.stringify(usableArea())
    if (now === last) continue
    check(Date.now() - start < 15_000, `the usable area does not stay the same: ${now}`)
    last = now
    since = Date.now()
  }
  return first === last ? `usable ${last}` : `usable ${first} at the start, then ${last}`
}

/** The edges in pixels: of the usable area, of the content and with the title bar and the borders. */
function measure({ id }: DesktopWindow) {
  const edges = (position: Vector2i, size: Vector2i) => {
    const [left, top] = [Number(position.x), Number(position.y)]
    return { left, top, right: left + Number(size.x), bottom: top + Number(size.y) }
  }
  return {
    content: edges(DisplayServer.window_get_position(id), DisplayServer.window_get_size(id)),
    whole: edges(DisplayServer.window_get_position_with_decorations(id), DisplayServer.window_get_size_with_decorations(id)),
  }
}

/** The title bar can be taken, and the content ends on the screen. Resolves to the numbers for the log. */
async function checkOnScreen(window: DesktopWindow): Promise<string> {
  await settle()
  const { content, whole } = measure(window)
  const usable = usableArea()
  const text = `usable ${JSON.stringify(usable)}, content ${JSON.stringify(content)}, with borders ${JSON.stringify(whole)}`
  equal(whole.top < content.top, hasTitleBars, `there is a title bar: ${text},`)
  check(whole.top >= usable.y, `the title bar is above the screen: ${text}`)
  check(content.bottom <= usable.y + usable.height, `the content ends below the screen: ${text}`)
  check(content.left >= usable.x && content.right <= usable.x + usable.width, `the content is beside the screen: ${text}`)
  return text
}

/** Opens a window, looks at it and closes it. */
async function withWindow<T>(options: DesktopWindowOptions, run: (window: DesktopWindow) => Promise<T>): Promise<T> {
  const window = openDesktopWindow(options)
  try {
    return await run(window)
  } finally {
    window.dispose()
    window.node.queue_free()
    await settle()
  }
}

export default createSuite(() => [
  ['the display', async () => `${system}, ${scale} pixels a point, ${await usableAreaStays()}`],
  [
    'the main window is taller than the screen',
    async () => {
      // The root takes no children while it starts.
      await settle()
      return checkOnScreen(getMainDesktopWindow({ size: TALL, position: 'center' }))
    },
  ],
  [
    'this check sees a title bar above the screen',
    async () => {
      const main = getMainDesktopWindow()
      const usable = usableArea()
      main.node.size = new Vector2i(400, 300)
      main.node.position = new Vector2i(usable.x, usable.y)
      await settle()
      const { whole } = measure(main)
      // macOS does not let it go there.
      if (system === 'Windows') check(whole.top < usable.y, `the title bar is at ${whole.top}`)
      return `at ${whole.top}, and the usable area starts at ${usable.y}`
    },
  ],
  [
    'the main window grows to the top',
    () => {
      const main = getMainDesktopWindow()
      main.setFrame({ x: 20, y: 100, ...SMALL })
      main.resize(TALL, { anchor: 'bottom' })
      return checkOnScreen(main)
    },
  ],
  ['another window is taller than the screen', () => withWindow({ size: TALL, position: 'top-left' }, checkOnScreen)],
  ['another window opens in the corner', () => withWindow({ size: SMALL, position: 'top-left' }, checkOnScreen)],
  [
    'a window without borders has the whole height',
    () =>
      withWindow({ size: TALL, position: 'top-left', borderless: true }, async (window) => {
        await settle()
        equal(window.getFrame(), { screen: screen.index, x: 0, y: 0, width: TALL.width, height: usableArea().height / scale })
      }),
  ],
  [
    'a remembered window comes back at the same place, with the size of the user',
    async () => {
      const rememberStore = createMemoryWindowStateStore()
      const options = { size: SMALL, position: 'top-left', remember: 'main', rememberStore } as const
      const wanted = { screen: screen.index, x: 60, y: 80, width: 460, height: 320 }
      await withWindow(options, async (window) => {
        await settle()
        window.setFrame(wanted)
        await settle()
        equal(window.getFrame(), wanted)
      })
      equal(rememberStore.load('main')?.width, wanted.width)
      for (let start = 0; start < 3; start++) {
        await withWindow(options, async (window) => {
          await settle()
          equal(window.getFrame(), wanted, `start ${start}`)
        })
      }
    },
  ],
])
