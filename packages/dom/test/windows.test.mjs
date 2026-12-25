// Two documents, each on its own engine, as two windows of one app have them.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { Document } from '../dist/index.js'
import { FakeHost } from '../dist/testing.js'
import { document, ENVIRONMENT, host, inStep, task } from './setup.mjs'

const { createApp, h, nextTick, ref, Teleport } = createRequire(import.meta.url)('vue')

const second = new Document()
const other = new FakeHost()
second.attach(other, { ...ENVIRONMENT, width: 800, height: 600, pixelRatio: 1 })
const [SMALL, LARGE] = [document._bridge.size, second._bridge.size]

async function bothInStep() {
  await inStep(assert)
  await inStep(assert, second, other)
}
/** Both pages are empty again, and no id is left behind. */
async function clean() {
  document.body.replaceChildren()
  second.body.replaceChildren()
  await bothInStep()
  assert.deepEqual([document._bridge.size, second._bridge.size], [SMALL, LARGE])
}
const all = (node) => [node, ...node.childNodes.flatMap(all)]

test('an insert into another document adopts the whole tree', async () => {
  const box = document.createElement('div')
  box.innerHTML = '<p id="a">one<!--c--><b>two</b></p><template><i>three</i></template>'
  document.body.append(box)
  await bothInStep()
  const log = []
  box.querySelector('b').addEventListener('pointermove', () => log.push('move'))
  assert.equal(other.listened.has(`${second.documentElement._id} pointermove`), false)

  second.body.append(box)
  assert.ok(all(box).every((node) => node.ownerDocument === second))
  const { content } = box.querySelector('template')
  assert.ok(all(content).every((node) => node.ownerDocument === second))
  assert.equal(box.isConnected, true)
  assert.equal(document.getElementById('a'), null)
  await bothInStep()
  assert.equal(document._bridge.size, SMALL)
  other.pointer('pointermove', box.querySelector('b')._id)
  assert.deepEqual(log, ['move'])

  // Back again, one part of it in a fragment.
  const fragment = document.createDocumentFragment()
  fragment.append(box.querySelector('p'))
  document.body.prepend(fragment)
  assert.equal(box.ownerDocument, second)
  assert.equal(document.getElementById('a').ownerDocument, document)
  await bothInStep()
  await clean()
})

test('adoptNode and importNode', async () => {
  const p = document.createElement('p')
  document.body.append(p)
  assert.equal(second.adoptNode(p), p)
  assert.deepEqual([p.ownerDocument, p.parentNode, p._id], [second, null, 0])
  const copy = document.importNode(p, true)
  assert.deepEqual([copy.ownerDocument, p.ownerDocument], [document, second])
  assert.throws(() => document.adoptNode(second), { name: 'NotSupportedError' })
  await clean()
})

test('a control keeps what the user typed, and work of the same turn goes to the new engine', async () => {
  const input = document.createElement('input')
  document.body.append(input)
  await bothInStep()
  host.type(input._id, 'typed')
  input.style.width = '10px'
  const box = document.createElement('input')
  box.type = 'checkbox'
  document.body.append(box)
  box.checked = true
  second.body.append(input, box)
  await bothInStep()
  assert.equal(other.getTextState(input._id).value, 'typed')
  assert.equal(input.getAttribute('style'), 'width: 10px;')
  assert.equal(box.checked, true)
  assert.notEqual(other.batch.nodes.get(box._id).state, 0)
  input.focus()
  assert.deepEqual([second.activeElement, document.activeElement], [input, document.body])
  document.body.append(input)
  assert.equal(second.activeElement, second.body)
  await clean()
})

test('each document has a window', async () => {
  const view = second.defaultView
  assert.equal(document.defaultView, globalThis)
  assert.equal(second.defaultView, view)
  assert.deepEqual([view.window, view.self, view.document], [view, view, second])
  assert.deepEqual([view.innerWidth, view.innerHeight, view.devicePixelRatio], [800, 600, 1])
  assert.deepEqual([innerWidth, innerHeight, devicePixelRatio], [412, 915, 2])
  assert.deepEqual([view.matchMedia('(min-width: 700px)').matches, matchMedia('(min-width: 700px)').matches], [true, false])
  assert.ok(second.body instanceof view.HTMLElement && view.HTMLElement === HTMLElement)
  assert.deepEqual([new view.Image().ownerDocument, new Image().ownerDocument], [second, document])
  view.own = 1
  assert.equal(globalThis.own, undefined)

  const log = []
  addEventListener('resize', () => log.push('first'))
  view.addEventListener('resize', (event) => log.push(event.currentTarget === view, event.target === view))
  second.setEnvironment({ ...ENVIRONMENT, width: 900, height: 600, pixelRatio: 1 })
  assert.deepEqual([log, view.innerWidth, innerWidth], [[true, true], 900, 412])

  let opened = null
  second.onNavigate = ({ href }) => (opened = href)
  view.open('https://example.com/')
  assert.equal(opened, 'https://example.com/')
  await clean()
})

