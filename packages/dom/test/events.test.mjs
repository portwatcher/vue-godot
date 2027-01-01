import assert from 'node:assert/strict'
import test from 'node:test'
import { Document } from '../dist/index.js'
import { FakeHost } from '../dist/testing.js'
import { document, ENVIRONMENT, host, inStep, task } from './setup.mjs'

const { body } = document
const mount = (html) => {
  // What the test before did. A real host sends that at the end of the turn.
  host.flush()
  body.innerHTML = html
  host.flush()
  return body.firstChild
}

test('capture, target, bubble and window, with stops', () => {
  const outer = mount('<div><p><b></b></p></div>')
  const [middle, inner] = [outer.firstChild, outer.firstChild.firstChild]
  const log = []
  outer.addEventListener('click', () => log.push('capture'), true)
  inner.addEventListener('click', (event) => log.push(`target ${event.eventPhase}`))
  middle.addEventListener('click', (event) => log.push(`bubble ${event.currentTarget === middle}`))
  const onWindow = (event) => log.push(`window ${event.currentTarget === globalThis}`)
  globalThis.addEventListener('click', onWindow)
  host.tap(inner._id)
  assert.deepEqual(log.splice(0), ['capture', 'target 2', 'bubble true', 'window true'])
  middle.addEventListener('click', (event) => event.stopPropagation(), { once: true })
  host.tap(inner._id)
  assert.deepEqual(log.splice(0), ['capture', 'target 2', 'bubble true'])
  globalThis.removeEventListener('click', onWindow)
})

test('a listener can give one event its own target and currentTarget', () => {
  const box = mount('<div><b></b></div>')
  const inner = box.firstChild
  const log = []
  // Vue Vapor does this for its delegated listeners.
  box.addEventListener('click', (event) => {
    Object.defineProperty(event, 'target', { configurable: true, value: box })
    Object.defineProperty(event, 'currentTarget', { configurable: true, get: () => inner })
  })
  const last = (event) => log.push(event.target === box, event.currentTarget === inner, event.srcElement === box)
  document.addEventListener('click', last)
  host.tap(inner._id)
  document.removeEventListener('click', last)
  assert.deepEqual(log, [true, true, true])
  const event = new Event('x')
  assert.deepEqual([event.target, event.currentTarget], [null, null])
  inner.dispatchEvent(event)
  assert.deepEqual([event.target, event.currentTarget], [inner, null])
})

test('target and currentTarget are no properties of the event itself, and only the DOM sets them', () => {
  const box = mount('<div></div>')
  for (const event of [new Event('x'), new CustomEvent('x'), new PointerEvent('x')]) {
    box.dispatchEvent(event)
    for (const name of ['target', 'currentTarget']) {
      assert.throws(() => { event[name] = body }, TypeError)
      assert.deepEqual([name in event, name in { ...event }, Object.keys(event).includes(name)], [true, false, false])
    }
    assert.equal(event.target, box)
  }
})

test('the engine learns what somebody listens to, and what was prevented', () => {
  const box = mount('<div></div>')
  const root = document.documentElement._id
  assert.equal(host.listened.has(`${root} wheel`), false)
  box.addEventListener('wheel', (event) => event.preventDefault())
  assert.equal(host.listened.has(`${root} wheel`), true)
  const wheel = { type: 'wheel', target: box._id, x: 0, y: 0, deltaX: 0, deltaY: 5, alt: false, ctrl: false, meta: false, shift: false }
  assert.deepEqual(host.send(wheel), { prevented: true })
  assert.deepEqual(host.pointer('pointerdown', box._id), { prevented: false })
  box.addEventListener('mousedown', (event) => event.preventDefault(), { once: true })
  assert.deepEqual(host.pointer('pointerdown', box._id, { pointerType: 'mouse' }), { prevented: true })
  // With a mouse it stops the focus and the selection of text too. A finger focuses at the end of its tap.
  box.addEventListener('pointerdown', (event) => event.preventDefault())
  assert.deepEqual(['mouse', 'touch'].map((pointerType) => host.pointer('pointerdown', box._id, { pointerType }).prevented), [true, false])
})

