import assert from 'node:assert/strict'
import test from 'node:test'
import { ALL_NATIVE_FEATURES, godot, installManualScheduler, installNative, resetAll, state } from './helpers.mjs'

const vue = await import('@vue/runtime-core')
const desktopVue = await import('../dist/vue/index.js')
const desktop = await import('../dist/index.js')

// A minimal renderer over the fake Godot nodes, shaped like runtime-tscn.
function createTestApp(component) {
  const renderer = vue.createRenderer({
    createElement(tag) {
      const classes = { Window: godot.Window, Node: godot.Node, Control: godot.Control, LineEdit: godot.LineEdit }
      return new (classes[tag] ?? godot.Node)()
    },
    insert(child, parent, anchor) {
      child.parent = parent
      if (child instanceof godot.Control) child.window = parent instanceof godot.Window ? parent : parent.window ?? null
      const index = anchor ? parent.children.indexOf(anchor) : -1
      if (index >= 0) parent.children.splice(index, 0, child)
      else parent.children.push(child)
    },
    remove(child) {
      child.parent?.remove_child(child)
    },
    createText: () => new godot.Node(),
    createComment: () => new godot.Node(),
    setText() {},
    setElementText() {},
    parentNode: (node) => node.parent ?? null,
    nextSibling(node) {
      const siblings = node.parent?.children ?? []
      return siblings[siblings.indexOf(node) + 1] ?? null
    },
    patchProp(el, key, _previous, next) {
      el[key] = next
    },
  })
  return renderer.createApp(component)
}

async function flush(clock) {
  for (let i = 0; i < 4; i++) {
    await vue.nextTick()
    clock.flushFrames()
  }
}

test('DesktopWindow creates a hidden Window, configures it, then shows it; v-model follows', async () => {
  const tree = resetAll()
  const clock = installManualScheduler()
  installNative()
  state().project['display/window/subwindows/embed_subwindows'] = false
  desktop.resetMainDesktopWindow()
  const visible = vue.ref(true)
  let ready = null
  const app = createTestApp({
    render: () =>
      vue.h(
        desktopVue.DesktopWindow,
        {
          visible: visible.value,
          'onUpdate:visible': (value) => {
            visible.value = value
          },
          size: { width: 300, height: 200 },
          position: 'top-left',
          borderless: true,
          focus: 'on-demand',
          drag: true,
          onReady: (win) => {
            ready = win
          },
        },
        () => [vue.withDirectives(vue.h('Control'), [[desktopVue.vHitArea, 4]])],
      ),
  })
  app.mount(tree.root)
  await flush(clock)
  const node = tree.root.children[0]
  assert.ok(node instanceof godot.Window)
  assert.equal(ready.node, node)
  assert.equal(node.visible, true)
  assert.equal(node.borderless, true)
  assert.equal(node.unfocusable, true)
  assert.deepEqual([node.size.x, node.size.y], [600, 400])
  assert.ok(node.mouse_passthrough_polygon.size() >= 4, 'v-hit-area shape applied')
  visible.value = false
  await flush(clock)
  assert.equal(node.visible, false)
  node.show()
  await flush(clock)
  assert.equal(visible.value, true, 'a show from elsewhere updates v-model')
  app.unmount()
  assert.equal(node.window_input.count, 0, 'drag listener removed')
})

test('DesktopWindow @wheel: events inside the hit area only, and no listener without @wheel', async () => {
  const tree = resetAll()
  const clock = installManualScheduler()
  installNative()
  state().project['display/window/subwindows/embed_subwindows'] = false
  desktop.resetMainDesktopWindow()
  const wheels = []
  const make = (withWheel) =>
    createTestApp({
      render: () =>
        vue.h(
          desktopVue.DesktopWindow,
          {
            size: { width: 300, height: 200 },
            position: 'top-left',
            ...(withWheel ? { onWheel: (event) => wheels.push(event) } : {}),
          },
          () => [vue.withDirectives(vue.h('Control'), [[desktopVue.vHitArea, 4]])],
        ),
    })
  const app = make(true)
  app.mount(tree.root)
  await flush(clock)
  const node = tree.root.children[0]
  node.window_input.emit(new godot.InputEventPanGesture(0, -32, 10, 10))
  node.window_input.emit(new godot.InputEventPanGesture(0, -32, 500, 300))
  clock.tick(300)
  assert.deepEqual(
    wheels.map((event) => `${event.source}:${event.phase}:${event.steps}`),
    ['trackpad:start:1', 'trackpad:end:0'],
  )
  app.unmount()
  const plain = make(false)
  const before = tree.root.children.length
  plain.mount(tree.root)
  await flush(clock)
  const second = tree.root.children[before]
  assert.equal(second.window_input.count, 0, 'no wheel listener without @wheel')
  plain.unmount()
})