test('styles, page offsets and clicks belong to the document of the element', async () => {
  const p = second.createElement('p')
  second.body.append(p)
  other.metrics.set(second.documentElement._id, { scrollLeft: 5, scrollTop: 70 })
  host.metrics.set(document.documentElement._id, { scrollLeft: 1, scrollTop: 2 })
  await bothInStep()
  other.computed.set(`${p._id} color`, 'red')
  assert.equal(getComputedStyle(p).color, 'red')
  const at = []
  const note = (event) => at.push([event.pageX, event.pageY])
  second.addEventListener('click', note)
  second.defaultView.addEventListener('click', note)
  document.addEventListener('click', note)
  other.tap(p._id, { x: 10, y: 20 })
  host.tap(document.body._id, { x: 10, y: 20 })
  assert.deepEqual(at, [[15, 90], [15, 90], [11, 22]])
  second.removeEventListener('click', note)
  document.removeEventListener('click', note)
  assert.equal(new MouseEvent('click', { clientY: 1 }).pageY, 3)
  host.metrics.clear()
  other.metrics.clear()
  await clean()
})

test('observers follow a node into another document', async () => {
  const sizes = []
  const seen = []
  const resize = new ResizeObserver((entries) => sizes.push(entries[0].contentRect.width))
  const near = new IntersectionObserver((entries) => seen.push(...entries.map((entry) => [entry.target.id, entry.isIntersecting, entry.rootBounds.width])))
  const [a, b] = ['a', 'b'].map((id) => Object.assign(document.createElement('p'), { id }))
  document.body.append(a, b)
  resize.observe(a)
  near.observe(a)
  near.observe(b)
  const resized = (engine, width) => engine.send({
    type: 'resize', target: a._id, borderBox: [width, 1], contentBox: { x: 0, y: 0, width, height: 1 },
  })
  await bothInStep()
  resized(host, 10)
  for (const node of [a, b]) host.rects.set(node._id, { x: 0, y: 0, width: 10, height: 10 })
  await task(20)
  assert.deepEqual(seen, [['a', true, 412], ['b', true, 412]])

  second.body.append(a)
  await bothInStep()
  assert.ok(other.listened.has(`${a._id} resize`))
  resized(other, 20)
  assert.deepEqual(sizes, [10, 20])
  // The new place is far below the window, and `b` is still where it was.
  other.rects.set(a._id, { x: 0, y: 5000, width: 10, height: 10 })
  await task(20)
  assert.deepEqual(seen.slice(2), [['a', false, 900]])
  host.rects.delete(b._id)
  document.body.setAttribute('class', 'x')
  await task(20)
  assert.deepEqual(seen.slice(3), [['b', false, 412]])

  resize.disconnect()
  near.disconnect()
  assert.equal(other.listened.has(`${a._id} resize`), false)
  assert.deepEqual([document._bridge.onWrite, second._bridge.onWrite], [null, null])
  document.body.removeAttribute('class')
  await clean()
})

test('a picture moves with its texture', async () => {
  const texture = {}
  let loads = 0
  document.platform = second.platform = {
    loadImage: async () => (loads++, { width: 4, height: 2, texture, release() {} }),
  }
  const image = Object.assign(new Image(), { src: 'https://example.com/a.png' })
  document.body.append(image)
  await task()
  assert.equal(host.textures.get(image._id), texture)
  second.body.append(image)
  await bothInStep()
  assert.deepEqual([other.textures.get(image._id), host.textures.size, loads], [texture, 0, 1])
  assert.ok(second._images.has(image) && !document._images.has(image))
  document.platform = second.platform = {}
  await clean()
})

test('plain createApp and Teleport show their content in another window', async () => {
  const [text, open] = [ref('a'), ref(true)]
  const log = []
  const Page = {
    setup: () => () => [
      h('button', { onClick: () => log.push('page') }, text.value),
      open.value ? h(Teleport, { to: second.body }, [h('p', { onClick: () => log.push('teleport') }, text.value)]) : null,
    ],
  }
  const [here, there] = [document.createElement('div'), second.createElement('div')]
  document.body.append(here)
  second.body.append(there)
  const apps = [createApp(Page), createApp({ setup: () => () => h('i', { onClick: () => log.push('second') }, text.value) })]
  apps[0].mount(here)
  apps[1].mount(there)
  await bothInStep()
  text.value = 'b'
  await nextTick()
  await bothInStep()
  assert.equal(document.body.textContent, 'b')
  assert.equal(second.body.textContent, 'bb')
  host.tap(here.querySelector('button')._id)
  other.tap(second.querySelector('p')._id)
  other.tap(there.querySelector('i')._id)
  assert.deepEqual(log, ['page', 'teleport', 'second'])
  open.value = false
  await nextTick()
  assert.equal(second.querySelector('p'), null)
  for (const app of apps) app.unmount()
  await clean()
})

test('a window can close and open again, also with a kept element', async () => {
  const third = new Document()
  const [one, two] = [new FakeHost(), new FakeHost()]
  third.attach(one, ENVIRONMENT)
  const kept = third.createElement('p')
  third.body.append(kept)
  // As `<KeepAlive>` does.
  third.createElement('div').append(kept)
  assert.notEqual(kept._id, 0)
  third.detach()
  assert.deepEqual([kept._id, third._bridge.size, one.batch.nodes.size], [0, 0, 0])
  await task()
  third.attach(two, ENVIRONMENT)
  third.body.append(kept)
  await inStep(assert, third, two)
  third.detach()
  document.body.append(kept)
  await inStep(assert)
  await clean()
})
