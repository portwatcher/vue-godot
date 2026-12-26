// Pages of the DOM on meshes in a 3D scene, with the real engine and real input. `scripts/screens.mjs` runs it.
// The input that both kinds of screens share has its own suite in packages/browser.
import '../../bench/browser'
import { document } from '../../src/install'
import {
  Button,
  DisplayServer,
  Image,
  ImageTexture,
  InputEventPanGesture,
  Key,
  Node3D,
  OS,
  Performance,
  type Rect2i,
  Vector2,
  type Vector2i,
  Vector3,
} from 'godot'
import { createApp, h, nextTick, reactive, ref, Teleport, vModelSelect, vModelText, withDirectives } from 'vue'
import { type HotComponent, hotUpdates } from '../../../browser/test/runtime/hot-updates'
import { assert, drawFrame, equal, frames, gone, idsOf, inputListener, inputNode, near, root } from '../../../browser/test/runtime/screen-3d-world'
import { createSuite, type RuntimeCase } from '../../../browser/test/runtime/suite-runner'
import { PageScreen3D } from '../../src/godot/page-screen-3d'
import type { Document, HTMLDialogElement, HTMLElement, HTMLInputElement, HTMLVideoElement, PointerEvent } from '../../src/index'
import type { PlayingStream } from '../../src/platform'
import { createWindowApp, useWindow } from '../../src/vue'
import { clear, find, PageRoom, prepare, type Render, until } from './page-room'

/** The lists, menus and texts that the DOM shows above the page. */
const overlays = (page: Document): HTMLElement[] => [...page._bridge.overlays].map((overlay) => overlay.root)
const color = (page: PageScreen3D, selector: string): string =>
  page.document.defaultView.getComputedStyle(find(page, selector)).getPropertyValue('background-color')
/** The wall next to the screen. */
function beside(room: PageRoom, page: PageScreen3D): Vector2 {
  const { x, y } = room.spot(page.screen, 0, 200)
  return new Vector2(x - 20, y)
}

const inRoom =
  (run: (room: PageRoom) => unknown): RuntimeCase[1] =>
  async () => {
    // Godot is busy with the tree while the suite begins.
    await frames(1)
    const room = new PageRoom()
    await frames(1)
    try {
      return await run(room)
    } finally {
      await room.close()
    }
  }

/** Without a display there is no input method and no keyboard. */
function replaceMethods(object: object, methods: Record<string, unknown>): () => void {
  for (const [name, value] of Object.entries(methods)) Object.defineProperty(object, name, { configurable: true, value })
  return () => {
    for (const name of Object.keys(methods)) Reflect.deleteProperty(object, name)
  }
}

/** Frames in which the picture was drawn. */
async function drawn(page: PageScreen3D, count: number, each: () => void = () => {}): Promise<number> {
  const before = page.screen.drawCount
  for (let frame = 0; frame < count; frame++) {
    each()
    await frames(1)
    drawFrame()
  }
  return page.screen.drawCount - before
}

const form = () => {
  const state = reactive({ clicks: 0, name: '', city: 'rome', log: [] as string[] })
  const render: Render = () =>
    h('main', { class: 'page' }, [
      h('button', { class: 'button', onClick: () => state.clicks++ }, `Clicked ${state.clicks}`),
      withDirectives(h('input', { class: 'field', title: 'Your name', 'onUpdate:modelValue': (value: string) => (state.name = value) }), [[vModelText, state.name]]),
      withDirectives(
        h('select', { class: 'choice', 'onUpdate:modelValue': (value: string) => (state.city = value) }, [
          h('option', { value: 'rome' }, 'Rome'),
          h('option', { value: 'oslo' }, 'Oslo'),
        ]),
        [[vModelSelect, state.city]],
      ),
      h('div', { class: 'list' }, Array.from({ length: 40 }, (_, row) => h('div', { class: 'row' }, `Row ${row}`))),
    ])
  return { state, render }
}

