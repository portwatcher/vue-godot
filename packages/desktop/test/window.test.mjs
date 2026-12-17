import assert from 'node:assert/strict'
import test from 'node:test'
import { godot, installManualScheduler, installNative, resetAll, state } from './helpers.mjs'

const desktop = await import('../dist/index.js')

function setup() {
  const tree = resetAll()
  const clock = installManualScheduler()
  const native = installNative()
  state().project['display/window/per_pixel_transparency/allowed'] = true
  state().project['display/window/subwindows/embed_subwindows'] = false
  desktop.resetMainDesktopWindow()
  return { tree, clock, native }
}

test('openDesktopWindow applies flags and a point frame in pixels', () => {
  const { tree, native } = setup()
  const win = desktop.openDesktopWindow({
    title: 'Pet',
    size: { width: 300, height: 450 },
    position: 'bottom-right',
    margin: 16,
    transparent: true,
    borderless: true,
    alwaysOnTop: true,
    focus: 'never',
    allSpaces: true,
  })
  const node = win.node
  assert.equal(tree.root.children[0], node)
  assert.equal(node.title, 'Pet')
  assert.deepEqual([node.size.x, node.size.y], [600, 900])
  assert.deepEqual([node.position.x, node.position.y], [(1728 - 316) * 2, 76 + (1079 - 466) * 2])
  assert.equal(node.transparent && node.transparent_bg && node.borderless && node.always_on_top && node.unfocusable, true)
  assert.equal(node.content_scale_factor, 2)
  assert.equal(node.visible, true)
  assert.deepEqual(native.called('set_window_all_spaces').at(-1), ['set_window_all_spaces', 1001, true])
  assert.deepEqual(win.getFrame(), { screen: 0, x: 1412, y: 613, width: 300, height: 450 })
  win.setFrame({ x: 10, y: 20 })
  assert.deepEqual([node.position.x, node.position.y], [20, 76 + 40])
  win.dispose()
  assert.deepEqual(native.called('set_window_all_spaces').at(-1), ['set_window_all_spaces', 1001, false])
})

test('an all-Spaces window gets the non-activating style before it joins all Spaces, at every show', () => {
  const { native } = setup()
  const order = () =>
    native.calls
      .filter(([name]) => name === 'set_window_nonactivating' || name === 'set_window_all_spaces')
      .map(([name, , enabled]) => `${name}:${enabled}`)
  const pairs = (calls) => calls.length > 0 && calls.length % 2 === 0 && calls.every((call, index) =>
    call === (index % 2 === 0 ? 'set_window_nonactivating:true' : 'set_window_all_spaces:true'))
  const win = desktop.openDesktopWindow({ size: { width: 300, height: 450 }, focus: 'on-demand', allSpaces: true })
  // The add-on orders the window in again when it joins all Spaces; macOS then
  // decides whether it may float over another app's full-screen Space.
  assert.ok(pairs(order()), order().join(', '))
  native.calls.length = 0
  win.hide()
  win.show() // Godot creates a new native window on show
  assert.ok(pairs(order()), order().join(', '))
  win.dispose()
})