test('a finger makes the mouse events after its tap, and none after a move', () => {
  const box = mount('<div><i></i><b></b></div>')
  const [first, second] = box.children
  const log = []
  for (const type of ['pointerdown', 'pointerup', 'pointerout', 'mouseover', 'mouseout', 'mousemove', 'mousedown', 'mouseup']) box.addEventListener(type, (event) => log.push(`${type} ${event.target.localName}`))
  for (const element of box.children) for (const type of ['mouseenter', 'mouseleave']) element.addEventListener(type, () => log.push(`${type} ${element.localName}`))
  const touch = (id, end = {}) => {
    host.pointer('pointerdown', id)
    host.pointer('pointermove', id, end)
    host.pointer('pointerup', id, end)
    return host.pointer('pointerout', id, end).prevented
  }
  const pointer = (name) => [`pointerdown ${name}`, `pointerup ${name}`, `pointerout ${name}`]
  assert.equal(touch(first._id), false)
  assert.deepEqual(log.splice(0), [...pointer('i'), 'mouseover i', 'mouseenter i', 'mousemove i', 'mousedown i', 'mouseup i'])
  // The finger stays where the mouse would be.
  touch(first._id)
  assert.deepEqual(log.splice(0), [...pointer('i'), 'mousemove i', 'mousedown i', 'mouseup i'])
  box.addEventListener('mousedown', (event) => event.preventDefault(), { once: true })
  assert.equal(touch(second._id), true)
  assert.deepEqual(log.splice(0), [...pointer('b'), 'mouseout i', 'mouseleave i', 'mouseover b', 'mouseenter b', 'mousemove b', 'mousedown b', 'mouseup b'])
  touch(second._id, { x: 50 })
  assert.deepEqual(log.splice(0), pointer('b'))
})

test('enter and leave cross only the elements that change', () => {
  const box = mount('<div><i></i><b></b></div>')
  const log = []
  for (const element of [box, ...box.children]) {
    for (const type of ['pointerenter', 'pointerleave']) element.addEventListener(type, () => log.push(`${type.slice(7)} ${element.localName}`))
  }
  const [i, b] = box.children
  host.pointer('pointerover', i._id)
  host.pointer('pointerout', i._id, { related: b._id })
  host.pointer('pointerover', b._id, { related: i._id })
  host.pointer('pointerout', b._id)
  assert.deepEqual(log, ['enter div', 'enter i', 'leave i', 'enter b', 'leave b', 'leave div'])
})

test('pointer capture ends with the pointer', () => {
  const box = mount('<div></div>')
  const log = []
  box.addEventListener('lostpointercapture', (event) => log.push(event.pointerId))
  box.setPointerCapture(4)
  assert.equal(box.hasPointerCapture(4), true)
  assert.equal(host.captured.get(4), box._id)
  host.pointer('pointerup', box._id, { pointerId: 4 })
  assert.deepEqual(log, [4])
  assert.equal(box.hasPointerCapture(4), false)
})

test('focus events and activeElement', () => {
  const [first, second] = (mount('<input><input>'), body.children)
  const log = []
  body.addEventListener('focusin', (event) => log.push(event.relatedTarget === first))
  first.focus()
  second.focus()
  assert.equal(document.activeElement, second)
  assert.deepEqual(log, [false, true])
  second.remove()
  assert.equal(document.activeElement, body)
})

/** What the page hears of the focus, and what `document.hasFocus()` says in each listener. */
function hearFocus(page = document) {
  const log = []
  const view = page.defaultView
  const hear = (event) => log.push(`${event.type} ${event.target === view ? 'window' : (event.target.localName ?? 'document')} ${page.hasFocus()}${event.relatedTarget ? ' related' : ''}`)
  const TYPES = ['change', 'focus', 'blur', 'focusin', 'focusout', 'visibilitychange']
  for (const type of TYPES) view.addEventListener(type, hear, true)
  return { take: () => log.splice(0), stop: () => TYPES.forEach((type) => view.removeEventListener(type, hear, true)) }
}
const LOST = ['blur input false', 'focusout input false', 'blur window false']
const BACK = ['focus window true', 'focus input true', 'focusin input true']

