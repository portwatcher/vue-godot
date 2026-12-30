// A finger or a mouse on the controls in a list, with the events of Godot.
import { A, Button, Input as HtmlInput, Overlay, Pressable, ScrollView, Select, Span, Switch, VirtualList } from '@vue-godot/html'
import { h, ref, type VNodeChild } from '@vue/runtime-core'
import { Control, ScrollContainer, Vector2 } from 'godot'
import { assert, equal, frames, near, nodeWithScript, GAME, root } from '../../../browser/test/runtime/screen-3d-world'
import { createSuite, type RuntimeCase } from '../../../browser/test/runtime/suite-runner'
import { type Desk, type Render, withDesk } from './desk'

const ROW = { width: 280, height: 60 }
const VIEW = { width: 300, height: 300 }
/** In the fourth row of a list, and away from its edges. */
const ROW_AT = new Vector2(100, 210)
/** A finger that moves less than this taps. */
const SLOP = 8

type On = Parameters<Render>[0]
type Row = (on: On, attributes?: Record<string, unknown>) => VNodeChild

const rows: Record<string, Row> = {
  Pressable: (on, more) =>
    h(Pressable, { style: ROW, onPress: on('press'), onLongPress: on('long'), longPressDelay: 400, ...more }, () => h(Span, () => 'Row')),
  Button: (on, more) => h(Button, { style: ROW, onClick: on('press'), ...more }, () => 'Row'),
  A: (on, more) => h(A, { style: ROW, onClick: on('press'), ...more }, () => 'Row'),
  Switch: (on, more) => h(Switch, { style: ROW, onChange: on('press'), ...more }),
  'Input type="checkbox"': (on, more) => h(HtmlInput, { type: 'checkbox', style: ROW, 'onUpdate:modelValue': on('press'), ...more }),
}

const scrollView =
  (row: Row): Render =>
  (on) =>
    h(ScrollView, { style: VIEW, contentStyle: { flexDirection: 'column', gap: 0 } }, () =>
      Array.from({ length: 40 }, () => row(on)),
    )
const virtualList =
  (row: Row): Render =>
  (on) =>
    h(VirtualList, { itemCount: 40, itemHeight: 60, height: 300, style: VIEW }, () => row(on))

/** The first node of the app of this class. */
const find = (desk: Desk, type: string): unknown =>
  desk.node.is_class(type) ? desk.node : desk.node.find_children('*', type, true, false).get(0)

function listOf(desk: Desk): ScrollContainer {
  const list = find(desk, 'ScrollContainer')
  assert(list instanceof ScrollContainer, 'no list')
  return list
}
const offset = (desk: Desk) => Number(listOf(desk).scroll_vertical)

/** A finger that goes up by `way`, and stays down. */
async function dragUp(desk: Desk, way: number, at = ROW_AT): Promise<void> {
  desk.finger(at, true)
  for (let done = 2; done <= way; done += 2) {
    desk.moveFinger(new Vector2(Number(at.x), Number(at.y) - done))
    if (done % 40 === 0) await frames(1)
  }
  await frames(1)
}
const lift = (desk: Desk, way: number, at = ROW_AT) => desk.finger(new Vector2(Number(at.x), Number(at.y) - way), false)

const cases = Object.entries({ ScrollView: scrollView, VirtualList: virtualList }).flatMap(([name, list]) =>
  Object.entries(rows).flatMap(([row, render]): RuntimeCase[] => [
    [
      `<${name}> of <${row}>: a finger scrolls, and does not press`,
      withDesk(list(render), async (desk) => {
        for (const way of [190, 20]) {
          // The finger before has thrown the list. After slow frames it is at its end, where no finger moves it.
          listOf(desk).scroll_vertical = 0
          await frames(1)
          await dragUp(desk, way)
          near(offset(desk), way - SLOP, `the way of the list for ${way}`, 3)
          lift(desk, way)
          equal(await desk.take(), '', `the events of ${way}`)
        }
      }),
    ],
    [
      `<${name}> of <${row}>: a tap presses, also when the finger is not quite still`,
      withDesk(list(render), async (desk) => {
        desk.tap(ROW_AT)
        equal(await desk.take(), 'press', 'the events of a tap')
        await dragUp(desk, 4)
        // Godot throws the list by the speed of the last tenth of a second, also for less than the slop.
        await new Promise((done) => setTimeout(done, 200))
        lift(desk, 4)
        equal(await desk.take(), 'press', 'the events of a tap that moves')
        equal(offset(desk), 0, 'the place of the list')
        desk.player.click(ROW_AT)
        equal(await desk.take(), 'press', 'the events of a mouse')
      }),
    ],
  ]),
)

/** Around a list. */
const inPressable =
  (list: Render): Render =>
  (on) =>
    h(Pressable, { onPress: on('outer') }, () => list(on))
const inOverlay =
  (list: Render): Render =>
  (on) =>
    h(Overlay, { closeOnClick: true, style: { width: 600, height: 500 }, 'onUpdate:modelValue': on('close') }, () => list(on))

const around = (name: string, wrap: (list: Render) => Render, row: string): RuntimeCase => [
  `<${name}> around a list: it does not get the press of a <${row}>`,
  withDesk(wrap(scrollView(rows[row])), async (desk) => {
    desk.tap(ROW_AT)
    equal(await desk.take(), 'press', 'the events of a tap')
    desk.player.click(ROW_AT)
    equal(await desk.take(), 'press', 'the events of a mouse')
  }),
]

