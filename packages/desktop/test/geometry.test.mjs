import assert from 'node:assert/strict'
import test from 'node:test'
import './helpers.mjs'

const g = await import('../dist/window/geometry.js')

const retina = {
  index: 0,
  bounds: { x: 0, y: 0, width: 3456, height: 2234 },
  usable: { x: 0, y: 76, width: 3456, height: 2158 },
  scale: 2,
  primary: true,
}
const side = {
  index: 1,
  bounds: { x: 3456, y: 0, width: 3840, height: 2160 },
  usable: { x: 3456, y: 0, width: 3840, height: 2160 },
  scale: 2,
  primary: false,
}

test('point scale follows the display server coordinate model', () => {
  assert.equal(g.coordinateModelFor('macOS'), 'global-max-scale')
  assert.equal(g.coordinateModelFor('Windows'), 'per-screen')
  assert.equal(g.pointScaleFor({ model: 'global-max-scale', displayServerName: 'macOS', maxScale: 2, screenScale: 1, screenDpi: 72 }), 2)
  assert.equal(g.pointScaleFor({ model: 'per-screen', displayServerName: 'Windows', maxScale: 1, screenScale: 1, screenDpi: 144 }), 1.5)
  assert.equal(g.pointScaleFor({ model: 'per-screen', displayServerName: 'X11', maxScale: 1, screenScale: 1, screenDpi: 72 }), 1)
  assert.equal(g.pointScaleFor({ model: 'per-screen', displayServerName: 'Wayland', maxScale: 2, screenScale: 2, screenDpi: 96 }), 2)
})

test('corner positions use the usable area and the margin, in points', () => {
  const frame = g.resolveFrame([retina], { width: 300, height: 450 }, 'bottom-right', 16)
  assert.deepEqual(frame, { screen: 0, width: 300, height: 450, x: 1728 - 300 - 16, y: 1079 - 450 - 16 })
  const pixels = g.frameToPixels(frame, [retina])
  assert.deepEqual(pixels, { position: { x: (1728 - 316) * 2, y: 76 + (1079 - 466) * 2 }, size: { width: 600, height: 900 } })
  assert.deepEqual(g.pixelsToFrame(pixels.position, pixels.size, [retina]), frame)
  assert.deepEqual(g.resolveFrame([retina], { width: 200, height: 100 }, 'center'), { screen: 0, width: 200, height: 100, x: 764, y: 489.5 })
})

test('explicit positions pick their screen and clamp into it', () => {
  const frame = g.resolveFrame([retina, side], { width: 300, height: 450 }, { screen: 1, x: 5000, y: -20 })
  assert.equal(frame.screen, 1)
  assert.equal(frame.x, 1920 - 300)
  assert.equal(frame.y, 0)
  assert.deepEqual(g.frameToPixels(frame, [retina, side]).position, { x: 3456 + (1920 - 300) * 2, y: 0 })
  const tooBig = g.clampFrame({ screen: 0, x: 0, y: 0, width: 5000, height: 5000 }, retina)
  assert.equal(tooBig.width, 1728)
  assert.equal(tooBig.height, 1079)
})

test('a window belongs to the screen that holds its centre, else the nearest', () => {
  assert.equal(g.screenAt([retina, side], { x: 4000, y: 100 }).index, 1)
  assert.equal(g.screenAt([retina, side], { x: -500, y: 100 }).index, 0)
  assert.equal(g.pixelsToFrame({ x: 3500, y: 10 }, { width: 600, height: 900 }, [retina, side]).screen, 1)
})

test('remembered frames survive screen changes', () => {
  const saved = { screen: 1, x: 100, y: 50, width: 300, height: 450, screenKey: g.screenKey(side) }
  assert.equal(g.restoreFrame(saved, [retina, side]).screen, 1)
  // The second screen was unplugged: fall back to the primary screen, clamped.
  const restored = g.restoreFrame({ ...saved, x: 1700 }, [retina])
  assert.equal(restored.screen, 0)
  assert.equal(restored.x, 1728 - 300)
  // The same monitor came back at another index.
  const moved = { ...side, index: 0, primary: true }
  assert.equal(g.restoreFrame(saved, [moved, { ...retina, index: 1, primary: false }]).screen, 0)
  assert.equal(g.screenKey(retina), '0:1728x1117')
})