test('the window loses the keyboard and gets it back, with the events of Chrome', () => {
  const [field, button] = (mount('<input><button>Go</button>'), body.children)
  const { take, stop } = hearFocus()
  host.focusWindow(false)
  assert.deepEqual([take(), document.hasFocus()], [['blur window false'], false], 'nothing has the focus')
  host.focusWindow(true)
  assert.deepEqual([take(), document.hasFocus()], [['focus window true'], true])

  field.focus()
  host.type(field._id, 'draft')
  take()
  host.focusWindow(false)
  assert.deepEqual([take(), document.activeElement, document.visibilityState], [['change input false', ...LOST], field, 'visible'])
  host.focusWindow(true)
  assert.deepEqual(take(), BACK)
  host.focusWindow(false)
  assert.deepEqual(take(), LOST, 'the change was told')
  host.focusWindow(true)
  field.value = 'by script'
  take()
  host.focusWindow(false)
  assert.deepEqual(take(), LOST, 'only the user makes a change')

  // Scripts move the focus while the window is away.
  button.focus()
  field.focus()
  button.focus()
  assert.deepEqual([take(), document.activeElement], [[], button])
  host.focusWindow(true)
  assert.deepEqual(take(), BACK.map((entry) => entry.replace('input', 'button')))
  host.focusWindow(false)
  assert.deepEqual(take(), LOST.map((entry) => entry.replace('input', 'button')), 'a button has no change')
  button.blur()
  host.focusWindow(true)
  assert.deepEqual(take(), ['focus window true'])

  // A listener of `window` moves the focus on.
  button.focus()
  host.focusWindow(false)
  take()
  globalThis.addEventListener('focus', () => field.focus(), { once: true })
  host.focusWindow(true)
  assert.deepEqual(take(), ['focus window true', 'blur button true related', 'focusout button true related', 'focus input true related', 'focusin input true related'])
  stop()
})

test('a page is in use from the first press on, also in a window that never takes the keyboard', () => {
  const [field, text] = (mount('<input><p>Text</p>'), body.children)
  const { take, stop } = hearFocus()
  host.focusWindow(false)
  field.focus()
  host.pointer('pointermove', text._id, { pointerType: 'mouse' })
  assert.deepEqual([take(), document.hasFocus()], [['blur window false'], false], 'the mouse only crosses it')
  host.tap(text._id)
  assert.deepEqual([take(), document.hasFocus()], [BACK, true])
  host.focusWindow(true)
  assert.deepEqual(take(), [], 'the window got the keyboard after the press that asked for it')
  host.focusWindow(false)
  assert.deepEqual([take(), document.hasFocus()], [LOST, false])
  host.key(field._id, 'a')
  assert.deepEqual([take(), document.hasFocus()], [BACK, true])
  host.focusWindow(true)
  stop()
})

test('an app in the background has no focus, whether the engine says so or not', () => {
  const field = mount('<input>')
  field.focus()
  const { take, stop } = hearFocus()
  document.setVisibility('hidden')
  assert.deepEqual([take(), document.hasFocus()], [[...LOST, 'visibilitychange document false'], false])
  host.focusWindow(false)
  host.focusWindow(true)
  assert.deepEqual([take(), document.hasFocus()], [[], false])
  document.setVisibility('visible')
  assert.deepEqual([take(), document.hasFocus()], [['visibilitychange document false', ...BACK], true])
  // The window says it first and is back last.
  host.focusWindow(false)
  assert.deepEqual(take(), LOST)
  document.setVisibility('hidden')
  document.setVisibility('visible')
  assert.deepEqual(take(), Array(2).fill('visibilitychange document false'))
  host.focusWindow(true)
  assert.deepEqual(take(), BACK)
  stop()
})

test('a page that goes takes its focus, its layers and what is below the mouse along', async () => {
  mount('<main><p>Text <b>bold</b></p><section><input value="x"><select><option>One</option></select><button>Go</button><dialog>Sure?</dialog></section></main><aside></aside>')
  const [page, aside] = body.children
  const [input, select, button, dialog] = page.querySelector('section').children
  dialog.showModal()
  dialog.close()
  select.focus()
  host.tap(select._id)
  const { _bridge: bridge } = document
  assert.equal(bridge.overlays.size, 1)
  dialog.showModal()
  input.focus()
  host.pointer('pointerover', button._id)
  host.pointer('pointerdown', button._id)
  await Promise.resolve()
  host.flush()
  const nodes = [page, ...page.querySelectorAll('*'), page.querySelector('b').firstChild]
  const known = nodes.filter((node) => node._id)
  const [size, ids] = [bridge.size, known.map((node) => node._id)]
  const log = []
  for (const type of ['focusout', 'blur', 'click', 'pointerout', 'close']) page.addEventListener(type, (event) => log.push(event.type), true)

  page.remove()
  assert.deepEqual([document.activeElement, bridge.layers.length, bridge.overlays.size], [body, 0, 0])
  assert.deepEqual(known.filter((node) => node._id), [], 'no node has its number')
  assert.ok(bridge.size <= size - known.length)
  // The engine can still have an event for one of the numbers in its queue: a new node of this turn does not get it.
  for (const id of ids) host.pointer('click', id)
  aside.innerHTML = '<i></i>'.repeat(ids.length)
  assert.deepEqual([...aside.children].filter((node) => ids.includes(node._id)), [])
  assert.deepEqual(log, [])
  await inStep(assert)
  // From the next turn on the numbers come back, and the engine learns of the page as of a new one.
  const top = Math.max(...ids, ...[...aside.children].map((node) => node._id))
  body.append(page)
  assert.ok(known.every((node) => node._id && node._id <= top + 1), 'no new numbers')
  assert.equal(select.value, 'One')
  await inStep(assert)
  body.replaceChildren()
  await inStep(assert)
})