test('an all-Spaces window is prepared for the accessory switch before Godot makes its native window', () => {
  const { native } = setup()
  const order = () =>
    native.calls
      .map(([name]) => name)
      .filter((name) => ['prepare_all_spaces_show', 'set_window_nonactivating', 'set_window_all_spaces'].includes(name))
  const win = desktop.openDesktopWindow({ size: { width: 300, height: 450 }, focus: 'never', allSpaces: true })
  win.hide()
  native.calls.length = 0
  let preparedBeforeShow = false
  const show = win.node.show.bind(win.node)
  win.node.show = () => {
    preparedBeforeShow = native.called('prepare_all_spaces_show').length === 1
    show()
  }
  win.show()
  assert.ok(preparedBeforeShow)
  assert.equal(order()[0], 'prepare_all_spaces_show')
  assert.ok(order().includes('set_window_all_spaces'))
  // Each new native window is marked as one the app can make anew.
  assert.deepEqual(native.called('set_window_recreatable').at(-1), ['set_window_recreatable', win.handle, true])

  // show() on a window that is already visible makes no native window: no switch.
  native.calls.length = 0
  win.show()
  win.show({ activate: true })
  assert.equal(native.called('prepare_all_spaces_show').length, 0)

  // The fallback new native window is prepared the same way.
  native.calls.length = 0
  native.emit('window_space_placement', win.handle, { status: 'recreate', attempts: 3, accessory_switch: true })
  assert.equal(order()[0], 'prepare_all_spaces_show')
  win.dispose()

  // Without allSpaces: nothing to prepare.
  native.calls.length = 0
  const plain = desktop.openDesktopWindow({ size: { width: 200, height: 200 }, focus: 'never' })
  plain.hide()
  plain.show()
  assert.equal(native.called('prepare_all_spaces_show').length, 0)
  plain.dispose()

  // The main window cannot be made anew: never marked.
  native.calls.length = 0
  const main = desktop.getMainDesktopWindow({ allSpaces: true })
  main.show()
  assert.equal(native.called('set_window_recreatable').length, 0)
  assert.ok(native.called('set_window_all_spaces').length > 0)
})

test('a window the add-on cannot place gets a new native window, without visibility events; a failure warns once', () => {
  const { native } = setup()
  const win = desktop.openDesktopWindow({ title: 'Pet', size: { width: 300, height: 450 }, focus: 'never', allSpaces: true })
  const seen = []
  win.onVisibilityChange((visible) => seen.push(visible))
  const toggles = []
  win.node.visibility_changed.connect(new godot.Callable(() => toggles.push(win.node.visible)))
  const handle = win.handle
  native.calls.length = 0
  native.emit('window_space_placement', handle, { status: 'recreate', attempts: 3, accessory_switch: true })
  // Godot destroys the native window on hide and makes a new one on show.
  assert.deepEqual(toggles, [false, true])
  assert.deepEqual(seen, [])
  assert.equal(win.visible, true)
  assert.deepEqual(native.called('set_window_all_spaces').at(-1), ['set_window_all_spaces', handle, true])

  // Another window's report, or one that arrives for an old native window: ignored.
  native.calls.length = 0
  native.emit('window_space_placement', handle + 1, { status: 'recreate' })
  assert.deepEqual(toggles, [false, true])
  assert.equal(native.called('set_window_all_spaces').length, 0)

  const warnings = []
  const original = console.warn
  console.warn = (message) => warnings.push(String(message))
  try {
    native.emit('window_space_placement', handle, { status: 'failed', attempts: 3, accessory_switch: true })
    native.emit('window_space_placement', handle, { status: 'failed', attempts: 3, accessory_switch: true })
    native.emit('window_space_placement', handle, { status: 'placed', attempts: 2 })
  } finally {
    console.warn = original
  }
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /"Pet" off the active Space .* after 3 tries and a switch to the accessory policy/)
  win.dispose()
  assert.equal(native.listeners('window_space_placement'), 0)
})

test('the main window hides for real through the add-on and reports visibility', () => {
  const { tree, native } = setup()
  const main = desktop.getMainDesktopWindow({ pauseWhenHidden: true, pauseTargets: [tree.root] })
  assert.equal(main, desktop.getMainDesktopWindow(), 'one controller per main window')
  const seen = []
  main.onVisibilityChange((visible) => seen.push(visible))
  main.hide()
  assert.equal(main.visible, false)
  assert.deepEqual(native.called('order_out_window').at(-1), ['order_out_window', 1000])
  assert.equal(tree.root.process_mode, 4)
  main.show()
  assert.equal(main.visible, true)
  assert.deepEqual(native.called('order_front_window').at(-1), ['order_front_window', 1000, false])
  assert.equal(tree.root.process_mode, 0)
  assert.deepEqual(seen, [false, true])
})

test('without real hide the main window is minimized', () => {
  setup()
  installNative({}, [])
  desktop.resetMainDesktopWindow()
  const main = desktop.getMainDesktopWindow()
  main.hide()
  assert.equal(state().display.modes[0], 1)
  main.show()
  assert.equal(state().display.modes[0], 0)
})

