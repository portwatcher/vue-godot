// `SurfaceHost` against a small double of the Godot classes that it uses.
import assert from 'node:assert/strict'
import * as nodeModule from 'node:module'
import { test } from 'node:test'

const { registerHooks } = nodeModule
const GODOT = `
export class Vector2 { constructor(x, y) { this.x = x; this.y = y } }
export class Vector4 { constructor(...v) { this.v = v } }
export class Callable { constructor(f, method) { this.call = f; this.method = method } call_deferred() { globalThis.fakeQueue.push(this.call) } }
export const PackedByteArray = { fromTypedArray: (bytes) => bytes }
export const PackedInt32Array = { fromTypedArray: (numbers) => numbers }
export const ClassDB = { class_exists: () => true, class_has_method: () => !!globalThis.fakeRuntime, instantiate: (name) => name === 'CssSurface' ? globalThis.fakeSurface : globalThis.fakeRuntime }
export const is_instance_valid = (object) => !object.isFreed
`

const signal = () => {
  const targets = new Set()
  return { targets, connect: (target) => void targets.add(target), disconnect: (target) => void targets.delete(target), emit: () => [...targets].forEach((target) => target.call()) }
}

function fakeSurface() {
  const calls = []
  const packed = (...numbers) => ({ toTypedArray: () => Float32Array.from(numbers) })
  const answers = { get_element_rects: packed(1, 2, 3, 4, -1, -1, -1, -1), get_metrics: packed(9, ...Array.from({ length: 12 }, (_, index) => index)), apply: 1, load_table: true, get_text_rects: packed(1, 2, 3, 4, 5, 6, 7, 8), get_selection: packed(3, 1, 5, 2), get_element_rect: { position: { x: 1, y: 2 }, size: { x: 3, y: 4 } }, focus_element: true }
  const target = { calls, answers, isFreed: false, tree_entered: signal(), tree_exiting: signal() }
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

  await t.test('the surface goes on while a script runs, where the runtime can tell it', () => {
    const listeners = []
    globalThis.fakeRuntime = { add_busy_listener: (listener) => listeners.push(listener) }
    const { surface } = create()
    delete globalThis.fakeRuntime
    create()
    assert.deepEqual(listeners.map(({ call, method }) => [call === surface, method]), [[true, 'glide']])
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

  await t.test('the selection goes to the engine and comes back', () => {
    const { host, surface } = create()
    const [anchor, focus] = [{ node: 3, offset: 1 }, { node: 5, offset: 2 }]
    host.batch.createText(3, 'one')
    host.setSelection({ anchor, focus })
    assert.deepEqual(surface.calls.map(([name]) => name), ['apply', 'set_selection'])
    assert.deepEqual(surface.calls[1], ['set_selection', 3, 1, 5, 2])
    assert.deepEqual(host.getSelection(), { anchor, focus })
    surface.answers.get_selection = { toTypedArray: () => new Int32Array() }
    assert.equal(host.getSelection(), null)
    host.setSelection(null)
    assert.deepEqual(surface.calls.at(-1), ['set_selection', 0, 0, 0, 0])
    assert.deepEqual(host.getTextRects(anchor, focus), [{ x: 1, y: 2, width: 3, height: 4 }, { x: 5, y: 6, width: 7, height: 8 }])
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

  /** The queue of deferred calls, as Godot empties it: also what comes while it does that. An error ends one call. */
  const flushQueue = () => {
    const errors = []
    let calls = 0
    for (let call; (call = globalThis.fakeQueue.shift()); calls++) {
      try {
        call()
      } catch (error) {
        errors.push(error.message)
      }
    }
    return { errors, calls }
  }

  await t.test('it says when its window loses the keyboard and gets it back', () => {
    globalThis.fakeQueue = []
    const { host, surface } = create()
    const window = (focused) => ({ focus_entered: signal(), focus_exited: signal(), has_focus: () => focused })
    const [first, second, third] = [window(true), window(true), window(false)]
    let count = 0
    let back = 0
    host.onWindowBlur = () => (assert.equal(host.isWindowFocused, false), count++)
    host.onWindowFocus = () => (assert.equal(host.isWindowFocused, true), back++)
    const told = () => (flushQueue(), count)
    const enter = (next) => {
      surface.answers.get_window = next
      surface.tree_entered.emit()
    }
    enter(first)
    first.focus_exited.emit()
    assert.equal(count, 0, 'the window can get it back')
    assert.equal(told(), 1)
    // As when the app comes to the front and gives the keyboard to one of its windows after the other.
    first.focus_exited.emit()
    first.focus_entered.emit()
    assert.deepEqual([told(), back], [1, 1], 'it is back')
    first.focus_exited.emit()
    first.focus_entered.emit()
    assert.deepEqual([told(), back], [1, 1], 'not for a loss that ends in the same frame')
    first.focus_exited.emit()
    first.focus_entered.emit()
    first.focus_exited.emit()
    assert.equal(told(), 2, 'once for each time')
    // Out of the tree, and into another window.
    first.focus_exited.emit()
    surface.tree_exiting.emit()
    assert.deepEqual([told(), first.focus_entered.targets.size, first.focus_exited.targets.size], [2, 0, 0])
    enter(second)
    assert.deepEqual([told(), back], [2, 2], 'the other window has the keyboard')
    surface.tree_exiting.emit()
    enter(third)
    assert.deepEqual([told(), back], [3, 2])
    third.focus_entered.emit()
    host.dispose()
    assert.deepEqual([told(), back], [3, 2])
  })

  await t.test('a page that starts in a window without the keyboard gets no news of that', () => {
    globalThis.fakeQueue = []
    const { host, surface } = create()
    const log = []
    host.onWindowBlur = () => log.push('blur')
    host.onWindowFocus = () => log.push('focus')
    assert.equal(host.isWindowFocused, true, 'without a window')
    const window = { focus_entered: signal(), focus_exited: signal(), has_focus: () => false }
    surface.answers.get_window = window
    surface.tree_entered.emit()
    assert.deepEqual([flushQueue().errors, host.isWindowFocused, log.splice(0)], [[], false, []])
    window.focus_entered.emit()
    assert.deepEqual([flushQueue().errors, host.isWindowFocused, log], [[], true, ['focus']])
  })

  await t.test('a task runs once, after the promises of the event, with one pair of calls for all', () => {
    const queue = (globalThis.fakeQueue = [])
    const { host, send, names } = create()
    const log = []
    host.onEvent = () => {
      host.queueTask(() => log.push('task'))
      host.queueTask(() => log.push('next'))
      return { prevented: false }
    }
    send({ type: 'scroll', target: 1 })
    assert.equal(queue.length, 1)
    // The runtime does this when the listener returns.
    queue.push(() => log.push('promises'))
    assert.deepEqual([flushQueue(), log.splice(0)], [{ errors: [], calls: 3 }, ['promises', 'task', 'next']])
    assert.deepEqual([flushQueue(), log, names()], [{ errors: [], calls: 0 }, [], []])
    // A task that comes between the two calls waits for its own promises.
    host.queueTask(() => log.push('first'))
    queue.push(() => {
      host.queueTask(() => log.push('second'))
      queue.push(() => log.push('promises of the second'))
    })
    flushQueue()
    assert.deepEqual(log, ['first', 'promises of the second', 'second'])
  })

  await t.test('a task runs without the surface, and an error stops no other', () => {
    const queue = (globalThis.fakeQueue = [])
    const log = []
    for (const rounds of [0, 1]) {
      const { host, names } = create()
      host.queueTask(() => log.push('a'))
      host.queueTask(() => {
        throw new Error('of a task')
      })
      host.queueTask(() => log.push('b'))
      for (let round = 0; round < rounds; round++) queue.shift()()
      host.dispose()
      assert.deepEqual(flushQueue().errors, ['of a task'])
      host.queueTask(() => log.push('late'))
      assert.deepEqual([flushQueue().errors, log.splice(0), names()], [[], ['a', 'b', 'late'], ['set_event_listener', 'set_backdrop_listener', 'queue_free']])
    }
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
    assert.deepEqual(names(), ['set_event_listener', 'set_backdrop_listener', 'queue_free'])
    assert.throws(() => host.getRect(1), /disposed/)
  })

  await t.test('dispose after the scene has freed the control calls nothing of it', () => {
    const { surface, host, names } = create()
    assert.equal(host.isGone, false)
    surface.calls.push = () => assert.fail('a call of a freed object')
    Object.defineProperty(surface, 'isFreed', { value: true })
    assert.equal(host.isGone, true)
    host.dispose()
    assert.deepEqual([host.isGone, names()], [true, []])
  })
})
