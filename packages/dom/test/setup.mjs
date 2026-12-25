// One document on a fake engine, as an app gets it. Import this before Vue.
import { installDom } from '../dist/index.js'
import { FakeHost } from '../dist/testing.js'

globalThis.requestAnimationFrame ??= (callback) => setTimeout(() => callback(performance.now()), 5)
// Without a hook, the development build of Vue keeps every component for 3 seconds, which looks like a leak.
globalThis.__VUE_DEVTOOLS_GLOBAL_HOOK__ = { emit() {}, on() {} }
export const document = installDom()
export const host = new FakeHost()
export const ENVIRONMENT = {
  width: 412, height: 915, pixelRatio: 2, dark: false, reducedMotion: false, hover: false, safeArea: [0, 0, 0, 0],
}
document.attach(host, ENVIRONMENT)

/** The document as text in the format of `host.dump()`. */
export function expected(node = document.documentElement) {
  if (node.nodeType === 3) return node.data
  if (node.nodeType === 8 || node._hidden) return ''
  const attributes = node.attributes.map(({ name, value }) => ` ${name}="${value}"`).join('')
  const inner = node.localName === 'select' ? node.selectedOptions.map((o) => o.label).join(', ') : ['textarea', 'iframe'].includes(node.localName) ? '' : node.childNodes.map(expected).join('')
  return `<${node.localName}${attributes}>${inner}</${node.localName}>`
}

const sort = (text) => text.replace(/<(\w+)((?: [^\s=]+="[^"]*")+)>/g, (_, tag, list) => `<${tag}${list.match(/ [^\s=]+="[^"]*"/g).sort().join('')}>`)

/** Fails when the engine and the document differ, or when an operation named an unknown node. */
export async function inStep(assert) {
  await Promise.resolve()
  await Promise.resolve()
  document._bridge.settle()
  host.flush()
  assert.deepEqual(host.batch.unknown, [])
  assert.equal(sort(host.dump()), sort(expected()))
  assert.equal(document._bridge.size, host.batch.nodes.size)
}

export const task = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms))