test('checkbox, radio and label', () => {
  const form = mount('<form><label>x<input type="checkbox"></label><input type="radio" name="r" checked><input type="radio" name="r" id="two"><label for="two">2</label></form>')
  const [box, one, two] = form.querySelectorAll('input')
  let changes = 0
  form.addEventListener('change', () => changes++)
  host.tap(form.firstChild._id)
  assert.equal(box.checked, true)
  box.addEventListener('click', (event) => event.preventDefault(), { once: true })
  host.tap(box._id)
  assert.equal(box.checked, true)
  host.tap(form.lastChild._id)
  assert.deepEqual([one.checked, two.checked, changes], [false, true, 2])
  host.flush()
  assert.equal(host.batch.nodes.get(two._id).state & 64, 64)
})

test('submit: validation, Enter, submitter and a disabled button', () => {
  const form = mount('<form><input required type="email"><button value="go"><i>Go</i></button><button type="button" disabled></button></form>')
  const [input, go, off] = form.querySelectorAll('input,button')
  const log = []
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    log.push(event.submitter?.value)
  })
  input.addEventListener('invalid', () => log.push('invalid'))
  off.addEventListener('click', () => log.push('disabled'))
  host.tap(go.firstChild._id)
  assert.equal(document.activeElement, input)
  host.type(input._id, 'a@b.co')
  assert.equal(input.value, 'a@b.co')
  host.key(input._id, 'Enter')
  host.tap(off._id)
  assert.deepEqual(log, ['invalid', 'go'])
  form.reset()
  assert.equal(input.value, '')
})

test('Enter tells the change before the submit, and only once', () => {
  const form = mount('<form><input value="a"><button>Go</button></form>')
  const input = form.firstChild
  const log = []
  form.addEventListener('change', () => log.push(`change ${input.value}`))
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    log.push('submit')
  })
  const change = () => host.send({ type: 'change', target: input._id, data: null, inputType: '' })
  host.type(input._id, 'ab')
  host.key(input._id, 'Enter')
  change() // The engine sends its own one after the key.
  assert.deepEqual(log, ['change ab', 'submit'])
  host.type(input._id, 'abc')
  change()
  input.value = 'script'
  host.key(input._id, 'Enter')
  assert.deepEqual(log.slice(2), ['change abc', 'submit'])
})

test('a dismissed dialog forgets its earlier answer', () => {
  const dialog = mount('<dialog></dialog>')
  dialog.showModal()
  dialog.close('yes')
  dialog.showModal()
  host.send({ type: 'dismiss', target: dialog._id, reason: 'escape' })
  assert.deepEqual([dialog.open, dialog.returnValue], [false, ''])
})

test('dialog: modal, Back, cancel, close event and method=dialog', async () => {
  const dialog = mount('<dialog><form method="dialog"><button value="yes">ok</button></form></dialog>')
  const log = []
  dialog.addEventListener('close', () => log.push(`close ${dialog.returnValue}`))
  dialog.showModal()
  assert.deepEqual(host.topLayer, [{ id: dialog._id, kind: 'modal' }])
  assert.equal(dialog.matches(':modal'), true)
  const keep = (event) => event.preventDefault()
  dialog.addEventListener('cancel', keep)
  host.send({ type: 'dismiss', target: dialog._id, reason: 'back' })
  assert.equal(dialog.open, true)
  dialog.removeEventListener('cancel', keep)
  host.send({ type: 'dismiss', target: dialog._id, reason: 'back' })
  assert.equal(dialog.open, false)
  assert.deepEqual(host.topLayer, [])
  assert.deepEqual(log, [])
  await task()
  dialog.showModal()
  host.tap(dialog.querySelector('button')._id)
  await task()
  assert.deepEqual(log, ['close ', 'close yes'])
  dialog.showModal()
  dialog.remove()
  await inStep(assert)
  assert.deepEqual(host.topLayer, [])
})

