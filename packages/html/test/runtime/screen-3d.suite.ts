// `<Screen3D>` with real components in a real scene. The input of the shared part has its own suite in packages/browser.
import '@vue-godot/browser/register'
import {
  Button,
  createHtmlStyleSheet,
  Dialog,
  Div,
  htmlPlugin,
  Input,
  KeyboardAvoidingView,
  Option,
  SafeAreaView,
  Screen3D,
  ScrollView,
  Select,
  Span,
} from '@vue-godot/html'
import { registerDeviceCapability } from '@vue-godot/device'
import { createApp } from '@vue-godot/runtime-tscn'
import { h, nextTick, reactive, ref, type Component } from '@vue/runtime-core'
import {
  DisplayServer,
  Key,
  MeshInstance3D,
  Node3D,
  Performance,
  QuadMesh,
  Vector2,
  Vector3,
  type Button as ButtonNode,
  type Control,
  type LineEdit,
  type Node,
  type OptionButton,
  type ScrollContainer,
  type SubViewport,
} from 'godot'
import {
  assert,
  drawFrame,
  equal,
  frames,
  gone,
  inputNode,
  near,
  Room,
  root,
} from '../../../browser/test/runtime/screen-3d-world'
import { createSuite, type RuntimeCase } from '../../../browser/test/runtime/suite-runner'

interface HotUpdates {
  createRecord(id: string, component: Component): boolean
  reload(id: string, component: Component): void
}

interface Handle {
  node: MeshInstance3D
  viewport: SubViewport
  toWorld(x: number, y: number): Vector3 | null
  releaseKeyboard(): void
}

/** The nodes of a screen, without those in its popups: a list has a ScrollContainer of its own. */
function findAll<Item extends Node>(viewport: SubViewport, className: string): Item[] {
  const found = viewport.find_children('*', className, true, false)
  const id = viewport.get_instance_id()
  return Array.from({ length: Number(found.size()) }, (_, index) => found.get(index) as Item).filter(
    (node) => node.get_viewport()?.get_instance_id() === id,
  )
}

class ScreenRoom extends Room {
  private unmount: (() => void) | null = null

  async show(component: Component, options: { stylesheets?: ReturnType<typeof createHtmlStyleSheet>[] } = {}): Promise<void> {
    const app = createApp(component)
    app.use(htmlPlugin, options)
    const host = new Node3D()
    this.node.add_child(host)
    app.mount(host)
    this.unmount = () => app.unmount()
    await frames(3)
  }
  leave(): void {
    this.unmount?.()
    this.unmount = null
  }
  override async close(): Promise<void> {
    this.leave()
    await super.close()
  }

  on(handle: Handle, x: number, y: number): Vector2 {
    const place = handle.toWorld(x, y)
    assert(place, `the screen does not show ${x}, ${y}`)
    return this.camera.unproject_position(place)
  }
  /** The middle of a control of a screen. */
  middle(handle: Handle, control: Control): Vector2 {
    const { position, size } = control.get_global_rect()
    return this.on(handle, position.x + size.x / 2, position.y + size.y / 2)
  }
}

const inRoom =
  (run: (room: ScreenRoom) => unknown): RuntimeCase[1] =>
  async () => {
    await frames(1)
    const room = new ScreenRoom()
    await frames(1)
    try {
      return await run(room)
    } finally {
      await room.close()
    }
  }

