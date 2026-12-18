import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'

register(new URL('./godot-browser-loader.mjs', import.meta.url).href)

const { parseObjectPosition, coverRegion } = await import(
  '../dist/utils/objectPosition.js'
)
const { parseHtmlStyle, getUnsupportedStyleKeys } = await import(
  '../dist/utils/styleMapping.js'
)
const { Img } = await import('../dist/components/Img.js')

const STRETCH_SCALE = 0
const STRETCH_KEEP_ASPECT_COVERED = 6

async function settle(render) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const vnode = render()
    if (vnode.props.texture != null) return vnode
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return render()
}

function setupImg(props) {
  return Img.setup(props, { emit: () => {}, slots: {}, attrs: {} })
}

test('parseObjectPosition reads keywords in either order and percentages', () => {
  const cases = [
    ['center', { x: 0.5, y: 0.5 }],
    ['top', { x: 0.5, y: 0 }],
    ['bottom', { x: 0.5, y: 1 }],
    ['left', { x: 0, y: 0.5 }],
    ['right', { x: 1, y: 0.5 }],
    ['center top', { x: 0.5, y: 0 }],
    ['top center', { x: 0.5, y: 0 }],
    ['top left', { x: 0, y: 0 }],
    ['right bottom', { x: 1, y: 1 }],
    ['50% 0%', { x: 0.5, y: 0 }],
    ['25%', { x: 0.25, y: 0.5 }],
    ['left 30%', { x: 0, y: 0.3 }],
    ['  CENTER   Top ', { x: 0.5, y: 0 }],
    ['150% -20%', { x: 1, y: 0 }],
  ]
  for (const [value, expected] of cases) {
    assert.deepEqual(parseObjectPosition(value), expected, value)
  }
  for (const value of [
    '',
    '10px',
    'top top',
    'left right',
    'center top left',
    'right 10% top 5%',
    'constructor',
    '__proto__',
    'toString',
    'top constructor',
    '__proto__ bottom',
  ]) {
    assert.equal(parseObjectPosition(value), null, value)
  }
})

test('coverRegion keeps the part of the image the position names', () => {
  // A portrait (100x200) in a square box: the top, the middle or the bottom half.
  const portrait = { width: 100, height: 200 }
  const square = { width: 50, height: 50 }
  assert.deepEqual(coverRegion(portrait, square, { x: 0.5, y: 0 }), { x: 0, y: 0, width: 100, height: 100 })
  assert.deepEqual(coverRegion(portrait, square, { x: 0.5, y: 0.5 }), { x: 0, y: 50, width: 100, height: 100 })
  assert.deepEqual(coverRegion(portrait, square, { x: 0.5, y: 1 }), { x: 0, y: 100, width: 100, height: 100 })
  // A landscape (300x100) in a square: left or right third.
  const landscape = { width: 300, height: 100 }
  assert.deepEqual(coverRegion(landscape, { width: 80, height: 80 }, { x: 0, y: 0.5 }), { x: 0, y: 0, width: 100, height: 100 })
  assert.deepEqual(coverRegion(landscape, { width: 80, height: 80 }, { x: 1, y: 0.5 }), { x: 200, y: 0, width: 100, height: 100 })
  // Unknown sizes give no region.
  assert.equal(coverRegion(portrait, { width: 0, height: 50 }, { x: 0.5, y: 0 }), null)
  assert.equal(coverRegion({ width: 0, height: 0 }, square, { x: 0.5, y: 0 }), null)
})

test('object-position is a supported style key in strings and objects', () => {
  const parsed = parseHtmlStyle('object-fit: cover; object-position: Center  TOP')
  assert.equal(parsed.objectFit, 'cover')
  assert.equal(parsed.objectPosition, 'center top')
  assert.deepEqual(getUnsupportedStyleKeys({ objectFit: 'cover', objectPosition: 'top' }), [])
  // An unsupported value is dropped.
  assert.equal(parseHtmlStyle('object-position: 10px 20px').objectPosition, undefined)
})

test('<Img> with cover and objectPosition shows the named region at an explicit size', async () => {
  globalThis.__htmlTestTextureSize = { width: 100, height: 200 }
  try {
    const render = setupImg({
      src: './portrait.png',
      style: { width: 80, height: 80, objectFit: 'cover', objectPosition: 'center top' },
    })
    const vnode = await settle(render)
    const texture = vnode.props.texture
    assert.equal(texture.__kind, 'atlas')
    assert.equal(texture.atlas.path, 'res://portrait.png')
    assert.deepEqual(texture.region.position, { x: 0, y: 0 })
    assert.deepEqual(texture.region.size, { x: 100, y: 100 })
    assert.equal(vnode.props.stretch_mode, STRETCH_SCALE)

    // Centred stays Godot's own covered mode on the original texture.
    const centred = await settle(
      setupImg({
        src: './portrait.png',
        style: { width: 80, height: 80, objectFit: 'cover', objectPosition: 'center' },
      }),
    )
    assert.equal(centred.props.texture.__kind, 'local')
    assert.equal(centred.props.stretch_mode, STRETCH_KEEP_ASPECT_COVERED)

    // objectPosition without cover changes nothing.
    const contain = await settle(
      setupImg({
        src: './portrait.png',
        style: { width: 80, height: 80, objectFit: 'contain', objectPosition: 'top' },
      }),
    )
    assert.equal(contain.props.texture.__kind, 'local')
  } finally {
    delete globalThis.__htmlTestTextureSize
  }
})

test('<Img> without an explicit size uses the laid-out size from resized', async () => {
  globalThis.__htmlTestTextureSize = { width: 100, height: 200 }
  try {
    const render = setupImg({
      src: './portrait.png',
      style: { objectFit: 'cover', objectPosition: 'bottom' },
    })
    let vnode = await settle(render)
    // Not laid out yet: Godot's centred cover meanwhile.
    assert.equal(vnode.props.texture.__kind, 'local')
    assert.equal(typeof vnode.props.onResized, 'function')

    vnode.props.ref({ size: { x: 200, y: 100 } })
    vnode.props.onResized()
    vnode = render()
    assert.equal(vnode.props.texture.__kind, 'atlas')
    // 100x200 into 200x100: scale 2, region 100x50 at the bottom.
    assert.deepEqual(vnode.props.texture.region.position, { x: 0, y: 150 })
    assert.deepEqual(vnode.props.texture.region.size, { x: 100, y: 50 })
  } finally {
    delete globalThis.__htmlTestTextureSize
  }
})