test('details and links', async () => {
  const details = mount('<details><summary><b>more</b></summary><a href="/x" target="_blank"><i></i></a></details>')
  let toggles = 0
  details.addEventListener('toggle', () => toggles++)
  host.tap(details.querySelector('b')._id)
  await task()
  assert.deepEqual([details.open, toggles], [true, 1])
  const seen = []
  document.onNavigate = (navigation) => seen.push(navigation)
  host.tap(details.querySelector('i')._id)
  assert.deepEqual(seen, [{ href: '/x', target: '_blank', download: null }])
})

test('an app can name the box that scrolls its page', () => {
  mount('<section><p></p></section>')
  const box = body.querySelector('section')
  host.metrics.set(box._id, { client: { x: 0, y: 0, width: 100, height: 100 }, scrollWidth: 100, scrollHeight: 1000, scrollTop: 40 })
  const log = []
  const page = new AbortController()
  globalThis.addEventListener('scroll', (event) => log.push(event.target.localName), { signal: page.signal })
  const engine = () => host.send({ type: 'scroll', target: box._id })
  engine()
  assert.deepEqual([log.splice(0), window.scrollY], [[], 0])
  document.scrollingElement = box
  engine()
  assert.deepEqual([log.splice(0), window.scrollY], [['section'], 40])
  window.scrollTo(0, 70)
  assert.equal(box.scrollTop, 70)
  // A box that left the document is no page.
  box.remove()
  assert.equal(document.scrollingElement, document.documentElement)
  document.scrollingElement = null
  page.abort()
})

test('a script that scrolls gets one `scroll` at the end of its turn', async () => {
  mount('<section><p><b></b></p></section>')
  const [outer, inner] = [body.querySelector('section'), body.querySelector('p')]
  const long = { client: { x: 0, y: 0, width: 100, height: 100 }, scrollWidth: 100, scrollHeight: 1000 }
  for (const box of [outer, inner]) host.metrics.set(box._id, long)
  const engine = (box) => host.send({ type: 'scroll', target: box._id })
  const log = []
  const [stop, page] = [new AbortController(), new AbortController()]
  document.addEventListener('scroll', (event) => log.push(event.target.localName), { capture: true, signal: page.signal })
  globalThis.addEventListener('scroll', () => log.push('bubbles'), { signal: page.signal })

  inner.scrollTop = 5
  outer.scrollTop = 6
  inner.scrollTop = 7
  assert.deepEqual(log, [])
  await Promise.resolve()
  assert.deepEqual(log.splice(0), ['p', 'section'])
  // The engine sends its own in the next frame. It only counts when the box went on since then.
  engine(inner)
  host.metrics.set(outer._id, { ...long, scrollTop: 60 })
  engine(outer)
  assert.deepEqual(log.splice(0), ['section'])
  engine(inner)
  assert.deepEqual(log.splice(0), ['p'])

  inner.scrollTop = 7
  await Promise.resolve()
  assert.deepEqual(log, [])

  await task()
  // A listener that always scrolls gets one event in a frame, as in browsers. The next one comes with the next frame.
  inner.addEventListener('scroll', () => inner.scrollTop++, { signal: stop.signal })
  inner.scrollTop = 20
  await task()
  assert.deepEqual([log.splice(0), inner.scrollTop], [['p'], 21])
  engine(inner)
  await task()
  assert.deepEqual([log.splice(0), inner.scrollTop], [['p'], 22])
  stop.abort()
  // Also when it scrolls after a promise, as Vue does.
  const late = new AbortController()
  inner.addEventListener('scroll', () => void Promise.resolve().then(() => inner.scrollTop++), { signal: late.signal })
  engine(inner)
  await task()
  assert.deepEqual([log.splice(0), inner.scrollTop], [['p'], 23])
  late.abort()
  engine(inner)
  assert.deepEqual(log.splice(0), ['p'])
  // Another task of the same frame does not wait.
  await task()
  inner.scrollTop = 40
  await Promise.resolve()
  assert.deepEqual(log.splice(0), ['p'])
  engine(inner)
  assert.deepEqual(log, [])

  // `scrollIntoView` and `focus` can scroll each box around the element.
  host.scrollIntoView = () => [outer, inner].forEach((box) => host.metrics.set(box._id, { ...long, scrollTop: 300 }))
  body.querySelector('b').scrollIntoView()
  await Promise.resolve()
  assert.deepEqual(log.splice(0), ['p', 'section'])
  delete host.scrollIntoView
  for (const box of [outer, inner]) engine(box)

  // A box that goes away takes its event with it, and the next one with its number gets none.
  inner.scrollTop = 1
  inner.remove()
  await task()
  assert.deepEqual(log, [])
  host.metrics.set(document.documentElement._id, long)
  document.documentElement.scrollTop = 9
  await task()
  assert.deepEqual(log.splice(0), ['html', 'bubbles'])
  engine(document.documentElement)
  assert.deepEqual(log, [])
  host.metrics.clear()
  page.abort()
})