test('remembered frames are saved on move and restored next time', () => {
  const { clock } = setup()
  const store = desktop.createMemoryWindowStateStore()
  const first = desktop.openDesktopWindow({ size: { width: 200, height: 100 }, position: 'center', remember: 'pet', rememberStore: store })
  first.setFrame({ x: 100, y: 200 })
  clock.tick(1000)
  assert.equal(store.load('pet').x, 100)
  assert.equal(store.load('pet').screenKey, '0:1728x1117')
  first.dispose()
  const second = desktop.openDesktopWindow({ size: { width: 200, height: 100 }, position: 'center', remember: 'pet', rememberStore: store })
  assert.deepEqual(second.getFrame(), { screen: 0, x: 100, y: 200, width: 200, height: 100 })
  assert.deepEqual(desktop.parseWindowState('{"a":{"screen":0,"x":1,"y":2,"width":3,"height":4,"screenKey":"k"},"b":{"x":"bad"}}'), {
    a: { screen: 0, x: 1, y: 2, width: 3, height: 4, screenKey: 'k' },
  })
  assert.deepEqual(desktop.parseWindowState('not json'), {})
})

test('on-demand keyboard: key only while a text field is active, focus handed back', () => {
  const { clock, native } = setup()
  const frames = clock
  const win = desktop.openDesktopWindow({ size: { width: 300, height: 200 }, focus: 'on-demand' })
  const node = win.node
  assert.equal(node.unfocusable, true)
  const field = new godot.LineEdit()
  field.window = node
  const changes = []
  win.keyboard.onChange((active, detail) => changes.push([active, detail.restoredApp ?? null]))
  // A click on a button does not take the keyboard.
  node.focus(new godot.BaseButton())
  assert.equal(win.keyboard.active, false)
  // The user clicks the text field.
  node.focus(field)
  assert.equal(win.keyboard.active, true)
  assert.equal(node.unfocusable, false)
  assert.deepEqual(native.called('begin_keyboard_input').at(-1), ['begin_keyboard_input', 1001])
  frames.flushFrames()
  assert.equal(field.editCalls, 1, 'the LineEdit enters editing so Return submits')
  // Return submits: the field releases the focus on the next frame, the window gives the keyboard back.
  field.text_submitted.emit('hello')
  frames.flushFrames()
  assert.equal(win.keyboard.active, false)
  assert.equal(node.unfocusable, true)
  assert.deepEqual(native.called('end_keyboard_input').at(-1), ['end_keyboard_input', 1001, true])
  // Escape dismisses as well.
  node.focus(field)
  node.window_input.emit(new godot.InputEventKey(4194305, true))
  frames.flushFrames()
  assert.equal(win.keyboard.active, false)
  // Clicking into another app: no focus restore.
  node.focus(field)
  native.emit('app_activation_changed', false)
  assert.equal(win.keyboard.active, false)
  assert.deepEqual(native.called('end_keyboard_input').at(-1), ['end_keyboard_input', 1001, false])
  assert.deepEqual(changes, [
    [true, null],
    [false, 'com.example.editor'],
    [true, null],
    [false, 'com.example.editor'],
    [true, null],
    [false, null],
  ])
  // A click elsewhere in the window dismisses the field.
  node.focus(field)
  node.hovered = null
  node.window_input.emit(new godot.InputEventMouseButton(1, true, 5, 5))
  frames.flushFrames()
  assert.equal(win.keyboard.active, false)
  // Mode never: text fields do not make the window key.
  win.setFlags({ focus: 'never' })
  node.focus(field)
  assert.equal(win.keyboard.active, false)
})

