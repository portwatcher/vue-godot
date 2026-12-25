import assert from 'node:assert/strict'
import test from 'node:test'
import { document, host, inStep, task } from './setup.mjs'

const { body } = document
const mount = (html) => {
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
  box.addEventListener('mousedown', (event) => event.preventDefault())
  assert.deepEqual(host.pointer('pointerdown', box._id, { pointerType: 'mouse' }), { prevented: true })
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
