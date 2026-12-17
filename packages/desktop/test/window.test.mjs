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
  desktop.resetMainDesktopWindow()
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

test('non-activating NSPanel covers the exact field screen rectangle for content scale 1 and 2 (points and pixels)', () => {
  // Case 1: Retina 2x display (maxScale=2), default contentScale='points' (content_scale_factor=2).
  // LineEdit global rect is already in viewport points (18, 440, 264, 34).
  resetAll()
  desktop.resetMainDesktopWindow()
  const nativePoints2x = installNative({}, ['all-spaces', 'keyboard-input', 'nonactivating-input-panel', 'nonactivating-window'])
  const winPoints2x = desktop.openDesktopWindow({ size: { width: 300, height: 520 }, focus: 'on-demand', contentScale: 'points' })
  assert.equal(winPoints2x.node.content_scale_factor, 2)
  const f1 = new godot.LineEdit()
  f1.window = winPoints2x.node
  f1.globalOrigin = new godot.Vector2(18, 440)
  f1.size = new godot.Vector2(264, 34)
  f1.themeFontSize = 14
  f1.themePadding = { left: 12, right: 12, top: 8, bottom: 8 }
  winPoints2x.node.focus(f1)
  const call1 = nativePoints2x.called('begin_input_panel').at(-1)[2]
  assert.deepEqual(
    { x: call1.x, y: call1.y, width: call1.width, height: call1.height, font_size: call1.font_size, padding_left: call1.padding_left },
    { x: 18, y: 440, width: 264, height: 34, font_size: 14, padding_left: 12 },
    'Retina 2x with contentScale=points maps viewport points 1:1 to AppKit points',
  )

  // Case 2: Retina 2x display (maxScale=2), contentScale='pixels' (content_scale_factor=1).
  // LineEdit global rect is in pixels (36, 880, 528, 68) -> AppKit points (18, 440, 264, 34).
  resetAll()
  desktop.resetMainDesktopWindow()
  const nativePixels2x = installNative({}, ['all-spaces', 'keyboard-input', 'nonactivating-input-panel', 'nonactivating-window'])
  const winPixels2x = desktop.openDesktopWindow({ size: { width: 300, height: 520 }, focus: 'on-demand', contentScale: 'pixels' })
  assert.equal(winPixels2x.node.content_scale_factor, 1)
  const f2 = new godot.LineEdit()
  f2.window = winPixels2x.node
  f2.globalOrigin = new godot.Vector2(36, 880)
  f2.size = new godot.Vector2(528, 68)
  f2.themeFontSize = 28
  f2.themePadding = { left: 24, right: 24, top: 16, bottom: 16 }
  winPixels2x.node.focus(f2)
  const call2 = nativePixels2x.called('begin_input_panel').at(-1)[2]
  assert.deepEqual(
    { x: call2.x, y: call2.y, width: call2.width, height: call2.height, font_size: call2.font_size, padding_left: call2.padding_left },
    { x: 18, y: 440, width: 264, height: 34, font_size: 14, padding_left: 12 },
    'Retina 2x with contentScale=pixels divides pixel rect and font/padding by display scale 2',
  )

  // Case 3: Standard 1x display (maxScale=1), contentScale='points' (content_scale_factor=1).
  resetAll()
  desktop.resetMainDesktopWindow()
  state().display.maxScale = 1
  state().display.screens = [{ position: [0, 0], size: [1920, 1080], usable: [0, 25, 1920, 1055], scale: 1, dpi: 96 }]
  const native1x = installNative({}, ['all-spaces', 'keyboard-input', 'nonactivating-input-panel', 'nonactivating-window'])
  const win1x = desktop.openDesktopWindow({ size: { width: 300, height: 520 }, focus: 'on-demand', contentScale: 'points' })
  assert.equal(win1x.node.content_scale_factor, 1)
  const f3 = new godot.LineEdit()
  f3.window = win1x.node
  f3.globalOrigin = new godot.Vector2(18, 440)
  f3.size = new godot.Vector2(264, 34)
  f3.themeFontSize = 14
  f3.themePadding = { left: 12, right: 12, top: 8, bottom: 8 }
  win1x.node.focus(f3)
  const call3 = native1x.called('begin_input_panel').at(-1)[2]
  assert.deepEqual(
    { x: call3.x, y: call3.y, width: call3.width, height: call3.height, font_size: call3.font_size, padding_left: call3.padding_left },
    { x: 18, y: 440, width: 264, height: 34, font_size: 14, padding_left: 12 },
    'Standard 1x display maps viewport points 1:1 to AppKit points',
  )
})