test('drag starts past the threshold on non-interactive areas; a still press is a click', () => {
  const { tree } = setup()
  const win = desktop.openDesktopWindow({ size: { width: 300, height: 200 } })
  const node = win.node
  const clicks = []
  const stop = desktop.enableWindowDrag(win, { thresholdPt: 3, onClick: (position) => clicks.push(position) })
  state().display.mouse = { x: 100, y: 100 }
  const startX = node.position.x
  node.window_input.emit(new godot.InputEventMouseButton(1, true, 10, 10))
  state().display.mouse = { x: 104, y: 100 }
  node.window_input.emit(new godot.InputEventMouseMotion())
  assert.deepEqual(state().display.drags, [], 'below 3 pt × 2 px')
  state().display.mouse = { x: 110, y: 100 }
  node.window_input.emit(new godot.InputEventMouseMotion())
  assert.deepEqual(state().display.drags, [1])
  // The system moves the window from here on; the 10 px moved so far are applied first.
  assert.equal(node.position.x, startX + 10, 'the pressed point stays under the mouse')
  node.window_input.emit(new godot.InputEventMouseButton(1, false, 10, 10))
  // One motion event that carries the whole distance (a flick, or a harness with few events).
  const jumpFrom = [node.position.x, node.position.y]
  state().display.mouse = { x: 300, y: 300 }
  node.window_input.emit(new godot.InputEventMouseButton(1, true, 20, 20))
  state().display.mouse = { x: 240, y: 260 }
  node.window_input.emit(new godot.InputEventMouseMotion())
  assert.deepEqual(state().display.drags, [1, 1])
  assert.deepEqual([node.position.x, node.position.y], [jumpFrom[0] - 60, jumpFrom[1] - 40])
  node.window_input.emit(new godot.InputEventMouseButton(1, false, 20, 20))
  assert.deepEqual(clicks, [])
  node.window_input.emit(new godot.InputEventMouseButton(1, true, 12, 13))
  node.window_input.emit(new godot.InputEventMouseButton(1, false, 12, 13))
  assert.deepEqual(clicks, [{ x: 12, y: 13 }])
  // Presses on interactive controls belong to them.
  node.hovered = new godot.BaseButton()
  node.window_input.emit(new godot.InputEventMouseButton(1, true, 10, 10))
  state().display.mouse = { x: 200, y: 200 }
  node.window_input.emit(new godot.InputEventMouseMotion())
  assert.equal(state().display.drags.length, 2)
  // Without system drag support the window follows the mouse.
  node.hovered = null
  state().display.features.delete(27)
  node.position = new godot.Vector2i(50, 60)
  state().display.mouse = { x: 0, y: 0 }
  node.window_input.emit(new godot.InputEventMouseButton(1, true, 1, 1))
  state().display.mouse = { x: 30, y: 40 }
  node.window_input.emit(new godot.InputEventMouseMotion())
  assert.deepEqual([node.position.x, node.position.y], [80, 100])
  stop()
  assert.equal(node.window_input.count, 0)
  void tree
})

test('settings rules: transparency, separate windows, Windows renderer', () => {
  const issues = desktop.desktopSettingIssues(
    {
      perPixelTransparencyAllowed: false,
      embedSubwindows: true,
      rootTransparent: false,
      rootTransparentBackground: false,
      windowsRenderingDriver: 'vulkan',
      renderingMethod: 'mobile',
    },
    { transparent: true, extraWindows: true, rootTransparent: true },
  )
  assert.deepEqual(
    issues.map((issue) => [issue.severity, issue.setting]),
    [
      ['error', 'display/window/per_pixel_transparency/allowed'],
      ['error', 'display/window/subwindows/embed_subwindows'],
      ['warning', 'display/window/size/transparent'],
      ['warning', 'rendering/rendering_device/driver.windows'],
    ],
  )
  assert.deepEqual(
    desktop.desktopSettingIssues(
      { perPixelTransparencyAllowed: true, embedSubwindows: false, rootTransparent: true, rootTransparentBackground: true, windowsRenderingDriver: 'd3d12', renderingMethod: 'mobile' },
      { transparent: true, extraWindows: true, rootTransparent: true },
    ),
    [],
  )
})