test('a `scroll` of the engine makes no timer and no promise, and holds back no later one', async () => {
  const box = mount('<p></p>')
  host.metrics.set(box._id, { client: { x: 0, y: 0, width: 100, height: 100 }, scrollWidth: 100, scrollHeight: 1000 })
  const [tasks, log, page] = [[], [], new AbortController()]
  const { setTimeout, requestAnimationFrame, Promise: Native } = globalThis
  let made = 0
  host.queueTask = (callback) => tasks.push(callback)
  box.addEventListener('scroll', () => log.push(box.scrollTop), { signal: page.signal })
  try {
    globalThis.setTimeout = (...values) => (made++, setTimeout(...values))
    globalThis.requestAnimationFrame = (...values) => (made++, requestAnimationFrame?.(...values))
    globalThis.Promise = class extends Native {
      constructor(run) {
        super(run)
        made++
      }
    }
    for (let frame = 0; frame < 100; frame++) {
      host.send({ type: 'scroll', target: box._id })
      host.send({ type: 'scroll', target: box._id })
      assert.equal(tasks.length, 1)
      tasks.pop()()
    }
  } finally {
    Object.assign(globalThis, { setTimeout, requestAnimationFrame, Promise: Native })
  }
  assert.deepEqual([made, log.splice(0).length], [0, 200])

  // No event of the engine comes any more. A script that scrolls now, or later in the frame of the last event, gets its own at once.
  box.scrollTop = 40
  await Promise.resolve()
  assert.deepEqual(log.splice(0), [40])
  // Without a `scroll` of the engine there is nothing to do.
  host.tap(box._id)
  host.send({ type: 'scrollend', target: box._id })
  assert.equal(tasks.length, 0)
  delete host.queueTask
  host.metrics.clear()
  page.abort()
})

test('what was scrolled ends with the host, and with a box that leaves the document', async () => {
  const size = { client: { x: 0, y: 0, width: 100, height: 100 }, scrollWidth: 100, scrollHeight: 1000 }
  const [page, log] = [new Document(), []]
  const box = page.createElement('p')
  page.body.append(box)
  page.addEventListener('scroll', () => log.push(box.scrollTop), true)
  const connect = () => {
    const [engine, tasks] = [new FakeHost(), []]
    engine.queueTask = (callback) => tasks.push(callback)
    page.attach(engine, ENVIRONMENT)
    engine.metrics.set(box._id, size)
    return { engine, tasks, scroll: () => engine.send({ type: 'scroll', target: box._id }) }
  }
  const byScript = async (top) => {
    box.scrollTop = top
    await Promise.resolve()
    return log.splice(0)
  }
  const old = connect()
  old.scroll()
  assert.deepEqual([log.splice(0), await byScript(5)], [[0], []])
  page.detach()
  const now = connect()
  assert.deepEqual(await byScript(6), [6])
  now.scroll()
  now.engine.metrics.set(box._id, { ...size, scrollTop: 7 })
  now.scroll()
  assert.deepEqual(log.splice(0), [7])
  // The task of the old host changes nothing for the new one.
  old.tasks.forEach((run) => run())
  assert.deepEqual(await byScript(8), [])
  now.tasks.forEach((run) => run())
  assert.deepEqual(await byScript(9), [9])

  // `<KeepAlive>` takes the box away before the engine sends its event, so none comes.
  const kept = page.createElement('div')
  kept.append(box)
  page.body.append(box)
  assert.deepEqual(await byScript(10), [10])
  page.detach()
})

