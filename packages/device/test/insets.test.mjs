// The insets without a platform package: Godot's own values.
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test, { afterEach } from 'node:test'

register(new URL('./godot-loader.mjs', import.meta.url).href)

const { DisplayServer, SceneTree } = await import('godot')
const { readInsets, readKeyboardHeight, readSafeArea } = await import('../dist/insets.js')
const { registerDeviceCapability } = await import('../dist/index.js')

const NONE = { top: 0, right: 0, bottom: 0, left: 0 }
const rect = (x, y, width, height) => ({
  position: { x, y },
  size: { x: width, y: height },
})

function setDisplay({ os = 'Linux', features = [], ...state }) {
  globalThis.__vueGodotDeviceMockOS = { name: os }
  globalThis.__vueGodotDeviceMockDisplayServer = {
    features: new Set(features),
    ...state,
  }
}

/** The root window with a transform as Godot 4.8 gives it. */
function setRootWindow({ size, scale, margin = 0 }) {
  const tree = new SceneTree()
  Object.assign(tree.root, {
    size,
    get_final_transform: () => ({
      x: { x: scale, y: 0 },
      y: { x: 0, y: scale },
      origin: { x: 0, y: margin },
    }),
    get_visible_rect: () => ({
      size: { x: size.x / scale, y: (size.y - 2 * margin) / scale },
    }),
  })
  globalThis.__vueGodotDeviceMockMainLoop = tree
}

afterEach(() => {
  delete globalThis.__vueGodotDeviceMockOS
  delete globalThis.__vueGodotDeviceMockDisplayServer
  delete globalThis.__vueGodotDeviceMockMainLoop
})

test('the safe area of a phone is in Control units', () => {
  const screen = rect(0, 0, 1206, 2622)
  setDisplay({ os: 'iOS', screen, window: screen, safeArea: rect(0, 186, 1206, 2334) })
  setRootWindow({ size: screen.size, scale: 3 })
  const expected = { top: 62, right: 0, bottom: 34, left: 0 }
  assert.deepEqual(readSafeArea(), expected)
  assert.deepEqual(readInsets().safeArea, expected)
  // The black bars of a letterboxed viewport already keep it out of the first and last 60 pixels.
  setRootWindow({ size: screen.size, scale: 3, margin: 60 })
  assert.deepEqual(readSafeArea(), { top: 42, right: 0, bottom: 14, left: 0 })
})

for (const [name, display, expected] of [
  [
    'a window away from the panels of the desktop has no insets',
    { screen: rect(0, 0, 1920, 1080), safeArea: rect(0, 30, 1920, 1050), window: rect(200, 200, 800, 600) },
    NONE,
  ],
  [
    'a window under the panels of the desktop has insets',
    { screen: rect(0, 0, 1920, 1080), safeArea: rect(0, 30, 1920, 1000), window: rect(0, 0, 1920, 1080) },
    { top: 30, right: 0, bottom: 50, left: 0 },
  ],
  [
    'the part of a window outside its screen is not an inset',
    { screen: rect(0, 0, 1920, 1080), safeArea: rect(0, 0, 1920, 1080), window: rect(-300, 700, 2400, 600) },
    NONE,
  ],
  [
    // Wayland does not tell where a window is.
    'a window without a position on a second screen has no insets',
    { screen: rect(1920, 0, 1920, 1080), safeArea: rect(1920, 0, 1920, 1080), window: rect(0, 0, 800, 600) },
    NONE,
  ],
  [
    'a macOS window on a second screen has no insets',
    { os: 'macOS', screen: rect(3840, 0, 3840, 2160), safeArea: rect(0, 0, 3840, 2160), window: rect(4000, 100, 1600, 1200) },
    NONE,
  ],
  [
    'a macOS window behind the camera of a second screen has an inset',
    { os: 'macOS', screen: rect(3840, 0, 3024, 1964), safeArea: rect(0, 74, 3024, 1890), window: rect(3840, 0, 3024, 1964) },
    { ...NONE, top: 74 },
  ],
]) {
  test(name, () => {
    setDisplay(display)
    assert.deepEqual(readSafeArea(), expected)
    assert.deepEqual(readInsets().safeArea, expected)
  })
}

test('without a safe area readSafeArea() is null and readInsets() has zeros', () => {
  // As headless Godot 4.8.
  setDisplay({ screen: rect(0, 0, 0, 0), safeArea: rect(0, 0, 0, 0), window: rect(0, 0, 64, 64) })
  assert.equal(readSafeArea(), null)
  assert.deepEqual(readInsets().safeArea, NONE)
})

test('asks for the height of the keyboard only where there is one', () => {
  const screen = rect(0, 0, 1080, 2400)
  const display = { screen, window: screen, safeArea: screen, keyboardHeight: 900 }
  const questions = () => globalThis.__vueGodotDeviceMockDisplayServer.keyboardQuestions ?? 0
  setDisplay(display)
  assert.equal(readInsets().keyboard.height, 0)
  assert.equal(readKeyboardHeight(), 0)
  assert.equal(questions(), 0)
  setDisplay({ ...display, features: [DisplayServer.Feature.FEATURE_VIRTUAL_KEYBOARD] })
  setRootWindow({ size: screen.size, scale: 3 })
  assert.equal(readInsets().keyboard.height, 300)
  assert.equal(readKeyboardHeight(), 300)
  assert.equal(questions(), 2)
})

test('without a height readKeyboardHeight() is null and readInsets() has 0', () => {
  const screen = rect(0, 0, 1080, 2400)
  setDisplay({
    screen,
    window: screen,
    safeArea: screen,
    features: [DisplayServer.Feature.FEATURE_VIRTUAL_KEYBOARD],
    keyboardHeight: Number.NaN,
  })
  assert.equal(readKeyboardHeight(), null)
  assert.equal(readInsets().keyboard.height, 0)
})

test('readSafeArea() and readKeyboardHeight() follow a platform package', () => {
  const unregister = registerDeviceCapability({
    capability: 'insets',
    pluginName: 'test',
    readInsets: () => ({
      statusBar: 120,
      navigationBar: 60,
      cutout: NONE,
      safeArea: { ...NONE, top: 120, bottom: 60 },
      keyboardTarget: 900,
      keyboardNow: 900,
      keyboardVisible: true,
    }),
    subscribeInsets: () => () => undefined,
  })
  try {
    setRootWindow({ size: { x: 1080, y: 2400 }, scale: 3 })
    assert.deepEqual(readSafeArea(), { ...NONE, top: 40, bottom: 20 })
    assert.equal(readKeyboardHeight(), 300)
  } finally {
    unregister()
  }
})

test('the zeros of readInsets() belong to the caller', () => {
  setDisplay({ screen: rect(0, 0, 0, 0), safeArea: rect(0, 0, 0, 0), window: rect(0, 0, 64, 64) })
  readInsets().safeArea.top = 50
  assert.deepEqual(readInsets().safeArea, NONE)
})