test('power policy supports per-window activeFps (0 = display refresh rate when main window is open)', () => {
  resetAll()
  installNative()
  const clock = installManualScheduler()
  const main = desktop.getMainDesktopWindow()
  const pet = desktop.openDesktopWindow({ size: { width: 200, height: 400 } })
  const policy = desktop.createPowerPolicy({ activeFps: 30, idleFps: 2 })
  policy.addWindow(main, { activeFps: 0 })
  policy.addWindow(pet, { activeFps: 30 })
  assert.equal(state().engine.max_fps, 0, 'main window visible -> uncapped display rate')
  main.hide()
  assert.equal(state().engine.max_fps, 30, 'only pet visible -> 30 fps cap')
  pet.hide()
  clock.tick(1000)
  assert.equal(state().engine.max_fps, 2, 'all hidden -> idle fps')
  main.show()
  assert.equal(state().engine.max_fps, 0, 'main window shown again -> display rate')
  policy.dispose()
})

test('on-demand keyboard uses non-activating NSPanel without activating app or switching Spaces', () => {
  resetAll()
  const frames = installManualScheduler()
  const native = installNative({}, ['all-spaces', 'keyboard-input', 'nonactivating-input-panel', 'nonactivating-window'])
  const win = desktop.openDesktopWindow({ size: { width: 300, height: 520 }, focus: 'on-demand' })
  const node = win.node
  node.content_scale_factor = 2
  const field = new godot.LineEdit()
  field.window = node
  field.globalOrigin = new godot.Vector2(36, 880)
  field.size = new godot.Vector2(528, 68)
  field.placeholder_text = 'Write a reply'
  field.max_length = 200
  const submitted = []
  field.text_submitted.connect(new godot.Callable((text) => submitted.push(text)))

  const changes = []
  win.keyboard.onChange((active, detail) => changes.push([active, detail.restoredApp ?? null]))

  // Focusing the LineEdit opens the non-activating NSPanel, keeping window unfocusable and never calling begin_keyboard_input.
  node.focus(field)
  frames.flushFrames()
  assert.equal(win.keyboard.active, true)
  assert.equal(node.unfocusable, true, 'GodotWindow stays unfocusable')
  assert.equal(field.editCalls, 0, 'Godot LineEdit does not start its own editor while NSPanel handles text')
  assert.equal(native.called('begin_keyboard_input').length, 0, 'app is never activated')
  const beginCall = native.called('begin_input_panel').at(-1)
  assert.equal(beginCall[1], 1001)
  assert.equal(beginCall[2].x, 18)
  assert.equal(beginCall[2].y, 440)
  assert.equal(beginCall[2].width, 264)
  assert.equal(beginCall[2].height, 34)
  assert.equal(beginCall[2].placeholder, 'Write a reply')
  assert.equal(beginCall[2].max_length, 200)
  assert.equal(field.themeColors.get('font_color')?.a, 0, 'LineEdit glyphs hidden while NSPanel draws text')

  // Typing in NSPanel syncs text back to LineEdit.
  native.emit('input_panel_changed', 1, '你好')
  assert.equal(field.text, '你好')

  // Pressing Enter submits text to LineEdit, restores glyphs, closes panel without calling end_keyboard_input.
  native.emit('input_panel_submitted', 1, '你好世界')
  assert.equal(win.keyboard.active, false)
  assert.equal(field.text, '你好世界')
  assert.deepEqual(submitted, ['你好世界'])
  assert.equal(field.has_theme_color_override('font_color'), false, 'LineEdit glyphs restored after submit')
  assert.equal(native.called('end_keyboard_input').length, 0, 'no app focus hand-off or Space switch')

  // Escape / resign closes panel cleanly.
  node.focus(field)
  assert.equal(win.keyboard.active, true)
  native.emit('input_panel_ended', 2, 'escape')
  assert.equal(win.keyboard.active, false)
  assert.equal(field.has_theme_color_override('font_color'), false)

  // Unmounting the LineEdit closes the active panel.
  node.focus(field)
  assert.equal(win.keyboard.active, true)
  field.tree_exited.emit()
  assert.equal(win.keyboard.active, false)
  assert.deepEqual(native.called('end_input_panel').at(-1), ['end_input_panel', 3])
  assert.deepEqual(changes, [
    [true, null],
    [false, null],
    [true, null],
    [false, null],
    [true, null],
    [false, null],
  ])
})