test('DesktopWindow @wheel with the add-on: its own events, inside the hit area only', async () => {
  const tree = resetAll()
  const clock = installManualScheduler()
  const native = installNative({}, [...ALL_NATIVE_FEATURES, 'wheel-phases'])
  state().project['display/window/subwindows/embed_subwindows'] = false
  desktop.resetMainDesktopWindow()
  const wheels = []
  const app = createTestApp({
    render: () =>
      vue.h(
        desktopVue.DesktopWindow,
        { size: { width: 300, height: 200 }, position: 'top-left', onWheel: (event) => wheels.push(event) },
        () => [vue.withDirectives(vue.h('Control'), [[desktopVue.vHitArea, 4]])],
      ),
  })
  app.mount(tree.root)
  await flush(clock)
  const node = tree.root.children[0]
  const handle = native.called('set_window_wheel_events').at(-1)[1]
  assert.deepEqual(native.called('set_window_wheel_events').at(-1), ['set_window_wheel_events', handle, true])
  node.window_input.emit(new godot.InputEventPanGesture(0, -32, 10, 10)) // Godot's copy: ignored
  // Points from the add-on: (5, 5) is inside the area at scale 2, (250, 150) is not.
  native.emit('window_wheel', handle, { kind: 'scroll', precise: true, dx: 0, dy: 32, phase: 'began', momentum: 'none', x: 5, y: 5 })
  native.emit('window_wheel', handle, { kind: 'scroll', precise: true, dx: 0, dy: 32, phase: 'changed', momentum: 'none', x: 250, y: 150 })
  assert.deepEqual(
    wheels.map((event) => `${event.source}:${event.phase}:${event.steps}`),
    ['trackpad:start:1', 'trackpad:end:0'],
  )
  app.unmount()
  assert.deepEqual(native.called('set_window_wheel_events').at(-1), ['set_window_wheel_events', handle, false])
})

test('TrayIcon builds its menu from child components in template order', async () => {
  const tree = resetAll()
  const clock = installManualScheduler()
  installNative()
  const showAbout = vue.ref(false)
  const talk = vue.ref(true)
  const selected = []
  const app = createTestApp({
    render: () =>
      vue.h(desktopVue.TrayIcon, { icon: 'res://icon.svg', tooltip: 'Demo' }, () => [
        vue.h(desktopVue.TrayMenuItem, { label: 'Show', onSelect: () => selected.push('show') }),
        vue.h(desktopVue.TrayMenuCheckbox, {
          label: 'Talk',
          checked: talk.value,
          'onUpdate:checked': (value) => {
            talk.value = value
          },
        }),
        showAbout.value ? vue.h(desktopVue.TrayMenuItem, { label: 'About' }) : null,
        vue.h(desktopVue.TrayMenuSeparator),
        vue.h(desktopVue.TraySubmenu, { label: 'More' }, () => [vue.h(desktopVue.TrayMenuItem, { label: 'Help' })]),
      ]),
  })
  app.mount(tree.root)
  await flush(clock)
  const indicator = Object.values(state().display.indicators)[0]
  const menu = () => godot.NativeMenu.menu(indicator.menu)
  assert.deepEqual(menu().items.map((item) => item.label ?? '-'), ['Show', 'Talk', '-', 'More'])
  assert.equal(godot.NativeMenu.menu(menu().items[3].submenu).items[0].label, 'Help')
  showAbout.value = true
  await flush(clock)
  assert.deepEqual(menu().items.map((item) => item.label ?? '-'), ['Show', 'Talk', 'About', '-', 'More'])
  menu().items[1].callback.call(menu().items[1].tag)
  await flush(clock)
  assert.equal(talk.value, false)
  assert.equal(menu().items[1].checked, false)
  menu().items[0].callback.call(menu().items[0].tag)
  assert.deepEqual(selected, ['show'])
  app.unmount()
  assert.equal(Object.keys(state().display.indicators).length, 0)
})

test('<TrayIcon :template> forwards template mode on mount, reacts to updates, and updates icon+template atomically in one tick', async () => {
  const tree = resetAll()
  const clock = installManualScheduler()
  const native = installNative({}, [...ALL_NATIVE_FEATURES, 'tray-template-icon'])
  const icon = vue.ref('res://tray.svg')
  const isTemplate = vue.ref(true)
  const app = createTestApp({
    render: () => vue.h(desktopVue.TrayIcon, { icon: icon.value, tooltip: 'Npcify', template: isTemplate.value }),
  })
  app.mount(tree.root)
  await flush(clock)
  assert.equal(native.called('set_status_indicator_template').length, 1)
  assert.equal(native.called('set_status_indicator_template')[0][1].template, true)

  // Updating both :icon and :template (true -> false) in the same reactive tick applies
  // the new template=false once without first applying stale template=true to the new icon.
  icon.value = 'res://tray-color.svg'
  isTemplate.value = false
  await flush(clock)
  const calls = native.called('set_status_indicator_template')
  assert.equal(calls.length, 2, 'one combined native call when icon and template change together')
  assert.equal(calls[1][1].template, false)
  const indicator = Object.values(state().display.indicators)[0]
  assert.equal(indicator.icon.path, 'res://tray-color.svg')

  // Updating template alone toggles cleanly.
  isTemplate.value = true
  await flush(clock)
  assert.equal(native.called('set_status_indicator_template').length, 3)
  assert.equal(native.called('set_status_indicator_template')[2][1].template, true)
  app.unmount()
})

test('desktopPlugin registers components and the directive; tags list is lower case', () => {
  const components = []
  const directives = []
  desktopVue.desktopPlugin.install({ component: (name) => components.push(name), directive: (name) => directives.push(name) })
  assert.deepEqual(components, ['DesktopWindow', 'TrayIcon', 'TrayMenuItem', 'TrayMenuCheckbox', 'TrayMenuSeparator', 'TraySubmenu'])
  assert.deepEqual(directives, ['hit-area'])
  assert.deepEqual(
    [...desktopVue.DESKTOP_COMPONENT_TAGS],
    components.map((name) => name.toLowerCase()),
  )
})