test('on-demand NSPanel emits text_changed (v-model), handles focus switches, secret/editable, resize without text overwrite, and setFlags', () => {
  resetAll()
  desktop.resetMainDesktopWindow()
  const frames = installManualScheduler()
  const native = installNative({}, ['all-spaces', 'keyboard-input', 'nonactivating-input-panel', 'nonactivating-window'])
  const win = desktop.openDesktopWindow({ size: { width: 300, height: 520 }, focus: 'on-demand' })
  const node = win.node

  const fieldA = new godot.LineEdit()
  fieldA.window = node
  fieldA.globalOrigin = new godot.Vector2(18, 440)
  fieldA.size = new godot.Vector2(264, 34)
  fieldA.placeholder_text = 'Write a reply'
  fieldA.max_length = 200
  const changedA = []
  const submittedA = []
  const order = []
  fieldA.text_changed.connect(new godot.Callable((text) => { changedA.push(text); order.push(`changed:${text}`) }))
  fieldA.text_submitted.connect(new godot.Callable((text) => {
    submittedA.push(text)
    order.push(`submitted:${text}`)
    // Simulate a submit handler freeing the field (must not throw).
    fieldA.freed = true
  }))
  win.keyboard.onChange((active) => order.push(`active:${active}`))

  // Normal (activating) windows never open the non-activating NSPanel.
  const normalWin = desktop.openDesktopWindow({ size: { width: 400, height: 300 }, focus: 'normal' })
  const normalField = new godot.LineEdit()
  normalField.window = normalWin.node
  normalWin.node.focus(normalField)
  assert.equal(native.called('begin_input_panel').length, 0, 'normal window keeps Godot path')

  // Non-editable LineEdit and TextEdit never open the panel or fallback keyboard input.
  const roLine = new godot.LineEdit()
  roLine.window = node
  roLine.editable = false
  node.focus(roLine)
  assert.equal(win.keyboard.active, false)
  assert.equal(native.called('begin_input_panel').length, 0)
  assert.equal(native.called('begin_keyboard_input').length, 0)

  const roText = new godot.TextEdit()
  roText.window = node
  roText.editable = false
  node.focus(roText)
  assert.equal(win.keyboard.active, false)
  assert.equal(native.called('begin_keyboard_input').length, 0)

  // Focus LineEdit A: opens NSPanel without activating app.
  node.focus(fieldA)
  frames.flushFrames()
  assert.equal(win.keyboard.active, true)
  assert.equal(node.unfocusable, true)
  assert.equal(fieldA.editCalls, 0)
  assert.equal(native.called('begin_keyboard_input').length, 0)
  assert.equal(fieldA.themeColors.get('font_color')?.a, 0)

  // Focus re-render overwriting font_color (as <Input> does): theme_changed re-hides glyphs IMMEDIATELY
  // BEFORE draw fires (no 1-frame double-glyph flash) and preserves new color for restore.
  const focusedColor = new godot.Color(0.9, 0.1, 0.2, 1)
  fieldA.add_theme_color_override('font_color', focusedColor)
  assert.equal(fieldA.themeColors.get('font_color')?.a, 0, 'theme_changed re-hides glyphs before draw')

  // Removing a color override while panel is open keeps glyphs hidden WITHOUT pinning the inherited theme color.
  fieldA.add_theme_color_override('caret_color', new godot.Color(0.3, 0.4, 0.5, 1))
  fieldA.remove_theme_color_override('caret_color')
  assert.equal(fieldA.themeColors.get('caret_color')?.a, 0, 'removed override still re-hidden')

  // setFlags while NSPanel is active must keep node.unfocusable = true.
  win.setFlags({ alwaysOnTop: true })
  assert.equal(node.unfocusable, true, 'setFlags keeps window unfocusable while NSPanel is active')

  // Resizing or moving field sends geometry-only update (NEVER text, which would wipe IME).
  fieldA.globalOrigin = new godot.Vector2(20, 420)
  fieldA.item_rect_changed.emit()
  const updateCall = native.called('update_input_panel').at(-1)
  assert.equal(updateCall[1], 1)
  assert.equal(updateCall[3].x, 20)
  assert.equal(updateCall[3].y, 420)
  assert.equal('text' in updateCall[3], false, 'resize/move update must not carry text')

  // Typing emits text_changed (for v-model).
  native.emit('input_panel_changed', 1, '你好')
  assert.equal(fieldA.text, '你好')
  assert.deepEqual(changedA, ['你好'])

  // Enter emits text_changed (for new text), notify(false) BEFORE text_submitted, and survives freed field.
  native.emit('input_panel_submitted', 1, '你好世界')
  assert.equal(win.keyboard.active, false)
  assert.deepEqual(changedA, ['你好', '你好世界'])
  assert.deepEqual(submittedA, ['你好世界'])
  assert.equal(fieldA.themeColors.get('font_color'), focusedColor, 'latest reactive color restored')
  assert.equal(fieldA.has_theme_color_override('caret_color'), false, 'removed override is not pinned to inherited color')
  assert.ok(order.indexOf('active:false') < order.indexOf('submitted:你好世界'), 'notify(false) precedes text_submitted')
  assert.equal(native.called('end_keyboard_input').length, 0)

  // Secret password field passes secret: true, and focus transitions keep active uninterrupted:
  // Panel -> Panel, Panel -> Fallback, Fallback -> Fallback, Fallback -> Panel -> end.
  const secretField = new godot.LineEdit()
  secretField.window = node
  secretField.secret = true
  const fieldC = new godot.LineEdit()
  fieldC.window = node
  const textD = new godot.TextEdit()
  textD.window = node
  const textE = new godot.TextEdit()
  textE.window = node

  const transitionEvents = []
  const stopTransitions = win.keyboard.onChange((isActive, detail) => {
    transitionEvents.push({ active: isActive, restoredApp: detail.restoredApp })
  })
  // Track every write to node.unfocusable during Panel -> Panel to prove zero focusable frames.
  let unfocusableValue = node.unfocusable
  const unfocusableHistory = []
  Object.defineProperty(node, 'unfocusable', {
    configurable: true,
    get() { return unfocusableValue },
    set(v) { unfocusableValue = v; unfocusableHistory.push(v) },
  })

  node.focus(secretField)
  assert.equal(native.called('begin_input_panel').at(-1)[2].secret, true, 'secret LineEdit passes secret: true')
  assert.equal(secretField.themeColors.get('font_color')?.a, 0)
  assert.deepEqual(transitionEvents, [{ active: true, restoredApp: undefined }])

  // Panel -> Panel (secretField session 2 -> fieldC session 3):
  // Zero spurious onChange(false), zero begin_keyboard_input, node.unfocusable never becomes false.
  unfocusableHistory.length = 0
  node.focus(fieldC)
  assert.equal(native.called('end_input_panel').at(-1)[1], 2)
  assert.equal(secretField.has_theme_color_override('font_color'), false, 'previous field glyphs restored on focus switch')
  assert.equal(native.called('begin_input_panel').at(-1)[2].secret, false)
  assert.equal(fieldC.themeColors.get('font_color')?.a, 0)
  assert.equal(native.called('begin_keyboard_input').length, 0, 'Panel -> Panel never activates app')
  assert.equal(unfocusableHistory.includes(false), false, 'Panel -> Panel never makes Godot window focusable')
  assert.deepEqual(transitionEvents, [{ active: true, restoredApp: undefined }], 'Panel -> Panel emits no spurious onChange')

  // Panel -> Fallback (fieldC session 3 -> TextEdit D): closes panel, starts fallback once, no spurious onChange.
  node.focus(textD)
  assert.equal(native.called('end_input_panel').at(-1)[1], 3)
  assert.equal(fieldC.has_theme_color_override('font_color'), false)
  assert.equal(native.called('begin_keyboard_input').length, 1)
  assert.equal(native.called('end_keyboard_input').length, 0)
  assert.equal(node.unfocusable, false)
  assert.deepEqual(transitionEvents, [{ active: true, restoredApp: undefined }], 'Panel -> Fallback emits no spurious onChange')

  // Fallback -> Fallback (TextEdit D -> TextEdit E): keeps fallback session open without calling end/begin again.
  node.focus(textE)
  assert.equal(native.called('begin_keyboard_input').length, 1, 'Fallback -> Fallback preserves return app (no re-begin)')
  assert.equal(native.called('end_keyboard_input').length, 0, 'Fallback -> Fallback does not wipe return app')
  assert.equal(node.unfocusable, false)
  assert.deepEqual(transitionEvents, [{ active: true, restoredApp: undefined }], 'Fallback -> Fallback emits no spurious onChange')

  // Fallback -> Panel (TextEdit E -> fieldC session 4):
  // Ends the fallback session completely (restoring previous app via end_keyboard_input(handle, true))
  // BEFORE opening the non-activating panel — zero half-held fallback state!
  node.focus(fieldC)
  assert.equal(native.called('end_keyboard_input').length, 1, 'Fallback -> Panel ends fallback session completely')
  assert.equal(native.called('end_keyboard_input')[0][2], true, 'Fallback -> Panel restores previous app before panel opens')
  assert.equal(native.called('begin_input_panel').at(-1)[2].secret, false)
  assert.equal(node.unfocusable, true)
  assert.equal(win.keyboard.holdsWindowFocus, false)

  // Fallback -> Panel -> Fallback (fieldC session 4 -> TextEdit D):
  // Closes panel 4 and calls begin_keyboard_input again so the Godot NSWindow becomes key again (Round 3 #1)!
  node.focus(textD)
  assert.equal(native.called('end_input_panel').at(-1)[1], 4)
  assert.equal(native.called('begin_keyboard_input').length, 2, 'Fallback -> Panel -> Fallback makes Godot window key again')
  assert.equal(node.unfocusable, false)
  assert.equal(win.keyboard.holdsWindowFocus, true)

  // Fallback -> Panel -> resign (user clicks another window of the same app, Round 3 #3):
  // Fallback ended on transition to Panel (call #2), so panel resign NEVER calls end_keyboard_input again
  // and never steals focus from the newly clicked app window!
  node.focus(fieldC)
  assert.equal(native.called('end_keyboard_input').length, 2)
  const panelSessionBeforeResign = native.called('begin_input_panel').length
  native.emit('input_panel_ended', panelSessionBeforeResign, 'resign')
  assert.equal(win.keyboard.active, false)
  assert.equal(native.called('end_keyboard_input').length, 2, 'panel resign never calls end_keyboard_input to steal focus')
  stopTransitions()

  // Hidden / minimized on-demand window refuses both panel and fallback activation (Round 3 #2).
  // Case A: subwindow hidden via node.hide() / win.hide().
  node.focus(fieldC)
  assert.equal(win.keyboard.active, true)
  const sessionBeforeDirectHide = native.called('begin_input_panel').length
  node.hide()
  assert.equal(win.keyboard.active, false, 'direct node.hide() ends active panel via afterVisibilityChange')
  assert.equal(native.called('end_input_panel').at(-1)[1], sessionBeforeDirectHide)
  const panelsBeforeHiddenFocus = native.called('begin_input_panel').length
  const fbBeforeHiddenFocus = native.called('begin_keyboard_input').length
  node.focus(fieldC)
  node.focus(textD)
  assert.equal(win.keyboard.active, false, 'hidden window refuses focus')
  assert.equal(native.called('begin_input_panel').length, panelsBeforeHiddenFocus, 'hidden window opens no panel')
  assert.equal(native.called('begin_keyboard_input').length, fbBeforeHiddenFocus, 'hidden window takes no fallback activation')

  // Case B: main window hidden natively via main.hide() (orderOutWindow: node.visible stays true, main.visible is false!).
  const mainNative = installNative({}, ['all-spaces', 'keyboard-input', 'nonactivating-input-panel', 'nonactivating-window', 'real-hide'])
  desktop.resetMainDesktopWindow()
  const mainWin = desktop.getMainDesktopWindow({ focus: 'on-demand' })
  const mainField = new godot.LineEdit()
  mainField.window = mainWin.node
  mainWin.hide()
  assert.equal(mainWin.visible, false)
  assert.equal(mainWin.node.visible, true)
  mainWin.node.focus(mainField)
  assert.equal(mainWin.keyboard.active, false, 'natively hidden main window refuses panel and fallback')
  assert.equal(mainNative.called('begin_input_panel').length, 0)
  assert.equal(mainNative.called('begin_keyboard_input').length, 0)
  assert.equal(mainWin.node.unfocusable, true)

  // Case C: minimized window refuses panel and fallback.
  mainWin.show()
  state().display.modes[mainWin.id] = godot.DisplayServer.WindowMode.WINDOW_MODE_MINIMIZED
  mainWin.node.focus(mainField)
  assert.equal(mainWin.keyboard.active, false, 'minimized window refuses panel and fallback')
  assert.equal(mainNative.called('begin_input_panel').length, 0)
  assert.equal(mainNative.called('begin_keyboard_input').length, 0)
  state().display.modes[mainWin.id] = 0

  // Case D: native begin_input_panel returns { ok: false, error: 'parent-hidden' } -> MUST NOT fall back to begin_keyboard_input!
  const hiddenPanelNative = installNative(
    { begin_input_panel: () => ({ ok: false, error: 'parent-hidden', session: 0 }) },
    ['all-spaces', 'keyboard-input', 'nonactivating-input-panel', 'nonactivating-window'],
  )
  const winHiddenNative = desktop.openDesktopWindow({ size: { width: 300, height: 520 }, focus: 'on-demand' })
  const fieldHiddenNative = new godot.LineEdit()
  fieldHiddenNative.window = winHiddenNative.node
  winHiddenNative.node.focus(fieldHiddenNative)
  assert.equal(winHiddenNative.keyboard.active, false, 'parent-hidden error must not activate fallback')
  assert.equal(hiddenPanelNative.called('begin_keyboard_input').length, 0, 'parent-hidden must never call begin_keyboard_input')
  assert.equal(winHiddenNative.node.unfocusable, true)

  // Restore standard native mock for win.hide() and native window replacement checks.
  const native2 = installNative({}, ['all-spaces', 'keyboard-input', 'nonactivating-input-panel', 'nonactivating-window'])
  const win2 = desktop.openDesktopWindow({ size: { width: 300, height: 520 }, focus: 'on-demand' })
  const field2 = new godot.LineEdit()
  field2.window = win2.node
  win2.node.focus(field2)
  assert.equal(win2.keyboard.active, true)
  const sessionBeforeHide = native2.called('begin_input_panel').length
  win2.hide()
  assert.equal(win2.keyboard.active, false, 'hiding window ends active panel session')
  assert.equal(native2.called('end_input_panel').at(-1)[1], sessionBeforeHide)

  // Native window replacement (host.onNativeWindow) ends an active panel (Round 2 #7).
  win2.show()
  win2.node.focus(field2)
  assert.equal(win2.keyboard.active, true)
  const sessionBeforeReplace = native2.called('begin_input_panel').length
  const oldHandle = win2.handle
  const winId = win2.id
  const origHide = win2.node.hide.bind(win2.node)
  win2.node.hide = () => {
    origHide()
    state().display.nativeHandles = { [winId]: 99999 }
  }
  native2.emit('window_space_placement', oldHandle, { status: 'recreate', attempts: 1 })
  win2.node.hide = origHide
  assert.equal(win2.keyboard.active, false, 'replacing native window ends active panel session')
  assert.equal(native2.called('end_input_panel').at(-1)[1], sessionBeforeReplace)
})
