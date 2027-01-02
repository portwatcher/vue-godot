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

/** The chosen label, and every label in a second text when the first one does not say the width. */
const selectText = (select) => {
  const labels = (options, sign) => options.map((option) => option.label).join(sign)
  return labels(select.selectedOptions, ', ') + (select.others ? labels(select.options, '\n') : '')
}
/** The document as text in the format of `host.dump()`. */
export function expected(node = document.documentElement) {
  if (node.nodeType === 3) return node.data
  if (node.nodeType === 8 || node._hidden) return ''
  const attributes = node.attributes.map(({ name, value }) => ` ${name}="${value}"`).join('')
  const inner = node.localName === 'select' ? selectText(node) : ['textarea', 'iframe'].includes(node.localName) ? '' : node.childNodes.map(expected).join('')
  return `<${node.localName}${attributes}>${inner}</${node.localName}>`
}

const sort = (text) => text.replace(/<(\w+)((?: [^\s=]+="[^"]*")+)>/g, (_, tag, list) => `<${tag}${list.match(/ [^\s=]+="[^"]*"/g).sort().join('')}>`)

/** A clipboard of the test in `navigator`, not the one of the computer, until `restore()`. */
export function testClipboard() {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const board = {
    text: '',
    readText: async () => board.text,
    writeText: async (text) => void (board.text = text),
    restore: () => had && Object.defineProperty(globalThis, 'navigator', had),
  }
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: board } })
  return board
}

/** Fails when the engine and the document differ, or when an operation named an unknown node. */
export async function inStep(assert, page = document, engine = host) {
  await Promise.resolve()
  await Promise.resolve()
  page._bridge.settle()
  engine.flush()
  assert.deepEqual(engine.batch.unknown, [])
  assert.equal(sort(engine.dump()), sort(expected(page.documentElement)))
  assert.equal(page._bridge.size, engine.batch.nodes.size)
}

export const task = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms))
