import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'
import { h } from '@vue/runtime-core'

register(new URL('./godot-browser-loader.mjs', import.meta.url).href)

const { SafeAreaView, Div } = await import('../dist/index.js')

function defaultSlotChildren(vnode) {
  return typeof vnode.children?.default === 'function'
    ? vnode.children.default()
    : vnode.children
}

function setDisplayServerState(state) {
  globalThis.__vueGodotHtmlMockDisplayServer = {
    safeArea: {
      position: { x: 0, y: 0 },
      size: { x: 1000, y: 1000 },
    },
    windowSize: { x: 1000, y: 1000 },
    screenSize: { x: 1000, y: 1000 },
    ...state,
  }
}

/** `scale` and `visible` as Godot 4.8 gives them for the root window; `top` and `bottom` in pixels. */
function setPhone({ size, scale, visible, top, bottom }) {
  setDisplayServerState({
    safeArea: {
      position: { x: 0, y: top },
      size: { x: size.x, y: size.y - top - bottom },
    },
    windowSize: size,
    screenSize: size,
  })
  globalThis.__vueGodotHtmlMockRootWindow = {
    size,
    get_final_transform: () => ({
      x: { x: scale.x, y: 0 },
      y: { x: 0, y: scale.y },
      origin: { x: 0, y: 0 },
    }),
    get_visible_rect: () => ({ size: visible }),
  }
}

afterEach(() => {
  delete globalThis.__vueGodotHtmlMockDisplayServer
  delete globalThis.__vueGodotHtmlMockRootWindow
})

function assertMargins(vnode, expected) {
  for (const [side, value] of Object.entries(expected)) {
    const margin = vnode.props[`theme_override_constants/margin_${side}`]
    assert.ok(Math.abs(margin - value) < 1e-6, `${side}: ${margin}, not ${value}`)
  }
}

function renderSafeAreaView(props = {}, children = []) {
  const render = SafeAreaView.setup(props, {
    slots: {
      default: () => children,
    },
  })

  return render()
}

// An iPhone 17. The project viewport can have any size here, such as the pixels of the phone.
test('SafeAreaView is in Control units with stretch disabled and a content scale factor', () => {
  setPhone({
    size: { x: 1206, y: 2622 },
    scale: { x: 3, y: 3 },
    visible: { x: 402, y: 874 },
    top: 186,
    bottom: 102,
  })
  assertMargins(renderSafeAreaView(), { top: 62, right: 0, bottom: 34, left: 0 })
})

test('SafeAreaView is in Control units when the project viewport is stretched', () => {
  setPhone({
    size: { x: 1080, y: 2340 },
    scale: { x: 1080 / 390, y: 2340 / 844 },
    visible: { x: 390, y: 844 },
    top: 96,
    bottom: 96,
  })
  const inset = 844 * (96 / 2340)
  assertMargins(renderSafeAreaView(), { top: inset, right: 0, bottom: inset, left: 0 })
})

test('SafeAreaView applies safe area plus style padding inside background', () => {
  setDisplayServerState({
    safeArea: {
      position: { x: 12, y: 24 },
      size: { x: 360, y: 700 },
    },
    windowSize: { x: 390, y: 780 },
  })

  const child = h('Label', { text: 'Body' })
  const vnode = renderSafeAreaView(
    {
      style: {
        width: 390,
        backgroundColor: '#123456',
        padding: 4,
      },
      contentStyle: {
        flexDirection: 'column',
        gap: 8,
      },
    },
    [child],
  )

  assert.equal(vnode.type, 'PanelContainer')
  assert.equal(vnode.props['custom_minimum_size:x'], 390)
  assert.equal(
    vnode.props['theme_override_styles/panel'].__kind,
    'style-box-flat',
  )

  const margin = vnode.children[0]
  assert.equal(margin.type, 'MarginContainer')
  assert.equal(margin.props['theme_override_constants/margin_top'], 28)
  assert.equal(margin.props['theme_override_constants/margin_right'], 22)
  assert.equal(margin.props['theme_override_constants/margin_bottom'], 60)
  assert.equal(margin.props['theme_override_constants/margin_left'], 16)
  assert.equal(margin.children[0].type, Div)
  assert.deepEqual(margin.children[0].props.style, {
    flexDirection: 'column',
    gap: 8,
  })
  assert.deepEqual(defaultSlotChildren(margin.children[0]), [child])
})

test('SafeAreaView can limit safe area edges and use fallback insets', () => {
  setDisplayServerState({
    safeArea: null,
  })

  const vnode = renderSafeAreaView({
    edges: ['top', 'left'],
    fallbackInsets: {
      top: 10,
      right: 20,
      bottom: 30,
      left: 40,
    },
    style: {
      display: 'none',
      padding: 2,
    },
  })

  assert.equal(vnode.type, 'MarginContainer')
  assert.equal(vnode.props.visible, false)
  assert.equal(vnode.props['theme_override_constants/margin_top'], 12)
  assert.equal(vnode.props['theme_override_constants/margin_right'], 2)
  assert.equal(vnode.props['theme_override_constants/margin_bottom'], 2)
  assert.equal(vnode.props['theme_override_constants/margin_left'], 42)
})

test('SafeAreaView uses the fallback insets where Godot has no safe area', () => {
  // As headless Godot 4.8.
  setDisplayServerState({
    safeArea: { position: { x: 0, y: 0 }, size: { x: 0, y: 0 } },
    windowSize: { x: 64, y: 64 },
  })
  assertMargins(renderSafeAreaView({ fallbackInsets: { top: 10, bottom: 30 } }), {
    top: 10,
    right: 0,
    bottom: 30,
    left: 0,
  })
  assertMargins(renderSafeAreaView(), { top: 0, right: 0, bottom: 0, left: 0 })
})