export default createSuite(() => [
  [
    'a click, a text, a wheel and a choice reach the components',
    inRoom(async (room) => {
      const screen = ref<Handle | null>(null)
      const state = reactive({ clicks: 0, name: '', city: 'rome', log: [] as string[] })
      await room.show(() =>
        h(
          Screen3D,
          {
            ref: screen,
            resolution: [800, 400],
            width: 2,
            position: new Vector3(0.1, 0, 0),
            onKeyboard: (active: boolean) => state.log.push(active ? 'keys' : 'no keys'),
            onPointerenter: () => state.log.push('enter'),
            onPointerleave: () => state.log.push('leave'),
          },
          () => [
            h(Div, { style: { flexDirection: 'column', gap: 8, padding: 20 } }, () => [
              h(Button, { onClick: () => state.clicks++ }, () => `Clicked ${state.clicks}`),
              h(Input, {
                modelValue: state.name,
                'onUpdate:modelValue': (value: string) => (state.name = value),
              }),
              h(
                Select,
                {
                  modelValue: state.city,
                  'onUpdate:modelValue': (value: string) => (state.city = value),
                },
                () => [
                  h(Option, { value: 'rome' }, () => 'Rome'),
                  h(Option, { value: 'oslo' }, () => 'Oslo'),
                ],
              ),
              h(ScrollView, { style: { height: 120 } }, () =>
                Array.from({ length: 40 }, (_, row) => h(Span, { key: row }, () => `Row ${row}`)),
              ),
            ]),
          ],
        ),
      )
      const handle = screen.value
      assert(handle, 'no screen')
      const { node, viewport } = handle
      equal(node.get_class(), 'MeshInstance3D', 'the node')
      near(node.position.x, 0.1, 'an attribute', 0.001)
      const [button] = findAll<ButtonNode>(viewport, 'Button')
      const [field] = findAll<LineEdit>(viewport, 'LineEdit')
      const [select] = findAll<OptionButton>(viewport, 'OptionButton')
      const [list] = findAll<ScrollContainer>(viewport, 'ScrollContainer')

      room.click(room.middle(handle, button))
      await nextTick()
      equal([state.clicks, button.text], [1, 'Clicked 1'], 'the button')
      room.click(room.middle(handle, field))
      for (const letter of 'ADA') room.type(letter.charCodeAt(0))
      // A LineEdit tells its new text one frame later.
      await frames(1)
      equal([state.name, field.text], ['ada', 'ada'], 'the text')
      room.gameSaw()
      room.type(Key.KEY_ESCAPE)
      room.type(Key.KEY_W)
      equal([state.name, room.gameSaw()], ['ada', '+W -W'], 'after Escape')
      equal(state.log.join(' '), 'enter keys no keys', 'the events')

      room.click(room.middle(handle, select))
      await new Promise((resolve) => setTimeout(resolve, 400))
      const popup = select.get_popup()
      equal([popup.visible, Number(root().get_embedded_subwindows().size())], [true, 0], 'the list')
      room.click(room.on(handle, popup.position.x + 20, popup.position.y + popup.size.y * 0.75))
      await frames(2)
      equal([state.city, popup.visible], ['oslo', false], 'the choice')

      const spot = room.middle(handle, list)
      room.button(spot, true, 5)
      room.button(spot, false, 5)
      assert(Number(list.scroll_vertical) > 0, 'the list did not scroll')
      room.move(new Vector2(1, 1))
      equal(state.log.at(-1), 'leave', 'the last event')
    }),
  ],
  [
    'media queries ask for the size of their screen',
    inRoom(async (room) => {
      const stylesheet = createHtmlStyleSheet(
        '.box { width: 100px } @media (min-width: 600px) { .box { width: 300px } }',
      )
      const size = ref<[number, number]>([500, 400])
      const small = ref<Handle | null>(null)
      const large = ref<Handle | null>(null)
      const box = () => h(Div, { class: 'box' }, () => h(Span, null, () => 'x'))
      await room.show(
        () => [
          h(Screen3D, { ref: small, resolution: size.value, width: 1 }, box),
          h(Screen3D, { ref: large, resolution: [900, 400], width: 1, position: new Vector3(1.2, 0, 0) }, box),
        ],
        { stylesheets: [stylesheet] },
      )
      const widthIn = (handle: Handle | null): number => {
        assert(handle, 'no screen')
        const boxes = findAll<Control>(handle.viewport, 'Control')
        return Math.max(...boxes.map((control) => control.custom_minimum_size.x))
      }
      equal([widthIn(small.value), widthIn(large.value)], [100, 300], 'the widths')
      size.value = [700, 400]
      await frames(2)
      equal([widthIn(small.value), widthIn(large.value)], [300, 300], 'after a new resolution')
      const { x, y } = small.value?.viewport.get_visible_rect().size ?? new Vector2(0, 0)
      equal([x, y], [700, 400], 'the size of the content')
    }),
  ],
  [
    'no notch and no keyboard of the phone covers a part of a screen',
    inRoom(async (room) => {
      const screen = ref<Handle | null>(null)
      const unregister = registerDeviceCapability({
        capability: 'insets',
        pluginName: 'test',
        readInsets: () => ({
          statusBar: 40,
          navigationBar: 20,
          cutout: { top: 40, right: 0, bottom: 0, left: 0 },
          safeArea: { top: 40, right: 0, bottom: 20, left: 30 },
          keyboardTarget: 90,
          keyboardVisible: true,
        }),
        subscribeInsets: () => () => {},
      })
      const content = () =>
        h(SafeAreaView, null, () =>
          h(KeyboardAvoidingView, null, () => h(Button, null, () => 'x')),
        )
      /** The margins around the button: left, top, bottom. */
      const margins = (parent: Node): number[] => {
        const containers = parent.find_children('*', 'MarginContainer', true, false)
        const sum = [0, 0, 0]
        for (let index = 0; index < Number(containers.size()); index++) {
          const container = containers.get(index) as Control
          for (const [at, side] of ['left', 'top', 'bottom'].entries()) {
            sum[at] += Number(container.get_theme_constant(`margin_${side}`))
          }
        }
        return sum
      }
      try {
        await room.show(() => [
          h('Control', { name: 'Window' }, [content()]),
          h(Screen3D, { ref: screen, resolution: [400, 200] }, content),
        ])
        assert(screen.value, 'no screen')
        equal(margins(screen.value.viewport), [0, 0, 0], 'in the screen')
        const [left, top] = margins(room.node.find_child('Window', true, false))
        equal([left, top], [30, 40], 'in the window')
      } finally {
        unregister()
      }
    }),
  ],
  [
    'a dialog opens in its screen and the game goes on',
    inRoom(async (room) => {
      const screen = ref<Handle | null>(null)
      const open = ref(false)
      await room.show(() =>
        h(Screen3D, { ref: screen, resolution: [800, 400], width: 2 }, () => [
          h(Button, { onClick: () => (open.value = true) }, () => 'Open'),
          h(Dialog, {
            modelValue: open.value,
            'onUpdate:modelValue': (value: boolean) => (open.value = value),
            message: 'Sure?',
            title: 'Question',
          }),
        ]),
      )
      const handle = screen.value
      assert(handle, 'no screen')
      const [button] = findAll<ButtonNode>(handle.viewport, 'Button')
      room.click(room.on(handle, 10, 10))
      await frames(3)
      equal(open.value, true, `the dialog after a press on ${button.text}`)
      equal(
        [Number(handle.viewport.get_embedded_subwindows().size()), Number(root().get_embedded_subwindows().size())],
        [1, 0],
        'the window',
      )
      room.gameSaw()
      room.click(new Vector2(1, 1))
      equal(room.gameSaw(), 'move +button1 -button1', 'the game')
      room.click(room.on(handle, 700, 390))
      room.type(Key.KEY_ESCAPE)
      await frames(2)
      equal(open.value, false, 'after Escape')
    }),
  ],
  [
    'an opacity that changes slowly is drawn in each frame, and then no more',
    inRoom(async (room) => {
      // It counts the frames itself.
      if (DisplayServer.get_name() !== 'headless') return 'only without a display'
      const screen = ref<Handle | null>(null)
      const opacity = ref(1)
      await room.show(() =>
        h(Screen3D, { ref: screen, resolution: [400, 200] }, () => [
          h(Div, { style: { opacity: opacity.value, width: 100, height: 50, transition: 'opacity 200ms linear' } }),
        ]),
      )
      assert(screen.value, 'no screen')
      const painter = screen.value.viewport.get_child(0, true)
      const drawn = (): number => Number(painter.get('drawn'))
      drawFrame()
      await frames(2)
      drawFrame()
      const before = drawn()
      drawFrame()
      equal(drawn(), before, 'without a change')
      opacity.value = 0.2
      let during = 0
      for (let frame = 0; frame < 5; frame++) {
        await frames(1)
        const last = drawn()
        drawFrame()
        during += drawn() - last
      }
      assert(during >= 4, `${during} drawings in 5 frames`)
      await new Promise((resolve) => setTimeout(resolve, 300))
      drawFrame()
      const after = drawn()
      await frames(2)
      drawFrame()
      equal(drawn(), after, 'after the change')
    }),
  ],
  [
    'a hot update, an unmount and the end of the scene leave nothing behind',
    async () => {
      const nodes = (): number => Number(Performance.get_monitor(Performance.Monitor.OBJECT_NODE_COUNT))
      const hot = (globalThis as { __VUE_HMR_RUNTIME__?: HotUpdates }).__VUE_HMR_RUNTIME__
      assert(hot, 'Vue is not in development mode')
      const screen = ref<Handle | null>(null)
      const clicks: string[] = []
      const version = (id: string, name: string): Component & { __hmrId: string } => ({
        __hmrId: id,
        render: () =>
          h(Screen3D, { ref: screen, resolution: [400, 200], width: 1 }, () => [
            h(Div, { style: { flexDirection: 'column' } }, () => [
              h(Button, { style: { width: 400, height: 100 }, onClick: () => clicks.push(name) }, () => name),
              h(Select, {}, () => ['a', 'b'].map((value) => h(Option, { value }, () => value))),
            ]),
          ]),
      })
      /** The numbers of the objects of the screen, with its list open. */
      const open = async (room: ScreenRoom): Promise<Record<string, unknown>> => {
        const handle = screen.value
        assert(handle, 'no screen')
        const [list] = findAll<OptionButton>(handle.viewport, 'OptionButton')
        room.click(room.middle(handle, list))
        await frames(2)
        assert(list.get_popup().visible, 'the list is not open')
        const material = handle.node.get_surface_override_material(0)
        const objects = { node: handle.node, viewport: handle.viewport, painter: handle.viewport.get_child(0, true), list, material }
        return Object.fromEntries(Object.entries(objects).map(([name, object]) => [name, object.get_instance_id()]))
      }

      await frames(2)
      const before = nodes()
      const live = async (id: string, end: (room: ScreenRoom) => void): Promise<Record<string, unknown>[]> => {
        const room = new ScreenRoom()
        const first = version(id, 'first')
        hot.createRecord(id, first)
        await room.show({ render: () => h(first) })
        const old = await open(room)
        hot.reload(id, version(id, 'second'))
        await frames(3)
        const handle = screen.value
        assert(handle, 'no screen after the update')
        clicks.length = 0
        room.click(room.on(handle, 200, 20))
        equal(clicks, ['second'], 'a click after the update')
        const now = { ...(await open(room)), input: inputNode().get_instance_id() }
        end(room)
        await frames(2)
        room.gameSaw()
        room.type(Key.KEY_W)
        equal(room.gameSaw(), '+W -W', 'the keys')
        await room.close()
        return [old, now]
      }
      const ends: Record<string, (room: ScreenRoom) => void> = {
        'the unmount': (room) => room.leave(),
        // The node of an app calls `unmount()` in its `_exit_tree()`.
        'the end of the scene': (room) => {
          const host = room.node.get_child(-1)
          host.tree_exiting.connect(() => room.leave())
          host.free()
        },
      }
      for (const [name, end] of Object.entries(ends)) {
        const [old, now] = await live(name, end)
        await gone(old, `${name}: the screen before the update`)
        await gone(now, name)
      }
      equal(nodes(), before, 'nodes of Godot')
    },
  ],
  [
    'the surface of a model that comes later shows the screen until it is unmounted',
    inRoom(async (room) => {
      const model = new MeshInstance3D()
      const quad = new QuadMesh()
      quad.size = new Vector2(1, 0.5)
      model.mesh = quad
      room.node.add_child(model)
      const target = ref<MeshInstance3D | null>(null)
      let clicks = 0
      await room.show(() =>
        h(Screen3D, { target: target.value, resolution: [400, 200] }, () => [
          h(Button, { style: { width: 400, height: 200 }, onClick: () => clicks++ }, () => 'x'),
        ]),
      )
      const middle = room.camera.unproject_position(new Vector3(0, 0, 0))
      room.click(middle)
      equal(clicks, 0, 'without a model')
      target.value = model
      await frames(3)
      room.click(middle)
      equal(clicks, 1, 'on the model')
      assert(model.get_surface_override_material(0), 'the model has no picture')
      room.leave()
      await frames(2)
      assert(model.is_inside_tree() && !model.get_surface_override_material(0), 'the model kept the picture')
      room.click(middle)
      equal([clicks, room.gameSaw().endsWith('+button1 -button1')], [1, true], 'after the unmount')
    }),
  ],
])