export default createSuite(() => [
  [
    'a click, a hover, a text, a wheel and a choice reach the page',
    inRoom(async (room) => {
      const { state, render } = form()
      const seen: string[] = []
      const page = await room.show(render, {
        onKeyboard: (active) => seen.push(active ? 'keys' : 'no keys'),
        onPointerEnter: () => seen.push('enter'),
        onPointerLeave: () => seen.push('leave'),
      })
      room.move(room.over(page, find(page, '.button')))
      await frames(2)
      equal(color(page, '.button'), 'rgb(0, 170, 0)', ':hover')
      await room.press(page, '.button')
      equal([state.clicks, find(page, '.button').textContent], [1, 'Clicked 1'], 'the click')
      equal(color(page, '.button'), 'rgb(0, 170, 0)', ':hover after the click')
      room.gameSaw()

      await room.press(page, '.field')
      equal(color(page, '.button'), 'rgb(221, 221, 221)', 'no :hover any more')
      await room.write('ada')
      equal([state.name, page.document.activeElement?.localName], ['ada', 'input'], 'the text')
      equal(room.gameSaw(), 'move', 'the game')

      const list = find(page, '.list')
      const at = room.over(page, list)
      room.move(at)
      room.button(at, true, 5)
      room.button(at, false, 5)
      await frames(30)
      assert(list.scrollTop > 10, `the list is at ${list.scrollTop}`)
      equal(page.document.documentElement.scrollTop, 0, 'the page')

      await room.press(page, '.choice')
      const [open] = overlays(page.document)
      assert(open, 'the list is not open')
      equal([overlays(document).length, Number(root().get_embedded_subwindows().size())], [0, 0], 'in the main window')
      const options = [...open.querySelectorAll('[role=option]')] as HTMLElement[]
      room.click(room.over(page, options[1]))
      await frames(3)
      equal([state.city, overlays(page.document).length], ['oslo', 0], 'the choice')
      room.move(beside(room, page))
      equal(seen, ['enter', 'keys', 'no keys', 'leave'], 'the events')
    }),
  ],
  [
    'the keys go to the page while the user types, and back to the game',
    inRoom(async (room) => {
      const { state, render } = form()
      const page = await room.show(render)
      room.type(Key.KEY_W)
      equal(room.gameSaw(), '+W -W', 'before')
      await room.press(page, '.button')
      room.gameSaw()
      room.type(Key.KEY_SPACE)
      await frames(2)
      equal([room.gameSaw(), state.clicks], ['+Space -Space', 1], 'after a click on a button')

      await room.press(page, '.field')
      room.gameSaw()
      await room.write('w')
      equal([room.gameSaw(), state.name, page.screen.hasKeyboard], ['', 'w', true], 'in the field')
      room.type(Key.KEY_ESCAPE)
      await room.write('s')
      equal([room.gameSaw(), state.name, page.screen.hasKeyboard], ['+S -S', 'w', false], 'after Escape')
      equal(page.document.activeElement?.localName, 'body', 'the focus after Escape')

      await room.press(page, '.field')
      room.click(beside(room, page))
      await frames(2)
      room.gameSaw()
      await room.write('a')
      equal([room.gameSaw(), state.name], ['+A -A', 'w'], 'after a press on the wall')

      await room.press(page, '.field')
      await room.write('x')
      find(page, '.field').blur()
      await frames(2)
      equal(page.screen.hasKeyboard, false, 'after blur() of the page')
      find(page, '.field').focus()
      await frames(2)
      equal(page.screen.hasKeyboard, true, 'after focus() of the page')
      page.releaseKeyboard()
      equal(page.screen.hasKeyboard, false, 'after releaseKeyboard()')
    }),
  ],
  [
    'keyboard "focus": a button has the keys too',
    inRoom(async (room) => {
      const { state, render } = form()
      const page = await room.show(render, { keyboard: 'focus' })
      await room.press(page, '.button')
      room.gameSaw()
      room.type(Key.KEY_SPACE)
      await frames(2)
      equal([room.gameSaw(), state.clicks], ['', 2], 'on the button')
      room.type(Key.KEY_ESCAPE)
      room.type(Key.KEY_SPACE)
      await frames(2)
      equal([room.gameSaw(), state.clicks], ['+Space -Space', 2], 'after Escape')
    }),
  ],
  [
    'an open list closes by Escape, a press next to it, on the wall, on the interface of the game and on another screen',
    inRoom(async (room) => {
      const first = await room.show(form().render, { width: 0.9 }, -0.5)
      const second = await room.show(form().render, { width: 0.9 }, 0.5)
      const open = (): number[] => [first, second].map(({ document }) => overlays(document).length)
      const { choice } = { choice: async () => (await room.press(first, '.choice'), equal(open(), [1, 0], 'open')) }

      await choice()
      room.gameSaw()
      room.type(Key.KEY_ESCAPE)
      await frames(2)
      equal([open(), room.gameSaw(), first.screen.hasKeyboard], [[0, 0], '', false], 'Escape')
      await choice()
      room.click(room.spot(first.screen, 700, 20))
      await frames(2)
      equal(open(), [0, 0], 'next to it')
      await choice()
      room.click(beside(room, first))
      await frames(2)
      equal(open(), [0, 0], 'on the wall')
      const hud = new Button()
      hud.size = new Vector2(40, 20)
      let presses = 0
      hud.pressed.connect(() => void presses++)
      root().add_child(hud)
      await choice()
      room.click(new Vector2(20, 10))
      await frames(2)
      equal([open(), presses, first.screen.hasKeyboard], [[0, 0], 1, false], 'on the interface of the game')
      hud.free()
      await choice()
      await room.press(second, '.field')
      equal([open(), first.screen.hasKeyboard, second.screen.hasKeyboard], [[0, 0], false, true], 'on the other screen')
      equal(first.document.querySelector('select')!.getAttribute('value'), null, 'nothing was chosen')
    }),
  ],
  [
    'the window around the screen loses the keyboard',
    inRoom(async (room) => {
      const page = await room.show(form().render)
      await room.press(page, '.choice')
      equal(overlays(page.document).length, 1, 'open')
      root().focus_exited.emit()
      root().focus_entered.emit()
      await frames(2)
      equal(overlays(page.document).length, 1, 'the window got it back at once')
      root().focus_exited.emit()
      await frames(2)
      equal(overlays(page.document).length, 0, 'the window lost it')
    }),
  ],
  [
    'a dialog, a menu and the text of a title appear on their own screen',
    inRoom(async (room) => {
      const { state, render } = form()
      const log: string[] = []
      const page = await room.show(() =>
        h('div', [render(), h(Teleport, { to: 'body' }, h('dialog', { onClose: () => log.push('close') }, [h('button', { class: 'yes button', onClick: () => log.push('yes') }, 'Yes')]))]),
      )
      await room.press(page, '.field')
      await room.write('ab')
      await room.press(page, '.field', 2)
      equal(overlays(page.document).length, 1, 'the menu of a field')
      room.type(Key.KEY_ESCAPE)
      await frames(2)
      equal(overlays(page.document).length, 0, 'the menu after Escape')
      page.releaseKeyboard()

      // Where a press was, the text comes only after the mouse was somewhere else.
      room.move(room.over(page, find(page, '.page .button')))
      await frames(2)
      room.move(room.over(page, find(page, '.field')))
      await until(() => overlays(page.document).length > 0, 'the text of the title')
      equal(overlays(page.document)[0].textContent, 'Your name', 'the text of the title')
      room.move(beside(room, page))
      await frames(3)
      equal(overlays(page.document).length, 0, 'the text after the mouse left the screen')

      const dialog = find<HTMLDialogElement>(page, 'dialog')
      dialog.showModal()
      await frames(2)
      await room.press(page, '.page .button')
      equal(state.clicks, 0, 'a click on the page below the dialog')
      await room.press(page, '.yes')
      equal(log, ['yes'], 'a click in the dialog')
      const box = dialog.getBoundingClientRect()
      near(box.x + box.width / 2, 400, 'the middle of the screen')
      room.gameSaw()
      room.type(Key.KEY_ESCAPE)
      await until(() => log.length > 1, 'the end of the dialog')
      equal([log, dialog.open, room.gameSaw()], [['yes', 'close'], false, ''], 'Escape')
      room.type(Key.KEY_W)
      equal(room.gameSaw(), '+W -W', 'after the dialog')
    }),
  ],
  [
    'an open dialog does not take the keys back from the game',
    inRoom(async (room) => {
      const page = await room.show(() => h('dialog', [h('input', { class: 'field' })]))
      const dialog = find<HTMLDialogElement>(page, 'dialog')
      room.type(Key.KEY_W)
      room.gameSaw()
      dialog.showModal()
      await frames(2)
      equal([page.document.activeElement?.localName, page.screen.hasKeyboard], ['input', true], 'the field of a new dialog')
      room.click(beside(room, page))
      await frames(3)
      room.gameSaw()
      room.type(Key.KEY_W)
      equal([dialog.open, page.screen.hasKeyboard, room.gameSaw()], [true, false, '+W -W'], 'after a press on the wall')
      await room.press(page, '.field')
      equal(page.screen.hasKeyboard, true, 'after a press in the dialog')

      const other = await room.show(() => h('input', { class: 'field' }), {}, 3)
      find(other, '.field').focus()
      equal([page.screen.hasKeyboard, other.screen.hasKeyboard], [false, true], 'after focus() of another page')
      find(page, '.field').blur()
      await frames(2)
      equal([page.screen.hasKeyboard, other.screen.hasKeyboard], [false, true], 'after blur() below the dialog')
    }),
  ],
  [
    'vw, vh, media queries and innerWidth mean the screen',
    inRoom(async (room) => {
      const { document: main } = { document }
      const before = main.defaultView.innerWidth
      const widths: number[] = []
      const View = {
        setup() {
          const view = useWindow()
          view.addEventListener('resize', () => widths.push(view.innerWidth))
          return () => h('div', [h('div', { class: 'half' }), h('div', { class: 'wide' }, 'Wide')])
        },
      }
      const page = await room.show(() => h(View))
      const other = await room.show(() => h('div', { class: 'half' }), { resolution: [400, 300] }, 3)
      const size = (screen: PageScreen3D): number[] => [find(screen, '.half').offsetWidth, find(screen, '.half').offsetHeight]
      const wide = (): boolean => find(page, '.wide').offsetHeight > 0
      const query = page.document.defaultView.matchMedia('(min-width: 700px)')
      equal([size(page), size(other), wide(), query.matches], [[400, 40], [200, 30], true, true], 'at first')
      page.configure({ resolution: [600, 500], pixelRatio: 2, dark: true })
      await frames(3)
      equal([size(page), size(other), wide(), query.matches], [[300, 50], [200, 30], false, false], 'after configure()')
      const { innerWidth, innerHeight, devicePixelRatio } = page.document.defaultView
      equal([innerWidth, innerHeight, devicePixelRatio, widths], [600, 500, 2, [600]], 'the window of the page')
      assert(page.document.defaultView.matchMedia('(prefers-color-scheme: dark)').matches, 'not dark')
      equal([Number(page.screen.viewport.size.x), main.defaultView.innerWidth], [1200, before], 'the picture and the main window')
      page.configure({ resolution: [600, 500] })
      equal(widths.length, 1, 'nothing changed')
    }),
  ],
  [
    'a drag goes on next to the screen',
    inRoom(async (room) => {
      const moves: number[] = []
      const page = await room.show(() =>
        h('div', { class: 'track', onPointerdown: (event: PointerEvent) => (event.target as HTMLElement).setPointerCapture(event.pointerId), onPointermove: (event: PointerEvent) => event.buttons && moves.push(Math.round(event.clientX)), onPointerup: () => moves.push(-1) }),
      )
      const at = room.over(page, find(page, '.track'))
      const wall = beside(room, page)
      room.move(at)
      room.gameSaw()
      room.button(at, true)
      room.move(room.spot(page.screen, 300, 200))
      room.move(wall)
      await frames(2)
      room.button(wall, false)
      await frames(2)
      equal([moves.length, moves[0], moves[1] < -5, moves[2]], [3, 300, true, -1], `the moves ${moves}`)
      equal(room.gameSaw(), '', 'the game')
      room.click(wall)
      equal(room.gameSaw(), 'move +button1 -button1', 'the next press')
    }),
  ],
  [
    'fingers tap and scroll, and go through empty places',
    inRoom(async (room) => {
      const { state, render } = form()
      const page = await room.show(render, clear())
      const button = room.over(page, find(page, '.button'))
      room.touch(0, button, true)
      await frames(1)
      room.touch(0, button, false)
      await frames(2)
      equal([state.clicks, room.gameSaw()], [1, ''], 'a tap')

      const list = find(page, '.list')
      const { x, y } = room.over(page, list)
      const finger = (by: number): Vector2 => room.over(page, list, [100, 80 - by])
      room.touch(1, finger(0), true)
      for (let step = 1; step <= 6; step++) {
        room.dragTouch(1, finger(step * 10))
        await frames(1)
      }
      room.touch(1, finger(60), false)
      await frames(2)
      assert(list.scrollTop > 20, `the list is at ${list.scrollTop}, the finger began at ${x}, ${y}`)
      equal(room.gameSaw(), '', 'the game during the scroll')

      const empty = room.spot(page.screen, 700, 350)
      room.touch(0, empty, true)
      room.touch(0, empty, false)
      equal(room.gameSaw(), '+touch0 -touch0', 'a finger on an empty place')
      room.click(empty)
      equal(room.gameSaw(), 'move +button1 -button1', 'the mouse on an empty place')
    }),
  ],
  [
    'two fingers on a touch pad scroll once, also when Godot sends the gesture twice',
    inRoom(async (room) => {
      if (OS.get_name() === 'Android') return 'Android sends it once'
      const page = await room.show(form().render)
      const list = find(page, '.list')
      const event = new InputEventPanGesture()
      event.position = room.over(page, list)
      event.delta = new Vector2(0, 5)
      const once = async (): Promise<number> => {
        const from = list.scrollTop
        // As `Input` does it.
        root().window_input.emit(event)
        root().push_input(event)
        await frames(2)
        return list.scrollTop - from
      }
      const [first, second] = [await once(), await once()]
      assert(first > 0, `the list moved by ${first}`)
      equal(second, 0, 'the same gesture again')
    }),
  ],
  [
    'the window of the input method follows the caret',
    inRoom(async (room) => {
      const page = await room.show(form().render)
      const places: Vector2i[] = []
      const rects: Rect2i[] = []
      const restore = replaceMethods(DisplayServer, {
        has_feature: (feature: number) => feature === Number(DisplayServer.Feature.FEATURE_IME),
        window_set_ime_position: (place: Vector2i) => places.push(place),
        window_set_ime_rect: (rect: Rect2i) => rects.push(rect),
      })
      try {
        page.node.rotation = new Vector3(0, 0.4, 0)
        await frames(1)
        await room.press(page, '.field')
        const check = (what: string): number => {
          drawFrame()
          const field = find(page, '.field').getBoundingClientRect()
          const caret = page.screen.focus.caret()
          assert(caret, `${what}: no caret`)
          const { position, size } = caret
          assert(position.x > field.x && position.x < field.right && position.y > field.y && position.y + size.y < field.bottom, `${what}: the caret is not in the field`)
          const below = room.spot(page.screen, caret.position.x, caret.position.y + caret.size.y)
          const [place, rect] = [places.at(-1), rects.at(-1)]
          assert(place && rect, `${what}: no place`)
          near(Number(place.x), below.x, `${what}: x`, 1)
          near(Number(place.y), below.y, `${what}: y`, 1)
          assert(rect.size.y > 0, `${what}: no height`)
          return caret.position.x
        }
        const empty = check('empty')
        await room.write('hello')
        near(check('after a text') - empty, 32, 'the width of the text', 4)
        room.camera.position = new Vector3(0.3, 0.2, 2.5)
        await frames(1)
        check('after the camera moved')
        room.type(Key.KEY_ESCAPE)
        const count = places.length
        drawFrame()
        equal([places.length, page.screen.focus.caret()], [count, null], 'after Escape')
      } finally {
        restore()
      }
    }),
  ],
  [
    'the picture is drawn after a change, and in each frame of an animation',
    inRoom(async (room) => {
      // It counts the frames itself. `page-screen-3d-changes.ts` does the same with a display.
      if (DisplayServer.get_name() !== 'headless') return 'only without a display'
      const text = ref('a')
      const moves = ref(false)
      const page = await room.show(() => h('div', [h('p', text.value), moves.value ? h('div', { class: 'turning' }) : null]))
      await drawn(page, 5)
      equal(await drawn(page, 20), 0, 'nothing happens')
      text.value = 'b'
      await nextTick()
      equal(await drawn(page, 10), 1, 'one change')
      moves.value = true
      await frames(3)
      const during = await drawn(page, 20)
      assert(during >= 19, `${during} of 20 frames of an animation`)
      room.camera.rotation = new Vector3(0, Math.PI, 0)
      await frames(2)
      equal(await drawn(page, 10), 0, 'behind the camera')
      moves.value = false
      text.value = 'c'
      await frames(3)
      room.camera.rotation = new Vector3(0, 0, 0)
      await frames(1)
      const before = page.screen.drawCount
      drawFrame()
      equal(page.screen.drawCount - before, 1, 'the first frame in the view again')
      await drawn(page, 3)
      equal(await drawn(page, 10), 0, 'after the animation')
    }),
  ],
  [
    'a new picture of a video call is drawn',
    inRoom(async (room) => {
      if (DisplayServer.get_name() !== 'headless') return 'only without a display'
      const page = await room.show(null)
      const texture = ImageTexture.create_from_image(Image.create_empty(16, 16, false, Image.Format.FORMAT_RGBA8))
      let frame = 1
      let tell = (): void => {}
      const player: PlayingStream = {
        ready: Promise.resolve(), texture, width: 16, height: 16, duration: Infinity, position: 0,
        get frames() { return frame },
        play: () => {}, stop: () => {}, set: () => {}, release: () => {},
      }
      page.document.platform = { playStream: (_stream, _end, onFrame) => ((tell = onFrame!), player) }
      const video = page.document.createElement('video') as HTMLVideoElement
      video.className = 'picture'
      video.srcObject = { getTracks: () => [] }
      page.document.body.append(video)
      void video.play()
      await frames(5)
      await drawn(page, 3)
      equal(await drawn(page, 5), 0, 'no new picture')
      equal(await drawn(page, 6, () => (frame++, tell())), 6, 'a new one in each frame')
    }),
  ],
  [
    'content of the main window can be on a screen',
    inRoom(async (room) => {
      const page = await room.show(null)
      const name = ref('')
      const place = document.createElement('div')
      document.body.append(place)
      const app = createApp({
        render: () => h(Teleport, { to: page.document.body }, withDirectives(h('input', { class: 'field', 'onUpdate:modelValue': (value: string) => (name.value = value) }), [[vModelText, name.value]])),
      })
      app.mount(place as unknown as Parameters<typeof app.mount>[0])
      await frames(3)
      await room.press(page, '.field')
      await room.write('hi')
      equal([name.value, find<HTMLInputElement>(page, 'input').value], ['hi', 'hi'], 'the text')
      app.unmount()
      place.remove()
      await frames(1)
      equal(page.document.body.childNodes.length, 0, 'after unmount')
    }),
  ],
  [
    'the page has a key before the _input() of the game',
    inRoom(async (room) => {
      const { state, render } = form()
      const page = await room.show(render)
      const { saw, node: game } = inputListener()
      room.type(Key.KEY_W)
      equal(saw(), '+W-W', 'before the typing')
      await room.press(page, '.field')
      room.type(Key.KEY_W)
      room.type(Key.KEY_SPACE)
      await frames(2)
      equal([saw(), state.name], ['', 'w '], 'while the user types')
      room.type(Key.KEY_ESCAPE)
      equal(saw(), '', 'Escape')
      await frames(2)
      room.type(Key.KEY_W)
      equal(saw(), '+W-W', 'after Escape')
      game.free()
    }),
  ],
  [
    'a hot update, an unmount and the end of the scene leave nothing behind',
    async () => {
      const count = (): number[] =>
        [Performance.Monitor.OBJECT_NODE_COUNT, Performance.Monitor.OBJECT_ORPHAN_NODE_COUNT].map((monitor) => Number(Performance.get_monitor(monitor)))
      const hot = hotUpdates()
      const version = (id: string, name: string): HotComponent => ({
        __hmrId: id,
        setup() {
          const { render } = form()
          return () => h('section', [h('h1', name), render()])
        },
      })
      const ends: Record<string, (page: PageScreen3D, unmount: () => void, parent: Node3D) => void> = {
        'unmount() and dispose()': (page, unmount) => (unmount(), page.dispose(), page.dispose()),
        'dispose() and unmount()': (page, unmount) => (page.dispose(), unmount()),
        // As in a change of the scene. The owner of the page can hear of it later, or never.
        'the scene': (_page, _unmount, parent) => parent.free(),
        'the scene, then dispose()': (page, unmount, parent) => (parent.free(), page.dispose(), unmount()),
      }
      /** A page from its beginning to its end. Resolves to the numbers of its objects. */
      const live = async (name: string, end: (typeof ends)[string]): Promise<Record<string, unknown>> => {
        const room = new PageRoom()
        const parent = new Node3D()
        room.node.add_child(parent)
        const page = new PageScreen3D({ prepare, resolution: [800, 400], width: 2 })
        const { document } = page
        parent.add_child(page.node)
        const first = version(name, 'first')
        hot.createRecord(name, first)
        const app = createWindowApp(document, { render: () => h(first) })
        app.mount(document.body)
        await frames(3)
        await room.press(page, '.choice')
        equal(overlays(document).length, 1, `${name}: open`)
        const size = document._bridge.size
        hot.reload(name, version(name, 'second'))
        await frames(3)
        equal([find(page, 'h1').textContent, overlays(document).length], ['second', 0], `${name}: after the update`)
        // Without the elements of the list.
        assert(document._bridge.size < size, `${name}: ${document._bridge.size} nodes in the engine after ${size}`)
        await room.press(page, '.choice')
        equal([overlays(document).length, page.screen.hasKeyboard], [1, true], `${name}: open after the update`)
        const ids = idsOf({
          input: inputNode(), node: page.node, viewport: page.screen.viewport, surface: page.host.control,
          painter: page.screen.viewport.get_child(0, true), texture: page.screen.texture,
          material: page.node.get_surface_override_material(0),
        })
        end(page, () => app.unmount(), parent)
        await frames(3)
        equal([document._bridge.size, document._bridge.host === null, overlays(document).length], [0, true, 0], `${name}: the document`)
        // An app that nobody has unmounted yet goes on without a picture.
        document.body.append(document.createElement('p'))
        await frames(1)
        room.gameSaw()
        room.type(Key.KEY_W)
        equal(room.gameSaw(), '+W -W', `${name}: the keys`)
        await room.close()
        return ids
      }
      await frames(2)
      const before = count()
      for (const [name, end] of Object.entries(ends)) await gone(await live(name, end), name)
      equal(count(), before, 'nodes of Godot')
    },
  ],
])