// A computer with Windows at 150 %: what Godot said about a window of 1040 x 720 points, whose title bar was above the screen.
const laptop = {
  index: 0,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  usable: { x: 0, y: 0, width: 1920, height: 1008 },
  scale: 1.5,
  primary: true,
}
const content = { x: 44, y: 0, width: 1560, height: 1008 }
const decorated = { x: 33, y: -45, width: 1582, height: 1064 }

test('the title bar of a window that is too tall stays on the screen', () => {
  const insets = g.windowInsets(content, decorated, laptop.scale, 'Windows')
  assert.deepEqual(insets, { left: 0, top: 30, right: 0, bottom: 0 })
  const wanted = { screen: 0, x: 44 / 1.5, y: 0, width: 1040, height: 720, screenKey: g.screenKey(laptop) }
  const pixels = g.frameToPixels(g.restoreFrame(wanted, [laptop], insets), [laptop])
  assert.deepEqual(pixels, { position: { x: 44, y: 45 }, size: { width: 1560, height: 963 } })
  assert.equal(pixels.position.y + pixels.size.height, laptop.usable.height)
  for (const position of ['center', 'top-left', 'bottom-right', { x: 20, y: 0 }]) {
    const frame = g.resolveFrame([laptop], { width: 1040, height: 720 }, position, 0, insets)
    assert.deepEqual([frame.y, frame.height], [30, 642], JSON.stringify(position))
  }
})

test('borders leave room on every side; Windows also counts strips that nobody sees', () => {
  const insets = g.windowInsets(content, decorated, 1, 'X11')
  assert.deepEqual(insets, { left: 11, top: 45, right: 11, bottom: 11 })
  const screen = { ...laptop, scale: 1 }
  assert.deepEqual(g.clampFrame({ screen: 0, x: 0, y: 0, width: 5000, height: 5000 }, screen, insets), {
    screen: 0, x: 11, y: 45, width: 1920 - 22, height: 1008 - 56,
  })
  assert.deepEqual(g.clampFrame({ screen: 0, x: 5000, y: 5000, width: 100, height: 100 }, screen, insets), {
    screen: 0, x: 1920 - 111, y: 1008 - 111, width: 100, height: 100,
  })
  // Windows puts a window at the left half of the screen, with the strips outside.
  const half = { screen: 0, x: 1, y: 45, width: 958, height: 962 }
  assert.deepEqual(g.clampFrame(half, screen, g.windowInsets(content, decorated, 1, 'Windows')), half)
  // A display server that gives nonsense, or nothing.
  assert.deepEqual(g.windowInsets(content, { x: 100, y: 100, width: 0, height: 0 }, 1, 'X11'), g.NO_WINDOW_INSETS)
})

test('a window that fits stays where it is', () => {
  const titleBar = { left: 0, top: 28, right: 0, bottom: 0 }
  for (const frame of [
    { screen: 0, x: 0, y: 28, width: 1728, height: 1051 },
    { screen: 0, x: 311.5, y: 28, width: 800, height: 600 },
    { screen: 0, x: 928, y: 479, width: 800, height: 600 },
  ]) {
    assert.deepEqual(g.restoreFrame({ ...frame, screenKey: g.screenKey(retina) }, [retina], titleBar), frame)
  }
})

test('framesEqual tolerates half a point', () => {
  const a = { screen: 0, x: 1, y: 2, width: 3, height: 4 }
  assert.ok(g.framesEqual(a, { ...a, x: 1.4 }))
  assert.ok(!g.framesEqual(a, { ...a, x: 2 }))
  assert.ok(!g.framesEqual(a, { ...a, screen: 1 }))
})
