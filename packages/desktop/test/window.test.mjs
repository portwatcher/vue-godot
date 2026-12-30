import assert from 'node:assert/strict'
import test from 'node:test'
import { ALL_NATIVE_FEATURES, godot, installManualScheduler, installNative, resetAll, state } from './helpers.mjs'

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

/** One screen of 1920 x 1080 with Windows at 150 %, where a window has a title bar of 45 pixels. */
function setupWindows() {
  const all = setup()
  Object.assign(state().display, {
    name: 'Windows',
    screens: [{ position: [0, 0], size: [1920, 1080], usable: [0, 0, 1920, 1008], scale: 1, dpi: 144 }],
    maxScale: 1,
    decorations: [11, 45, 11, 11],
  })
  installNative({}, [])
  return all
}
const pixels = ({ node }) => [node.position.x, node.position.y, node.size.x, node.size.y]

test('a window that is too tall keeps its title bar on the screen', () => {
  setupWindows()
  const size = { width: 1040, height: 720 }
  const position = { x: 44 / 1.5, y: 0 }
  const main = desktop.getMainDesktopWindow({ size, position })
  assert.deepEqual(pixels(main), [44, 45, 1560, 963])
  main.setFrame({ y: 0, height: 300 })
  assert.deepEqual(pixels(main), [44, 45, 1560, 450])
  main.resize(size, { anchor: 'bottom' })
  assert.deepEqual(pixels(main), [44, 45, 1560, 963])
  main.resize(size, { keepOnScreen: false })
  assert.deepEqual(pixels(main), [44, 45, 1560, 1080])

  // Without borders the window has the whole usable area.
  assert.deepEqual(pixels(desktop.openDesktopWindow({ size, position, borderless: true })), [44, 0, 1560, 1008])
})

test('the title bar of a new window gets its room when the window is there', () => {
  const { clock } = setupWindows()
  const store = desktop.createMemoryWindowStateStore()
  const options = { size: { width: 400, height: 300 }, position: 'top-left', remember: 'panel', rememberStore: store }
  const win = desktop.openDesktopWindow({ ...options, visible: false })
  assert.deepEqual(pixels(win), [0, 0, 600, 450])
  win.show()
  assert.deepEqual(pixels(win), [0, 45, 600, 450])
  clock.tick(1000)
  assert.equal(store.load('panel'), null, 'the user did not move it')

  // Later the place is the one of the user.
  win.node.position = new godot.Vector2i(-200, 10)
  win.hide()
  win.show()
  assert.deepEqual(pixels(win), [-200, 10, 600, 450])

  // Also one that starts minimized.
  state().display.modes[0] = 1
  const main = desktop.getMainDesktopWindow({ size: options.size, position: 'top-left' })
  assert.deepEqual(pixels(main), [0, 0, 600, 450])
  main.show()
  assert.deepEqual(pixels(main), [0, 45, 600, 450])
})

test('a remembered window does not move from one start to the next', () => {
  const { clock } = setup()
  state().display.decorations = [0, 56, 0, 0]
  const store = desktop.createMemoryWindowStateStore()
  const options = { size: { width: 400, height: 300 }, remember: 'main', rememberStore: store }
  const open = () => desktop.openDesktopWindow(options)
  // The title bar touches the menu bar.
  const first = open()
  first.node.position = new godot.Vector2i(201, 76 + 56)
  clock.tick(1000)
  first.dispose()
  for (let start = 0; start < 3; start++) {
    const win = open()
    assert.deepEqual(pixels(win), [201, 132, 800, 600])
    clock.tick(1000)
    win.dispose()
  }
})

