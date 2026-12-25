// `SurfaceHost` against a small double of the Godot classes that it uses.
import assert from 'node:assert/strict'
import * as nodeModule from 'node:module'
import { test } from 'node:test'

const { registerHooks } = nodeModule
const GODOT = `
export class Vector2 { constructor(x, y) { this.x = x; this.y = y } }
export class Vector4 { constructor(...v) { this.v = v } }
export class Callable { constructor(f) { this.call = f } }
export const PackedByteArray = { fromTypedArray: (bytes) => bytes }
export const PackedInt32Array = { fromTypedArray: (numbers) => numbers }
export const ClassDB = { class_exists: () => true, instantiate: () => globalThis.fakeSurface }
`

function fakeSurface() {
  const calls = []
  const packed = (...numbers) => ({ toTypedArray: () => Float32Array.from(numbers) })
  const answers = { get_element_rects: packed(1, 2, 3, 4, -1, -1, -1, -1), get_metrics: packed(9, ...Array.from({ length: 12 }, (_, index) => index)), apply: 1, load_table: true, get_element_rect: { position: { x: 1, y: 2 }, size: { x: 3, y: 4 } }, focus_element: true }
  const target = { calls, answers }
  return new Proxy(target, {
    get: (_, name) => target[name] ?? ((...args) => (calls.push([name, ...args]), answers[name])),
  })
}

test('SurfaceHost', { skip: !registerHooks && 'needs module.registerHooks' }, async (t) => {
  registerHooks({
    resolve: (name, context, next) =>
      name === 'godot' ? { url: `data:text/javascript,${encodeURIComponent(GODOT)}`, shortCircuit: true } : next(name, context),
  })
  const { SurfaceHost } = await import('../dist/host.js')
  const create = () => {
    const surface = (globalThis.fakeSurface = fakeSurface())
    const host = new SurfaceHost()
    const listener = surface.calls.find(([name]) => name === 'set_event_listener')[1]
    surface.calls.length = 0
    return { surface, host, send: (event) => listener.call(JSON.stringify(event)), names: () => surface.calls.map(([name]) => name) }
  }

  await t.test('a read applies the waiting changes first', () => {
    const { host, names } = create()
    host.batch.createElement(1, 'div')
    assert.deepEqual(host.getRect(1), { x: 1, y: 2, width: 3, height: 4 })
    assert.deepEqual(names(), ['apply', 'update_layout', 'get_element_rect'])
  })

  await t.test('many rectangles and the metrics take one call each', () => {
    const { surface, host, names } = create()
    assert.deepEqual([...host.getRects([5, 6])], [1, 2, 3, 4, -1, -1, -1, -1])
    assert.deepEqual([...surface.calls[1][1]], [5, 6])
    const { offsetParent, offset, scrollTop, scrollHeight } = host.getMetrics(5)
    assert.deepEqual([offsetParent, offset, scrollTop, scrollHeight], [9, { x: 0, y: 1, width: 2, height: 3 }, 9, 11])
    assert.deepEqual(names(), ['update_layout', 'get_element_rects', 'get_metrics'])
  })

  await t.test('an edit of a menu comes after the waiting changes', () => {
    const { host, surface } = create()
    host.batch.createElement(1, 'input')
    host.editText(1, 'insertFromPaste', 'text')
    assert.deepEqual(surface.calls.map(([name]) => name), ['apply', 'edit_text'])
    assert.deepEqual(surface.calls[1], ['edit_text', 1, 'insertFromPaste', 'text'])
  })

  await t.test('changes go to the engine without a call, once', async () => {
    const { host, names } = create()
    host.batch.createElement(1, 'div')
    host.batch.setRoot(1)
    assert.deepEqual(names(), [])
    await Promise.resolve()
    assert.deepEqual(names(), ['apply'])
  })

  await t.test('changes of a listener arrive before the engine gets the answer', () => {
    const { host, send, names } = create()
    host.onEvent = (event) => {
      host.batch.setAttribute(event.target, 'class', 'on')
      return { prevented: true }
    }
    assert.equal(send({ type: 'click', target: 1 }), true)
    assert.deepEqual(names(), ['apply'])
    host.onEvent = null
    assert.equal(send({ type: 'click', target: 1 }), false)
  })

  await t.test('focus and scroll pass their defaults', () => {
    const { host, surface } = create()
    host.focus(1)
    host.focus(1, { focusVisible: false, preventScroll: true })
    host.scrollTo(1, { top: 5, behavior: 'smooth' })
    host.scrollIntoView(1)
    assert.deepEqual(surface.calls.slice(0, 2), [['focus_element', 1, -1, false], ['focus_element', 1, 0, true]])
    assert.equal(surface.calls[2][2].x, NaN)
    assert.equal(surface.calls[2][3], 2)
    assert.deepEqual(surface.calls[3], ['scroll_element_into_view', 1, 0, 3, false])
  })

  await t.test('dispose frees the control and refuses later calls', () => {
    const { host, names } = create()
    host.dispose()
    host.dispose()
    host.batch.createElement(1, 'div')
    host.flush()
    assert.deepEqual(names(), ['set_event_listener', 'queue_free'])
    assert.throws(() => host.getRect(1), /disposed/)
  })
})
