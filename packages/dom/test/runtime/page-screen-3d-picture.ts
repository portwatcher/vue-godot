// What a camera sees of a page on a 3D screen. It needs a renderer: `node scripts/screens.mjs --pictures`.
import '../../bench/browser'
import '../../src/install'
import { type Image, Vector3 } from 'godot'
import { h, nextTick, reactive } from 'vue'
import { addWeather, bytes, COLORS, drawn, picture, save } from '../../../browser/test/runtime/screen-3d-camera'
import { assert, equal, near } from '../../../browser/test/runtime/screen-3d-world'
import { createSuite, type RuntimeCase } from '../../../browser/test/runtime/suite-runner'
import type { PageScreen3D } from '../../src/godot/page-screen-3d'
import { clear, find, PageRoom, until } from './page-room'

const inRoom =
  (run: (room: PageRoom) => unknown): RuntimeCase[1] =>
  async () => {
    await drawn()
    const room = new PageRoom()
    room.seeWide()
    try {
      return await run(room)
    } finally {
      await room.close()
    }
  }

/** The color that the camera sees at a place of a page. */
function seenAt(room: PageRoom, image: Image, page: PageScreen3D, x: number, y: number): number[] {
  const spot = room.spot(page.screen, x, y)
  return bytes(image.get_pixel(Math.round(spot.x), Math.round(spot.y)))
}

/** The part of the pixels that differ between two pictures of one size. */
function difference(a: Image, b: Image): number {
  const [one, other] = [a, b].map((image) => new Uint8Array(image.get_data().to_array_buffer()))
  equal(one.length, other.length, 'the size of the pictures')
  let count = 0
  for (let at = 0; at < one.length; at += 4) if (Math.max(...[0, 1, 2].map((part) => Math.abs(one[at + part] - other[at + part]))) > 2) count++
  return count / (one.length / 4)
}

export default createSuite(() => [
  [
    'the colors of a page are the same as in a window',
    inRoom(async (room) => {
      addWeather(room)
      const page = await room.show(() =>
        h('div', { style: 'display: flex; height: 400px' }, COLORS.map((color) => h('div', { style: `width: 100px; background: rgb(${color})` }))),
      )
      const image = await picture(2)
      save(image, 'page-colors')
      let most = 0
      COLORS.forEach((color, index) => {
        const seen = seenAt(room, image, page, index * 100 + 50, 200)
        seen.forEach((part, channel) => {
          most = Math.max(most, Math.abs(part - color[channel]))
          near(part, color[channel], `color ${color}, ${seen}`, 4)
        })
      })
      return `at most ${most} of 255 away`
    }),
  ],
  [
    'a page that is drawn only after a change looks like one that is drawn in each frame',
    inRoom(async (room) => {
      const state = reactive({ name: 'first', on: false })
      const render = () =>
        h('main', { class: 'page', style: 'position: relative; background: linear-gradient(90deg, #fde68a, #93c5fd)' }, [
          h('p', { style: 'font-size: 40px; line-height: 50px' }, `The ${state.name} text on this page`),
          h('button', { class: 'button', style: 'border-radius: 12px; box-shadow: 0 4px 12px #0008' }, state.on ? 'On' : 'Off'),
          h('div', { style: `position: absolute; left: 60px; top: 20px; width: 300px; height: 60px; backdrop-filter: blur(6px); background: #fff4; transform: translateX(${state.on ? 80 : 0}px)` }),
          h('div', { style: `width: 100px; height: 40px; opacity: ${state.on ? 1 : 0.2}; background: #059669; transition: opacity 0.15s` }),
        ])
      const lazy = await room.show(render, { width: 0.9 }, -0.5)
      const eager = await room.show(render, { width: 0.9, update: 'always' }, 0.5)
      const compare = (what: string): string => {
        const [one, other] = [lazy, eager].map((page) => page.screen.texture.get_image())
        const share = difference(one, other)
        save(one, `page-${what}`)
        assert(share === 0, `${what}: ${(share * 100).toFixed(2)}% of the pixels differ`)
        return what
      }
      const seen: string[] = []
      await picture(12)
      compare('first')
      for (const [name, on] of [['second', true], ['third', false]] as const) {
        Object.assign(state, { name, on })
        const { defaultView: view } = lazy.document
        const box = lazy.document.querySelector('main')!.lastElementChild!
        await until(() => view.getComputedStyle(box).getPropertyValue('opacity') === (on ? '1' : '0.2'), 'the end of the fade')
        await picture(20)
        compare(name)
        const before = lazy.screen.drawCount
        await picture(20)
        equal(lazy.screen.drawCount - before, 0, `${name}: drawings of a still page`)
        seen.push(`${name}: ${lazy.screen.drawCount} of ${eager.screen.drawCount} frames drawn`)
      }
      return seen.join(', ')
    }),
  ],
  [
    'a page that comes back into the view shows its latest state at once',
    inRoom(async (room) => {
      const state = reactive({ color: '#ff0000' })
      const page = await room.show(() => h('div', { style: `height: 400px; background: ${state.color}` }))
      await picture(3)
      room.camera.rotation = new Vector3(0, Math.PI, 0)
      await picture(4)
      const unseen = page.screen.drawCount
      for (const color of ['#0000ff', '#ffff00', '#00ff00']) {
        state.color = color
        await nextTick()
        await picture(1)
      }
      equal(page.screen.drawCount, unseen, 'drawings behind the camera')
      room.camera.rotation = new Vector3(0, 0, 0)
      const image = await picture(1)
      const seen = seenAt(room, image, page, 400, 200)
      near(seen[1], 255, `the first frame in view: ${seen}`, 4)
      near(seen[0], 0, `the first frame in view: ${seen}`, 4)
    }),
  ],
  [
    'a transparent page shows the room between its elements',
    inRoom(async (room) => {
      addWeather(room)
      const page = await room.show(() => h('div', { style: 'width: 200px; height: 400px; background: #fff' }), clear())
      const image = await picture(3)
      save(image, 'page-transparent')
      const [full, empty] = [100, 600].map((x) => seenAt(room, image, page, x, 200))
      for (const part of full) near(part, 255, `the element: ${full}`, 4)
      near(empty[2], 255, `the room: ${empty}`, 4)
      near(empty[0], 0, `the room: ${empty}`, 4)
    }),
  ],
  [
    'an open list is in the picture of its screen',
    inRoom(async (room) => {
      const page = await room.show(() => h('main', { class: 'page' }, h('select', { class: 'choice' }, ['Rome', 'Oslo', 'Lima'].map((name) => h('option', name)))))
      await room.press(page, '.choice')
      const [list] = [...page.document._bridge.overlays].map(({ root }) => root)
      assert(list, 'the list is not open')
      const image = await picture(3)
      save(image, 'page-list')
      const box = list.getBoundingClientRect()
      assert(find(page, '.choice').getBoundingClientRect().bottom <= box.top + 1, 'the list is below its field')
      const seen = seenAt(room, image, page, box.x + box.width - 12, box.bottom - 10)
      // Whiter than the page, which is #eee.
      for (const part of seen) assert(part > 246, `the list: ${seen}`)
    }),
  ],
])