test(':hover and :active follow the mouse, and only the press of a finger', () => {
  mount('<section id="s"><p id="p"><b id="b"></b></p><i id="i"></i></section>')
  const [section, p, b, i] = [body.firstChild, ...body.querySelectorAll('p, b, i')]
  const ids = (selector) => section.querySelectorAll(selector).map(({ id }) => id).join('')
  const mouse = (type, element, init) => host.pointer(type, element._id, { pointerType: 'mouse', ...init })

  // A touch screen only listens when a script asks.
  const [other, touch] = [new FakeHost(), new Document()]
  touch.attach(other, ENVIRONMENT)
  const listens = () => other.listened.has(`${touch.documentElement._id} pointerout`)
  assert.equal(listens(), false)
  touch.body.matches(':hover')
  assert.equal(listens(), true)
  touch.detach()

  assert.equal(ids(':hover') + ids(':active'), '')
  host.pointer('pointerover', b._id)
  host.pointer('pointerdown', b._id)
  assert.deepEqual([ids(':hover'), ids(':active')], ['', 'pb'])
  host.pointer('pointercancel', b._id)
  host.pointer('pointerout', b._id)
  assert.deepEqual([ids(':hover'), ids(':active')], ['', ''])

  mouse('pointerover', b)
  assert.deepEqual([ids(':hover'), section.matches(':hover'), b.closest('p:hover'), ids(':not(:hover)')], ['pb', true, p, 'i'])
  const log = []
  b.addEventListener('pointerout', () => log.push(b.matches(':hover'), i.matches(':hover')), { once: true })
  mouse('pointerout', b, { related: i._id })
  mouse('pointerover', i, { related: b._id })
  assert.deepEqual([log, ids(':hover')], [[false, true], 'i'])
  mouse('pointerdown', i, { button: 2, buttons: 2 })
  assert.equal(ids(':active'), 'i')
  mouse('pointerup', i, { button: 2 })
  assert.equal(ids(':active'), '')

  // The parent takes the place of what goes away, also of what the document keeps.
  mouse('pointerout', i, { related: b._id })
  mouse('pointerover', b, { related: i._id })
  mouse('pointerdown', b, { buttons: 1 })
  b.remove()
  assert.deepEqual([ids(':hover'), ids(':active')], ['p', 'p'])
  document.createElement('div').append(p)
  assert.deepEqual([ids(':hover'), section.matches(':hover:active'), p.matches(':hover')], ['', true, false])
  mouse('pointerup', section)
  mouse('pointerout', section)
  assert.equal(document.querySelector(':hover, :active'), null)

  const label = mount('<label><i>Name</i><input></label>')
  mouse('pointerover', label.firstChild)
  assert.equal(document.querySelector('input:hover'), label.lastChild)
  mouse('pointerout', label.firstChild)
})

test('title: a mouse that rests shows it, a press, a key or another element hides it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  mount('<section title="Outer"><button title="Save">S</button><i title=""></i></section><p></p>')
  const [section, p] = body.children
  const [button, none] = section.children
  const tips = () => [...document._bridge.overlays].map(({ root }) => root.textContent)
  let old = null
  const move = (to) => {
    host.pointer('pointerout', (old ?? p)._id, { pointerType: 'mouse', related: to._id })
    host.pointer('pointerover', to._id, { pointerType: 'mouse', x: 50, y: 60, related: old?._id ?? 0 })
    old = to
  }
  const after = (element, ms) => (t.mock.timers.tick(ms), tips())
  // Not on a touch screen.
  move(button)
  assert.deepEqual(after(button, 1000), [])
  move(p)
  document.setEnvironment({ ...ENVIRONMENT, hover: true })

  move(button)
  assert.deepEqual([after(button, 400), host.listened.has(`${button._id} pointermove`)], [[], true])
  // The time starts again with each move.
  host.pointer('pointermove', button._id, { pointerType: 'mouse', x: 70, y: 80 })
  assert.deepEqual([after(button, 400), after(button, 100)], [[], ['Save']])
  const [{ root }] = document._bridge.overlays
  assert.deepEqual([root.style.left, root.style.top, root.getAttribute('role')], ['70px', '102px', 'tooltip'])
  assert.deepEqual([document.querySelector('.vg-tooltip'), document.handleBack()], [null, false])
  move(section)
  assert.deepEqual([tips(), after(section, 500)], [[], ['Outer']])
  move(none)
  assert.deepEqual([after(none, 1000), host.listened.has(`${section._id} pointermove`)], [[], false])

  // After a press it only comes back with another text, or after a way round.
  move(button)
  after(button, 500)
  host.tap(button._id, { pointerType: 'mouse' })
  assert.deepEqual(tips(), [])
  const rest = () => {
    host.pointer('pointermove', button._id, { pointerType: 'mouse', x: 70, y: 80 })
    return after(button, 500)
  }
  assert.deepEqual(rest(), [])
  button.title = 'Saved'
  assert.deepEqual(rest(), ['Saved'])
  host.key(button._id, 'a')
  assert.deepEqual(tips(), [])
  move(p)
  move(button)
  assert.deepEqual([after(button, 500), after(button, 10_000)], [['Saved'], []])

  // It goes when the window loses the keyboard, also while the mouse still waits.
  move(p)
  move(button)
  after(button, 500)
  host.focusWindow(false)
  assert.deepEqual([tips(), rest()], [[], []])
  host.focusWindow(true)
  move(p)
  move(button)
  after(button, 400)
  host.focusWindow(false)
  assert.deepEqual(after(button, 1000), [])
  host.focusWindow(true)

  // It goes with its element, and the parent takes the place.
  move(p)
  move(button)
  after(button, 500)
  button.remove()
  await Promise.resolve()
  assert.deepEqual([tips(), after(section, 500)], [[], ['Outer']])
  section.remove()
  await Promise.resolve()
  assert.deepEqual([tips(), after(body, 1000)], [[], []])
  document.setEnvironment(ENVIRONMENT)
  t.mock.timers.reset()
  await inStep(assert)
})