test('the size of the user comes back, and the app sets the size of a window that nobody can resize', () => {
  const { clock } = setup()
  const store = desktop.createMemoryWindowStateStore()
  const size = { width: 400, height: 300 }
  const saved = { screen: 0, x: 100, y: 200, width: 640, height: 480, screenKey: '0:1728x1117' }
  const sizeWith = (flags) => {
    store.save('main', saved)
    const win = desktop.openDesktopWindow({ size, remember: 'main', rememberStore: store, ...flags })
    const { width, height } = win.getFrame()
    win.dispose()
    return [width, height]
  }
  assert.deepEqual(sizeWith({}), [640, 480])
  assert.deepEqual(sizeWith({ resizable: true }), [640, 480])
  assert.deepEqual(sizeWith({ resizable: false }), [400, 300])
  assert.deepEqual(sizeWith({ borderless: true }), [400, 300])

  // The frame of a maximized window is not kept: the next one is not maximized.
  store.save('main', saved)
  const win = desktop.openDesktopWindow({ size, remember: 'main', rememberStore: store })
  state().display.modes[win.id] = 2
  win.node.position = new godot.Vector2i(0, 76)
  win.node.size = new godot.Vector2i(3456, 2158)
  clock.tick(1000)
  assert.equal(store.load('main').width, 640)
  state().display.modes[win.id] = 0
  win.node.size = new godot.Vector2i(1000, 800)
  clock.tick(1000)
  assert.deepEqual([store.load('main').width, store.load('main').height], [500, 400])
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

test('on-demand keyboard: a page takes and gives the keyboard while it keeps the focus of Godot', () => {
  const { clock, native } = setup()
  const win = desktop.openDesktopWindow({ size: { width: 300, height: 200 }, focus: 'on-demand' })
  const { node } = win
  const page = new godot.Control()
  page.window = node
  page.add_user_signal(desktop.KEYBOARD_INPUT_SIGNAL)
  const told = (on) => {
    page.set_meta(desktop.KEYBOARD_INPUT_META, on)
    page.emit_signal(desktop.KEYBOARD_INPUT_SIGNAL)
  }
  const changes = []
  win.keyboard.onChange((active) => changes.push(active))
  // A button of the page.
  node.focus(page)
  clock.flushFrames()
  assert.deepEqual([win.keyboard.active, native.called('begin_keyboard_input').length], [false, 0])
  // Its list opens.
  told(true)
  assert.equal(win.keyboard.active, false, 'the page is in the middle of an event')
  clock.flushFrames()
  assert.deepEqual([win.keyboard.active, node.unfocusable], [true, false])
  // Escape is for the page: it closes the list.
  node.window_input.emit(new godot.InputEventKey(4194305, true))
  clock.flushFrames()
  assert.equal(win.keyboard.active, true)
  // From one field to the next in one event.
  told(false)
  told(true)
  clock.flushFrames()
  assert.deepEqual(changes, [true])
  told(false)
  clock.flushFrames()
  assert.deepEqual([win.keyboard.active, node.unfocusable, page.has_focus()], [false, true, true])
  assert.deepEqual(native.called('end_keyboard_input').at(-1), ['end_keyboard_input', 1001, true])
  // The user goes to another window of this app, so the page closes its list. The app before must not come back over that window.
  told(true)
  clock.flushFrames()
  node.focused = false
  told(false)
  clock.flushFrames()
  assert.deepEqual([win.keyboard.active, node.unfocusable], [false, true])
  assert.deepEqual(native.called('end_keyboard_input').at(-1), ['end_keyboard_input', 1001, false])
  node.focused = true
  // A field of the page already has the keys when the focus of Godot comes.
  node.focus(new godot.BaseButton())
  told(true)
  clock.flushFrames()
  assert.equal(win.keyboard.active, false, 'the focus is not on the page')
  node.focus(page)
  assert.equal(win.keyboard.active, true)
  // The user goes to another app.
  native.emit('app_activation_changed', false)
  assert.deepEqual([win.keyboard.active, page.has_focus()], [false, false])
  win.setFlags({ focus: 'normal' })
  told(true)
  clock.flushFrames()
  assert.deepEqual(changes, [true, false, true, false, true, false])
})

test('on-demand keyboard: it goes back when the mouse button is up, so that the press is a click', () => {
  const { clock, native } = setup()
  const { display } = state()
  const win = desktop.openDesktopWindow({ size: { width: 300, height: 200 }, focus: 'on-demand' })
  const { node } = win
  const page = new godot.Control()
  page.window = node
  page.add_user_signal(desktop.KEYBOARD_INPUT_SIGNAL)
  const told = (on) => {
    page.set_meta(desktop.KEYBOARD_INPUT_META, on)
    page.emit_signal(desktop.KEYBOARD_INPUT_SIGNAL)
  }
  const press = (control) => {
    display.buttons = display.inputButtons = 1
    node.hovered = control
    node.window_input.emit(new godot.InputEventMouseButton(1, true, 5, 5))
  }
  const release = () => {
    display.buttons = display.inputButtons = 0
    node.window_input.emit(new godot.InputEventMouseButton(1, false, 5, 5))
  }
  /** A field of the page has the keys, and the user presses a button of the page. */
  const pressBeside = () => {
    node.focus(page)
    told(true)
    clock.flushFrames()
    assert.equal(win.keyboard.active, true)
    press(page)
    told(false)
  }
  const ended = () => native.called('end_keyboard_input').map((call) => call[2])
  pressBeside()
  // However long the user holds it.
  for (let i = 0; i < 5; i++) clock.flushFrames()
  assert.deepEqual([win.keyboard.active, node.unfocusable, ended()], [true, false, []])
  release()
  assert.equal(win.keyboard.active, true, 'the page is in the middle of the release')
  clock.flushFrames(1)
  assert.deepEqual([win.keyboard.active, node.unfocusable, ended()], [false, true, [true]])
  assert.equal(clock.pendingFrameCount(), 0)
  // The click opens a field: the keyboard stays.
  pressBeside()
  clock.flushFrames()
  release()
  node.focus(page)
  told(true)
  clock.flushFrames()
  assert.deepEqual([win.keyboard.active, ended()], [true, [true]])
  // The system knows of the release some frames before its event is here.
  press(page)
  told(false)
  display.buttons = 0
  clock.flushFrames(3)
  assert.equal(win.keyboard.active, true)
  display.inputButtons = 0
  clock.flushFrames(1)
  assert.deepEqual(ended(), [true, true])
  // The event never comes: the system moved the window with this press.
  pressBeside()
  clock.flushFrames()
  display.buttons = 0
  clock.flushFrames()
  assert.deepEqual([win.keyboard.active, ended()], [false, [true, true, true]])
  // The window hides while the button is down.
  pressBeside()
  clock.flushFrames()
  win.hide()
  assert.deepEqual([win.keyboard.active, ended().length], [false, 4])
  win.show()
  release()
  // The user goes to another app meanwhile, which keeps the keyboard.
  pressBeside()
  clock.flushFrames()
  native.emit('app_activation_changed', false)
  assert.deepEqual([win.keyboard.active, ended().at(-1), ended().length], [false, false, 5])
  release()
  // Controls of Godot: a slider that is dragged after a text field.
  const field = new godot.TextEdit()
  const slider = new godot.Range()
  field.window = slider.window = node
  node.focus(field)
  assert.equal(win.keyboard.active, true)
  press(slider)
  node.focus(slider)
  clock.flushFrames()
  assert.deepEqual([win.keyboard.active, slider.has_focus(), ended().length], [true, false, 5])
  release()
  clock.flushFrames()
  assert.deepEqual([win.keyboard.active, ended().length], [false, 6])
  assert.equal(clock.pendingFrameCount(), 0)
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

test('power policy treats minimized OS windows as not visible (caps pet and allows idle)', () => {
  resetAll()
  desktop.resetMainDesktopWindow()
  installNative()
  const clock = installManualScheduler()
  const main = desktop.getMainDesktopWindow()
  const pet = desktop.openDesktopWindow({ size: { width: 200, height: 400 } })
  const policy = desktop.createPowerPolicy({ activeFps: 30, idleFps: 2 })
  policy.addWindow(main, { activeFps: 0 })
  policy.addWindow(pet, { activeFps: 30 })
  assert.equal(state().engine.max_fps, 0)
  assert.equal(policy.idle, false)

  // User minimizes the main window via OS minimize button / Cmd+M (main.visible stays true).
  state().display.modes[main.id] = godot.DisplayServer.WindowMode.WINDOW_MODE_MINIMIZED
  main.node.focus_exited.emit()
  assert.equal(main.visible, true)
  assert.equal(state().engine.max_fps, 30, 'minimized main window drops cap to pet activeFps (30)')
  assert.equal(policy.idle, false)

  // Hiding the pet while main stays minimized enters idle and stops rendering.
  pet.hide()
  assert.equal(state().rendering.render_loop_enabled, false)
  clock.tick(1000)
  assert.equal(policy.idle, true, 'minimized main + hidden pet enters idle')
  assert.equal(state().engine.max_fps, 2)

  // Un-minimizing main (even without focus_entered, detected by watch poll) restores display rate.
  state().display.modes[main.id] = godot.DisplayServer.WindowMode.WINDOW_MODE_WINDOWED
  clock.tick(500)
  assert.equal(policy.idle, false)
  assert.equal(state().engine.max_fps, 0, 'un-minimizing main restores uncapped display rate')
  assert.equal(state().rendering.render_loop_enabled, true)

  // Minimizing an unfocused main window is also detected by the watch poll.
  state().display.modes[main.id] = godot.DisplayServer.WindowMode.WINDOW_MODE_MINIMIZED
  clock.tick(500)
  assert.equal(state().rendering.render_loop_enabled, false)
  clock.tick(1000)
  assert.equal(policy.idle, true)
  assert.equal(state().engine.max_fps, 2)

  // Headless DisplayServer reports WINDOW_MODE_MINIMIZED for window 0; power policy ignores it.
  state().display.name = 'headless'
  policy.refresh()
  assert.equal(policy.idle, false)
  assert.equal(state().engine.max_fps, 0, 'headless display server must not treat main window as minimized')

  policy.dispose()
})

test('power policy restores immediately on main.show() without activate, native minimize events, and idle grace recovery', () => {
  resetAll()
  desktop.resetMainDesktopWindow()
  const native = installNative({}, [...ALL_NATIVE_FEATURES, 'window-minimize-events'])
  const clock = installManualScheduler()
  const main = desktop.getMainDesktopWindow()
  const policy = desktop.createPowerPolicy({ activeFps: 30, idleFps: 2 })
  policy.addWindow(main, { activeFps: 0 })

  // Native minimize events eliminate the 500 ms poll timer completely.
  assert.equal(clock.timerCount(), 0, 'no polling timer when native window-minimize-events is available')

  // Native miniaturize event immediately drops render loop and starts idle timer.
  state().display.modes[main.id] = godot.DisplayServer.WindowMode.WINDOW_MODE_MINIMIZED
  native.emit('window_minimized_changed', main.handle, true)
  assert.equal(state().rendering.render_loop_enabled, false)
  clock.tick(1000)
  assert.equal(policy.idle, true)
  assert.equal(state().engine.max_fps, 2)

  // Calling main.show() without { activate: true } immediately restores rendering & active FPS (0 ms, no timer tick).
  main.show()
  assert.equal(state().display.modes[main.id], godot.DisplayServer.WindowMode.WINDOW_MODE_WINDOWED)
  assert.equal(policy.idle, false, 'main.show() un-minimizes and leaves idle immediately')
  assert.equal(state().rendering.render_loop_enabled, true)
  assert.equal(state().engine.max_fps, 0)

  // Native deminiaturize event restores immediately from idle.
  state().display.modes[main.id] = godot.DisplayServer.WindowMode.WINDOW_MODE_MINIMIZED
  native.emit('window_minimized_changed', main.handle, true)
  clock.tick(1000)
  assert.equal(policy.idle, true)
  state().display.modes[main.id] = godot.DisplayServer.WindowMode.WINDOW_MODE_WINDOWED
  native.emit('window_minimized_changed', main.handle, false)
  assert.equal(policy.idle, false)
  assert.equal(state().rendering.render_loop_enabled, true)
  assert.equal(state().engine.max_fps, 0)

  // Un-minimizing silently during the idleDelayMs grace period restores render_loop_enabled and activeFps when the timer fires.
  state().display.modes[main.id] = godot.DisplayServer.WindowMode.WINDOW_MODE_MINIMIZED
  native.emit('window_minimized_changed', main.handle, true)
  assert.equal(state().rendering.render_loop_enabled, false)
  assert.equal(state().engine.max_fps, 30)
  state().display.modes[main.id] = godot.DisplayServer.WindowMode.WINDOW_MODE_WINDOWED
  clock.tick(1000)
  assert.equal(policy.idle, false)
  assert.equal(state().rendering.render_loop_enabled, true, 'idle timer recovery re-enables rendering')
  assert.equal(state().engine.max_fps, 0, 'idle timer recovery restores uncapped main FPS')

  policy.dispose()
})

test('power policy disables minimize queries and polling on Wayland, empty display server, and stub WindowMode', () => {
  resetAll()
  desktop.resetMainDesktopWindow()
  installNative()
  const clock = installManualScheduler()
  const main = desktop.getMainDesktopWindow()
  state().display.modes[main.id] = godot.DisplayServer.WindowMode.WINDOW_MODE_MINIMIZED

  for (const server of ['Wayland', '']) {
    state().display.name = server
    const policy = desktop.createPowerPolicy({ activeFps: 30, idleFps: 2 })
    policy.addWindow(main, { activeFps: 0 })
    assert.equal(clock.timerCount(), 0, `no minimize poll timer on display server "${server}"`)
    assert.equal(policy.idle, false)
    assert.equal(state().engine.max_fps, 0)
    policy.dispose()
  }

  // Stub DisplayServer.WindowMode missing WINDOW_MODE_MINIMIZED must never match undefined === undefined.
  state().display.name = 'X11'
  const savedWindowMode = godot.DisplayServer.WindowMode
  const savedModeVal = state().display.modes[main.id]
  try {
    godot.DisplayServer.WindowMode = {}
    state().display.modes[main.id] = undefined
    const policy = desktop.createPowerPolicy({ activeFps: 30, idleFps: 2 })
    policy.addWindow(main, { activeFps: 0 })
    assert.equal(policy.idle, false)
    assert.equal(state().engine.max_fps, 0)
    policy.dispose()
  } finally {
    godot.DisplayServer.WindowMode = savedWindowMode
    state().display.modes[main.id] = savedModeVal
  }
})

test('show() ignores headless minimized mode and un-minimizes minimized non-main DesktopWindows', () => {
  resetAll()
  desktop.resetMainDesktopWindow()
  installNative({}, [...ALL_NATIVE_FEATURES, 'window-minimize-events'])
  const clock = installManualScheduler()

  // 1. In headless mode DisplayServer.window_get_mode(0) reports WINDOW_MODE_MINIMIZED;
  // main.show() when already visible must NOT call window_set_mode or emit onVisibilityChange(true).
  state().display.name = 'headless'
  const main = desktop.getMainDesktopWindow()
  state().display.modes[main.id] = godot.DisplayServer.WindowMode.WINDOW_MODE_MINIMIZED
  const mainVis = []
  main.onVisibilityChange((visible) => mainVis.push(visible))
  const modeCalls = []
  const origSetMode = godot.DisplayServer.window_set_mode
  godot.DisplayServer.window_set_mode = (mode, id) => {
    modeCalls.push([mode, id])
    return origSetMode(mode, id)
  }
  try {
    main.show()
    assert.deepEqual(modeCalls, [], 'headless main.show() must not call window_set_mode')
    assert.deepEqual(mainVis, [], 'headless main.show() must not emit spurious visibility event')

    // Throwing DisplayServer.window_get_mode is safely caught by show().
    state().display.name = 'macOS'
    const origGetMode = godot.DisplayServer.window_get_mode
    godot.DisplayServer.window_get_mode = () => {
      throw new Error('mode unavailable')
    }
    try {
      assert.doesNotThrow(() => main.show())
      assert.deepEqual(modeCalls, [])
      assert.deepEqual(mainVis, [])
    } finally {
      godot.DisplayServer.window_get_mode = origGetMode
    }

    // 2. Minimized non-main DesktopWindow: show() un-minimizes it, emits visibility, and wakes PowerPolicy immediately.
    state().display.name = 'macOS'
    const sub = desktop.openDesktopWindow({ size: { width: 200, height: 200 } })
    const subVis = []
    sub.onVisibilityChange((visible) => subVis.push(visible))
    const policy = desktop.createPowerPolicy({ activeFps: 30, idleFps: 2, windows: [sub] })
    state().display.modes[sub.id] = godot.DisplayServer.WindowMode.WINDOW_MODE_MINIMIZED
    policy.refresh()
    clock.tick(1000)
    assert.equal(policy.idle, true)
    assert.equal(state().rendering.render_loop_enabled, false)

    sub.show()
    assert.equal(state().display.modes[sub.id], godot.DisplayServer.WindowMode.WINDOW_MODE_WINDOWED)
    assert.deepEqual(subVis, [true], 'un-minimizing non-main window emits onVisibilityChange(true)')
    assert.equal(policy.idle, false, 'PowerPolicy wakes immediately when minimized non-main window calls show()')
    assert.equal(state().rendering.render_loop_enabled, true)

    policy.dispose()
    sub.dispose()
  } finally {
    godot.DisplayServer.window_set_mode = origSetMode
  }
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

  // Panel -> Fallback (fieldC session 3 -> TextEdit D):
  // Final ruling: NO in-place cross-kind move. Ends the active panel session completely,
  // defers focus release from TextEdit D until nextFrame (so focus_entered precedes focus_exited),
  // and starts nothing; the next click starts fallback normally!
  const textDFocusOrder = []
  textD.focus_entered.connect(new godot.Callable(() => textDFocusOrder.push('enter')))
  textD.focus_exited.connect(new godot.Callable(() => textDFocusOrder.push('exit')))
  node.focus(textD)
  assert.equal(native.called('end_input_panel').at(-1)[1], 3)
  assert.equal(fieldC.has_theme_color_override('font_color'), false)
  assert.equal(win.keyboard.active, false, 'Panel -> Fallback ends session instead of moving in place')
  assert.equal(native.called('begin_keyboard_input').length, 0, 'Panel -> Fallback starts nothing')
  assert.equal(node.unfocusable, true)
  frames.flushFrames()
  assert.equal(textD.has_focus(), false, 'Panel -> Fallback releases focus from the new field after one frame')
  assert.deepEqual(textDFocusOrder, ['enter', 'exit'], 'TextEdit focus_entered precedes focus_exited')
  assert.deepEqual(transitionEvents, [
    { active: true, restoredApp: undefined },
    { active: false, restoredApp: undefined },
  ])

  // User's next click on TextEdit D starts a fresh fallback session by the normal begin path.
  // Round 4 #1: assert node.unfocusable is ALREADY false BEFORE begin_keyboard_input runs!
  let unfocusableDuringBeginKeyboard = null
  const origBeginKeyboard = state().singletons.VueGodotDesktop.begin_keyboard_input
  state().singletons.VueGodotDesktop.begin_keyboard_input = (h) => {
    unfocusableDuringBeginKeyboard = node.unfocusable
    return origBeginKeyboard(h)
  }
  transitionEvents.length = 0
  node.focus(textD)
  state().singletons.VueGodotDesktop.begin_keyboard_input = origBeginKeyboard
  assert.equal(unfocusableDuringBeginKeyboard, false, 'node.unfocusable must be false BEFORE begin_keyboard_input runs')
  assert.equal(win.keyboard.active, true)
  assert.equal(win.keyboard.holdsWindowFocus, true)
  assert.equal(native.called('begin_keyboard_input').length, 1)
  assert.equal(node.unfocusable, false)

  // Fallback -> Fallback (TextEdit D -> TextEdit E): same kind keeps active session and return app.
  node.focus(textE)
  assert.equal(native.called('begin_keyboard_input').length, 1, 'Fallback -> Fallback preserves return app (no re-begin)')
  assert.equal(native.called('end_keyboard_input').length, 0, 'Fallback -> Fallback does not wipe return app')
  assert.equal(node.unfocusable, false)
  assert.deepEqual(transitionEvents, [{ active: true, restoredApp: undefined }], 'Fallback -> Fallback emits no spurious onChange')

  // Fallback -> Panel (TextEdit E -> fieldC):
  // Final ruling (Round 4 #2, Round 5 #1): NO in-place cross-kind move. Ends fallback completely via
  // end_keyboard_input(handle, true), defers focus release from fieldC so LineEdit NOTIFICATION_FOCUS_ENTER
  // never re-grabs focus or opens a panel in place, and releases focus after one frame!
  const panelsBeforeCross = native.called('begin_input_panel').length
  node.focus(fieldC)
  assert.equal(win.keyboard.active, false, 'Fallback -> Panel ends fallback instead of racing panel with async activation')
  assert.equal(native.called('end_keyboard_input').length, 1, 'Fallback -> Panel ends fallback by normal end path')
  assert.equal(native.called('end_keyboard_input')[0][2], true)
  assert.equal(native.called('begin_input_panel').length, panelsBeforeCross, 'Fallback -> Panel starts no panel in place')
  assert.equal(node.unfocusable, true)
  frames.flushFrames()
  assert.equal(fieldC.has_focus(), false, 'Fallback -> Panel releases focus from fieldC after one frame')
  assert.equal(native.called('begin_input_panel').length, panelsBeforeCross, 'Fallback -> Panel still starts no panel after frame')

  // User's next click on fieldC starts a clean panel session (zero half-held fallback state).
  node.focus(fieldC)
  assert.equal(win.keyboard.active, true)
  assert.equal(win.keyboard.holdsWindowFocus, false)
  assert.equal(native.called('begin_input_panel').length, panelsBeforeCross + 1)
  const panelSessionBeforeResign = native.called('begin_input_panel').length
  native.emit('input_panel_ended', panelSessionBeforeResign, 'resign')
  assert.equal(win.keyboard.active, false)
  assert.equal(native.called('end_keyboard_input').length, 1, 'panel resign never calls end_keyboard_input')
  stopTransitions()

  // Round 4 #1: when native begin_keyboard_input fails with window-hidden, node.unfocusable MUST restore to true!
  let unfocusableDuringHiddenKb = null
  const winHiddenKbNative = installNative(
    {
      begin_keyboard_input: () => {
        unfocusableDuringHiddenKb = winHiddenKb.node.unfocusable
        return { ok: false, error: 'window-hidden', can_become_key: false, return_app: '' }
      },
    },
    ['all-spaces', 'keyboard-input', 'nonactivating-input-panel', 'nonactivating-window'],
  )
  const winHiddenKb = desktop.openDesktopWindow({ size: { width: 300, height: 520 }, focus: 'on-demand' })
  const textHiddenKb = new godot.TextEdit()
  textHiddenKb.window = winHiddenKb.node
  winHiddenKb.node.focus(textHiddenKb)
  assert.equal(unfocusableDuringHiddenKb, false, 'node.unfocusable is cleared before begin_keyboard_input runs')
  assert.equal(winHiddenKb.keyboard.active, false, 'window-hidden refusal does not activate fallback')
  assert.equal(winHiddenKb.node.unfocusable, true, 'node.unfocusable restored to true after begin_keyboard_input fails')
  frames.flushFrames()
  assert.equal(textHiddenKb.has_focus(), false, 'field loses focus after frame when begin_keyboard_input fails')
  assert.equal(winHiddenKbNative.called('begin_keyboard_input').length, 1)

  // Round 4 #1 (DisplayServer fallback): node.unfocusable is ALSO false before window_move_to_foreground runs.
  installNative({}, [])
  const winDsFb = desktop.openDesktopWindow({ size: { width: 300, height: 520 }, focus: 'on-demand' })
  const textDsFb = new godot.TextEdit()
  textDsFb.window = winDsFb.node
  let unfocusableDuringMoveForeground = null
  const origMoveForeground = godot.DisplayServer.window_move_to_foreground
  godot.DisplayServer.window_move_to_foreground = (id) => {
    unfocusableDuringMoveForeground = winDsFb.node.unfocusable
    return origMoveForeground(id)
  }
  winDsFb.node.focus(textDsFb)
  godot.DisplayServer.window_move_to_foreground = origMoveForeground
  assert.equal(unfocusableDuringMoveForeground, false, 'node.unfocusable must be false BEFORE window_move_to_foreground runs')
  assert.equal(winDsFb.keyboard.active, true)

  // Round 4 #3: Panel -> Panel where second begin_input_panel returns parent-hidden ends cleanly,
  // releases focus, emits onChange(false), calls zero begin_keyboard_input, and recovers once visible!
  let panelFailHidden = false
  let panelSeq = 0
  const panelHiddenNative = installNative(
    {
      begin_input_panel: () => {
        if (panelFailHidden) {
          return { ok: false, error: 'parent-hidden', session: 0 }
        }
        return { ok: true, session: ++panelSeq }
      },
    },
    ['all-spaces', 'keyboard-input', 'nonactivating-input-panel', 'nonactivating-window'],
  )
  const winP2P = desktop.openDesktopWindow({ size: { width: 300, height: 520 }, focus: 'on-demand' })
  const p2pA = new godot.LineEdit()
  p2pA.window = winP2P.node
  const p2pB = new godot.LineEdit()
  p2pB.window = winP2P.node
  const p2pEvents = []
  winP2P.keyboard.onChange((isActive) => p2pEvents.push(isActive))
  winP2P.node.focus(p2pA)
  assert.equal(winP2P.keyboard.active, true)
  panelFailHidden = true
  winP2P.node.focus(p2pB)
  assert.equal(winP2P.keyboard.active, false, 'Panel -> Panel parent-hidden sets active=false')
  assert.equal(panelHiddenNative.called('begin_keyboard_input').length, 0, 'Panel -> Panel parent-hidden never activates fallback')
  assert.deepEqual(p2pEvents, [true, false], 'Panel -> Panel parent-hidden emits onChange(false)')
  frames.flushFrames()
  assert.equal(p2pB.has_focus(), false, 'Panel -> Panel parent-hidden releases focus from B after one frame')
  // Once window is visible again, refocusing p2pB opens a new panel cleanly (not stuck!).
  panelFailHidden = false
  winP2P.node.focus(p2pB)
  assert.equal(winP2P.keyboard.active, true, 'refocusing B recovers cleanly after parent-hidden')
  assert.equal(panelSeq, 2)
  assert.deepEqual(p2pEvents, [true, false, true])

  // Round 5 #1: Panel -> Panel where second begin_input_panel returns failed (not hidden)
  // must NOT recurse or escalate to fallback!
  let failP2PMode = false
  let failP2PSeq = 0
  const failP2PNative = installNative(
    {
      begin_input_panel: () => (failP2PMode ? { ok: false, error: 'panel-error', session: 0 } : { ok: true, session: ++failP2PSeq }),
    },
    ['all-spaces', 'keyboard-input', 'nonactivating-input-panel', 'nonactivating-window'],
  )
  const winP2PFail = desktop.openDesktopWindow({ size: { width: 300, height: 520 }, focus: 'on-demand' })
  const p2pFailA = new godot.LineEdit()
  p2pFailA.window = winP2PFail.node
  const p2pFailB = new godot.LineEdit()
  p2pFailB.window = winP2PFail.node
  winP2PFail.node.focus(p2pFailA)
  assert.equal(winP2PFail.keyboard.active, true)
  failP2PMode = true
  winP2PFail.node.focus(p2pFailB)
  frames.flushFrames()
  assert.equal(winP2PFail.keyboard.active, false, 'Panel -> Panel failed ends session without fallback')
  assert.equal(failP2PNative.called('begin_keyboard_input').length, 0, 'Panel -> Panel failed never escalates to fallback')
  assert.equal(p2pFailB.has_focus(), false, 'Panel -> Panel failed releases focus after one frame')

  // Round 5 #1: setMode and dispose cancel pending deferred focus releases.
  const cancelNative = installNative({}, ['all-spaces', 'keyboard-input', 'nonactivating-input-panel', 'nonactivating-window'])
  const winCancelMode = desktop.openDesktopWindow({ size: { width: 300, height: 520 }, focus: 'on-demand' })
  const cancelText = new godot.TextEdit()
  cancelText.window = winCancelMode.node
  const cancelLine = new godot.LineEdit()
  cancelLine.window = winCancelMode.node
  winCancelMode.node.focus(cancelText)
  assert.equal(winCancelMode.keyboard.holdsWindowFocus, true)
  winCancelMode.node.focus(cancelLine)
  assert.equal(cancelNative.called('begin_input_panel').length, 0)
  winCancelMode.setFlags({ focus: 'normal' })
  frames.flushFrames()
  assert.equal(cancelLine.has_focus(), true, 'setMode cancels pending deferred focus release')

  const winCancelDispose = desktop.openDesktopWindow({ size: { width: 300, height: 520 }, focus: 'on-demand' })
  const disposeText = new godot.TextEdit()
  disposeText.window = winCancelDispose.node
  const disposeLine = new godot.LineEdit()
  disposeLine.window = winCancelDispose.node
  winCancelDispose.node.focus(disposeText)
  winCancelDispose.node.focus(disposeLine)
  winCancelDispose.dispose()
  frames.flushFrames()
  assert.equal(disposeLine.has_focus(), true, 'dispose cancels pending deferred focus release')

  // Round 6 Low #1: if onChange(false) disposes or leaves on-demand during end(),
  // releaseControlFocus must NOT schedule a dead nextFrame callback; setMode/begin after dispose are no-ops.
  const teardownNative = installNative({}, ['all-spaces', 'keyboard-input', 'nonactivating-input-panel', 'nonactivating-window'])
  const winTeardownDispose = desktop.openDesktopWindow({ size: { width: 300, height: 520 }, focus: 'on-demand' })
  const tdText = new godot.TextEdit()
  tdText.window = winTeardownDispose.node
  const tdLine = new godot.LineEdit()
  tdLine.window = winTeardownDispose.node
  winTeardownDispose.node.focus(tdText)
  frames.flushFrames()
  assert.equal(frames.pendingFrameCount(), 0)
  let pendingRightAfterDispose = -1
  winTeardownDispose.keyboard.onChange((isActive) => {
    if (!isActive) {
      winTeardownDispose.dispose()
      pendingRightAfterDispose = frames.pendingFrameCount()
    }
  })
  winTeardownDispose.node.focus(tdLine)
  assert.equal(
    frames.pendingFrameCount(),
    pendingRightAfterDispose,
    'releaseControlFocus must not schedule nextFrame after dispose',
  )
  winTeardownDispose.keyboard.setMode('normal')
  winTeardownDispose.keyboard.setMode('on-demand')
  assert.equal(winTeardownDispose.keyboard.begin(), false, 'begin() after dispose returns false')
  assert.equal(frames.pendingFrameCount(), pendingRightAfterDispose, 'no nextFrame scheduled by begin() after dispose')
  frames.flushFrames()
  assert.equal(tdLine.has_focus(), true, 'disposed controller never releases focus')
  assert.equal(teardownNative.called('begin_input_panel').length, 0)

  const winTeardownMode = desktop.openDesktopWindow({ size: { width: 300, height: 520 }, focus: 'on-demand' })
  const tmText = new godot.TextEdit()
  tmText.window = winTeardownMode.node
  const tmLine = new godot.LineEdit()
  tmLine.window = winTeardownMode.node
  winTeardownMode.node.focus(tmText)
  frames.flushFrames()
  let pendingRightAfterModeChange = -1
  winTeardownMode.keyboard.onChange((isActive) => {
    if (!isActive) {
      winTeardownMode.keyboard.setMode('normal')
      pendingRightAfterModeChange = frames.pendingFrameCount()
    }
  })
  winTeardownMode.node.focus(tmLine)
  assert.equal(
    frames.pendingFrameCount(),
    pendingRightAfterModeChange,
    'releaseControlFocus must not schedule nextFrame after mode left on-demand',
  )
  frames.flushFrames()
  assert.equal(tmLine.has_focus(), true)

  // Hidden / minimized on-demand window refuses both panel and fallback activation (Round 3 #2).
  // Case A: subwindow hidden via node.hide() / win.hide().
  const subHideNative = installNative({}, ['all-spaces', 'keyboard-input', 'nonactivating-input-panel', 'nonactivating-window'])
  const subHideWin = desktop.openDesktopWindow({ size: { width: 300, height: 520 }, focus: 'on-demand' })
  const subHideLine = new godot.LineEdit()
  subHideLine.window = subHideWin.node
  const subHideText = new godot.TextEdit()
  subHideText.window = subHideWin.node
  subHideWin.node.focus(subHideLine)
  assert.equal(subHideWin.keyboard.active, true)
  const sessionBeforeDirectHide = subHideNative.called('begin_input_panel').length
  subHideWin.node.hide()
  assert.equal(subHideWin.keyboard.active, false, 'direct node.hide() ends active panel via afterVisibilityChange')
  assert.equal(subHideNative.called('end_input_panel').at(-1)[1], sessionBeforeDirectHide)
  const panelsBeforeHiddenFocus = subHideNative.called('begin_input_panel').length
  const fbBeforeHiddenFocus = subHideNative.called('begin_keyboard_input').length
  subHideWin.node.focus(subHideLine)
  frames.flushFrames()
  assert.equal(subHideLine.has_focus(), false, 'hidden window releases LineEdit focus after one frame without recursion')
  subHideWin.node.focus(subHideText)
  frames.flushFrames()
  assert.equal(subHideWin.keyboard.active, false, 'hidden window refuses focus')
  assert.equal(subHideText.has_focus(), false, 'hidden window releases TextEdit focus after one frame')
  assert.equal(subHideNative.called('begin_input_panel').length, panelsBeforeHiddenFocus, 'hidden window opens no panel')
  assert.equal(subHideNative.called('begin_keyboard_input').length, fbBeforeHiddenFocus, 'hidden window takes no fallback activation')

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
  frames.flushFrames()
  assert.equal(mainWin.keyboard.active, false, 'natively hidden main window refuses panel and fallback')
  assert.equal(mainField.has_focus(), false, 'natively hidden main window releases focus after frame')
  assert.equal(mainNative.called('begin_input_panel').length, 0)
  assert.equal(mainNative.called('begin_keyboard_input').length, 0)
  assert.equal(mainWin.node.unfocusable, true)

  // Case C: minimized window refuses panel and fallback.
  mainWin.show()
  state().display.modes[mainWin.id] = godot.DisplayServer.WindowMode.WINDOW_MODE_MINIMIZED
  mainWin.node.focus(mainField)
  frames.flushFrames()
  assert.equal(mainWin.keyboard.active, false, 'minimized window refuses panel and fallback')
  assert.equal(mainField.has_focus(), false, 'minimized window releases focus after frame')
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
  frames.flushFrames()
  assert.equal(winHiddenNative.keyboard.active, false, 'parent-hidden error must not activate fallback')
  assert.equal(fieldHiddenNative.has_focus(), false, 'parent-hidden releases focus after frame without recursion')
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
