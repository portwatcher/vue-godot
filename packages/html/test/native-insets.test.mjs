import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'
import { createRenderer, h, nextTick } from '@vue/runtime-core'

register(new URL('./godot-browser-loader.mjs', import.meta.url).href)

const { SafeAreaView, KeyboardAvoidingView } = await import('../dist/index.js')
const { registerDeviceCapability } = await import('@vue-godot/device')

const PHONE = {
  statusBar: 40,
  navigationBar: 20,
  cutout: { top: 40, right: 0, bottom: 0, left: 0 },
  safeArea: { top: 40, right: 0, bottom: 20, left: 0 },
  keyboardTarget: 0,
  keyboardVisible: false,
}

/** Renders into plain objects. */
const { render } = createRenderer({
  createElement: (type) => ({ type, props: {}, children: [], parent: null }),
  createText: (text) => ({ text }),
  createComment: () => ({}),
  setText() {},
  setElementText() {},
  parentNode: (node) => node.parent ?? null,
  nextSibling: () => null,
  insert(node, parent) {
    node.parent = parent
    parent.children.push(node)
  },
  remove() {},
  patchProp(node, key, _old, value) {
    node.props[key] = value
  },
})

function installPhone() {
  const phone = { insets: PHONE, handlers: new Set() }
  const unregister = registerDeviceCapability({
    capability: 'insets',
    pluginName: 'test',
    readInsets: () => phone.insets,
    subscribeInsets(handler) {
      phone.handlers.add(handler)
      return () => phone.handlers.delete(handler)
    },
  })
  phone.set = (insets, height) => {
    globalThis.__vueGodotHtmlMockDisplayServer = { virtualKeyboardHeight: height }
    phone.insets = { ...PHONE, ...insets }
    for (const handler of phone.handlers) handler()
    return nextTick()
  }
  phone.uninstall = unregister
  return phone
}

function margins(root) {
  const { props } = root.children[0]
  return ['top', 'bottom'].map((side) => props[`theme_override_constants/margin_${side}`] ?? 0)
}

for (const [name, component, expected] of [
  ['SafeAreaView', SafeAreaView, { closed: [40, 20], open: [40, 0] }],
  ['KeyboardAvoidingView', KeyboardAvoidingView, { closed: [0, 0], open: [0, 300] }],
]) {
  test(`${name} follows the insets of a platform package`, async () => {
    const phone = installPhone()
    const root = { children: [] }
    try {
      render(h(component), root)
      assert.deepEqual(margins(root), expected.closed)
      await phone.set({ keyboardTarget: 300, keyboardVisible: true }, 300)
      assert.deepEqual(margins(root), expected.open)
      await phone.set({}, 0)
      assert.deepEqual(margins(root), expected.closed)
      render(null, root)
      assert.equal(phone.handlers.size, 0)
    } finally {
      phone.uninstall()
      delete globalThis.__vueGodotHtmlMockDisplayServer
    }
  })
}