const filter = (render: Render, type: string, expected: number): (() => Promise<void>) =>
  withDesk(render, async (desk) => {
    const found = find(desk, type)
    assert(found instanceof Control, `no ${type}`)
    equal(Number(found.mouse_filter), expected, 'mouse_filter')
  })
const { MOUSE_FILTER_STOP, MOUSE_FILTER_PASS } = Control.MouseFilter

export default createSuite(() => [
  ...cases,
  [
    '<VirtualList>: a finger scrolls where the rows are not there yet',
    withDesk(virtualList(rows.Pressable), async (desk) => {
      // As after a slow frame, which throws the list further than it has rows.
      listOf(desk).scroll_vertical = 1200
      await frames(1)
      await dragUp(desk, 20)
      near(offset(desk) - 1200, 20 - SLOP, 'the way of the list', 3)
      lift(desk, 20)
      equal(await desk.take(), '', 'the events')
    }),
  ],
  [
    '<VirtualList> of texts: a finger scrolls',
    withDesk(virtualList(() => h(Span, () => 'Row')), async (desk) => {
      await dragUp(desk, 190)
      near(offset(desk), 190 - SLOP, 'the way of the list', 3)
      lift(desk, 190)
    }),
  ],
  [
    '<VirtualList> with `v-model:scroll-offset`: a finger scrolls, and the app does too',
    async () => {
      const place = ref(0)
      const list: Render = () =>
        h(VirtualList, {
          itemCount: 40,
          itemHeight: 60,
          height: 300,
          style: VIEW,
          scrollOffset: place.value,
          'onUpdate:scrollOffset': (next: number) => (place.value = next),
        }, () => h(Span, () => 'Row'))
      await withDesk(list, async (desk) => {
        await dragUp(desk, 190)
        near(offset(desk), 190 - SLOP, 'the way of the list', 3)
        equal(place.value, offset(desk), 'what the app knows')
        lift(desk, 190)
        for (const next of [600, 0, 600]) {
          place.value = next
          await frames(2)
          equal(offset(desk), next, 'the place that the app has set')
        }
      })()
    },
  ],
  [
    '<Pressable> in a list: no long press after the list has moved',
    withDesk(scrollView(rows.Pressable), async (desk) => {
      await dragUp(desk, 20)
      await new Promise((done) => setTimeout(done, 600))
      lift(desk, 20)
      equal(await desk.take(), '', 'the events of a finger that scrolls')
      desk.finger(ROW_AT, true)
      await new Promise((done) => setTimeout(done, 600))
      desk.finger(ROW_AT, false)
      equal(await desk.take(), 'long', 'the events of a finger that rests')
    }),
  ],
  [
    'a list in a list: the outer one takes the press too',
    withDesk(
      (on) =>
        h(ScrollView, { style: VIEW, contentStyle: { flexDirection: 'column', gap: 0 } }, () => [
          h(ScrollView, { horizontal: true, vertical: false, style: { width: 300, height: 260 } }, () =>
            h(Pressable, { style: { width: 280, height: 240 }, onPress: on('press') }, () => h(Span, () => 'Row')),
          ),
          ...Array.from({ length: 10 }, () => rows.Pressable(on)),
        ]),
      async (desk) => {
        await dragUp(desk, 100)
        near(offset(desk), 100 - SLOP, 'the way of the outer list', 3)
        lift(desk, 100)
        equal(await desk.take(), '', 'the events')
      },
    ),
  ],
  ...['Pressable', 'Button'].flatMap((row) => [around('Pressable', inPressable, row), around('Overlay', inOverlay, row)]),
  [
    'the game below does not get the mouse of a <Button> in a list',
    withDesk(scrollView(rows.Button), async (desk) => {
      const game = nodeWithScript(GAME)
      root().add_child(game)
      try {
        desk.player.click(ROW_AT)
        equal(String(game.call('take')).replace(/move ?/g, ''), '', 'what the game saw')
        equal(await desk.take(), 'press', 'the events')
      } finally {
        game.free()
      }
    }),
  ],
  ['outside of a list a <Pressable> keeps the mouse', filter((on) => rows.Pressable(on), 'PanelContainer', MOUSE_FILTER_STOP)],
  ['outside of a list a <Button> keeps the mouse', filter((on) => rows.Button(on), 'Button', MOUSE_FILTER_STOP)],
  ['in a list a <Button> gives the mouse on', filter(scrollView(rows.Button), 'Button', MOUSE_FILTER_PASS)],
  [
    'in a list the app decides with `mouse_filter`',
    filter(scrollView((on) => rows.Button(on, { mouse_filter: MOUSE_FILTER_STOP })), 'Button', MOUSE_FILTER_STOP),
  ],
  [
    'in a list a slider and a <Select> keep the finger',
    async () => {
      await filter(scrollView(() => h(HtmlInput, { type: 'range', style: ROW })), 'HSlider', MOUSE_FILTER_STOP)()
      await filter(scrollView(() => h(Select, { style: ROW })), 'OptionButton', MOUSE_FILTER_STOP)()
    },
  ],
])