test('events of another library reach window', async () => {
  const { installDom } = await import('../dist/index.js')
  const listeners = {}
  const other = { addEventListener: (type, listener) => (listeners[type] = listener) }
  installDom(other)
  const seen = []
  other.window.addEventListener('popstate', (event) => seen.push(event.state, event.currentTarget === other))
  listeners.popstate({ type: 'popstate', state: 5 })
  assert.deepEqual(seen, [5, true])
})

test('a closed dialog does not keep the focus when its opener is gone', () => {
  document.body.innerHTML = '<dialog><input></dialog>'
  const dialog = document.body.firstElementChild
  dialog.showModal()
  dialog.firstElementChild.focus()
  dialog.close()
  assert.equal(document.activeElement, document.body)
})

test('auxclick: the other buttons of the mouse', () => {
  const [first, second] = mount('<section><b></b><i></i></section>').children
  const section = first.parentElement
  const log = []
  const types = ['mousedown', 'mouseup', 'auxclick', 'click', 'dblclick']
  const listener = ({ type, target, button, buttons, detail }) => log.push(`${type} ${target.localName} ${button} ${buttons} ${detail}`)
  for (const type of types) section.addEventListener(type, listener)
  const press = (from, to, init) => {
    host.pointer('pointerdown', from._id, { pointerType: 'mouse', buttons: 1 << init.button, ...init })
    host.pointer('pointerup', to._id, { pointerType: 'mouse', buttons: 0, ...init })
    return log.splice(0)
  }
  // The fourth button of a mouse, for "back".
  assert.deepEqual(press(first, first, { button: 3 }), ['mousedown b 3 8 1', 'mouseup b 3 0 1', 'auxclick b 3 0 1'])
  assert.deepEqual(press(first, first, { button: 3 }), ['mousedown b 3 8 2', 'mouseup b 3 0 2', 'auxclick b 3 0 2'])
  assert.deepEqual(press(first, second, { button: 1 }), ['mousedown b 1 2 1', 'mouseup i 1 0 1', 'auxclick section 1 0 1'])
  // Too far away for a double click. The main button and a finger have `click`.
  assert.equal(press(first, first, { button: 1, x: 90 })[0], 'mousedown b 1 2 1')
  assert.deepEqual(press(first, first, { button: 0 }), ['mousedown b 0 1 1', 'mouseup b 0 0 1'])
  assert.deepEqual(press(first, first, { button: 0, pointerType: 'touch' }), [])
  // What goes away while the button is down leaves the press to its parent.
  host.pointer('pointerdown', second._id, { pointerType: 'mouse', button: 2, buttons: 2 })
  second.remove()
  host.pointer('pointerup', section._id, { pointerType: 'mouse', button: 2 })
  assert.deepEqual(log.splice(0).slice(-1), ['auxclick section 2 0 1'])

  // A disabled control gets only the pointer events of a mouse.
  const button = mount('<button disabled><b></b></button>')
  const all = [...types, 'pointerdown', 'pointerup']
  for (const type of all) body.addEventListener(type, listener)
  assert.deepEqual(press(button.firstChild, button.firstChild, { button: 0 }), ['pointerdown b 0 1 0', 'pointerup b 0 0 0'])
  for (const type of all) body.removeEventListener(type, listener)
})

test('createEvent makes an event the old way', () => {
  const event = document.createEvent('Event')
  event.initEvent('keydown', true, true)
  assert.deepEqual([event.type, event.bubbles, event.cancelable, event.constructor.name], ['keydown', true, true, 'Event'])
  assert.equal(document.createEvent('HTMLEvents').type, '')
  assert.throws(() => document.createEvent('NoEvent'), { name: 'NotSupportedError' })
})
