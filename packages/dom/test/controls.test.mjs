import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { Document } from '../dist/index.js'
import { FakeHost } from '../dist/testing.js'
import { document, ENVIRONMENT, host, inStep, testClipboard } from './setup.mjs'

const { body } = document
const task = () => new Promise((done) => setTimeout(done, 1))
const mount = (html) => {
  body.innerHTML = html
  host.flush()
  return body.firstChild
}
/** Nodes that only the engine has: the sheets of the DOM itself. */
const overlay = () => host.batch.nodes.get(host.batch.root).children.at(-1)
const inside = (tag, node = overlay()) => node.children.flatMap((child) => [...(child.tag === tag ? [child] : []), ...inside(tag, child)])
const text = (node) => (node.tag === '#text' ? node.text : node.children.map(text).join(''))
const record = (target, ...types) => {
  const log = []
  for (const type of types) target.addEventListener(type, (event) => log.push(event.type))
  return log
}
beforeEach(() => {
  body.replaceChildren()
  document.platform = {}
  document.validationMessage = null
})

test('Back closes the topmost dialog, then says that nothing is left', () => {
  const page = mount('<div><dialog id="a"></dialog><dialog id="b"></dialog></div>')
  const [a, b] = page.children
  assert.equal(document.handleBack(), false)
  a.showModal()
  b.showModal()
  assert.equal(document.canHandleBack, true)
  const stay = (event) => event.preventDefault()
  b.addEventListener('cancel', stay)
  assert.equal(document.handleBack(), true)
  assert.deepEqual([a.open, b.open], [true, true])
  b.removeEventListener('cancel', stay)
  assert.equal(document.handleBack(), true)
  assert.deepEqual([a.open, b.open], [true, false])
  // Without `close()`: the attribute goes, or the whole element.
  a.open = false
  assert.deepEqual([document.canHandleBack, host.topLayer.length], [false, 0])
  a.showModal()
  page.remove()
  assert.equal(document.handleBack(), false)
})

test('a dialog that is moved out with its page leaves the top layer', () => {
  const page = mount('<div><dialog></dialog></div>')
  page.firstChild.showModal()
  document.createElement('div').append(page)
  assert.equal(document.canHandleBack, false)
  assert.equal(page.firstChild.matches(':modal'), false)
  assert.equal(page.firstChild.open, true)
})

test('select: list, keys, Back, and nothing of it in the document', async () => {
  const select = mount('<select><option>One</option><option disabled>Two</option><optgroup label="More"><option value="3">Three</option></optgroup></select>')
  const log = record(body, 'input', 'change', 'focusin', 'focusout', 'click', 'keydown')
  select.focus()
  host.tap(select._id)
  assert.deepEqual(inside('button').map(text), ['One', 'Two', 'Three'])
  assert.equal(host.topLayer.length, 1)
  assert.equal(document.querySelectorAll('button').length, 0)
  host.focus(inside('button')[0].id)
  assert.equal(document.activeElement, select)
  host.key(inside('button')[0].id, 'ArrowDown')
  assert.equal(host.focused, inside('button')[2].id)
  host.tap(inside('button')[2].id)
  assert.equal(select.value, '3')
  assert.equal(host.topLayer.length, 0)
  assert.deepEqual(log, ['focusin', 'click', 'input', 'change'])
  host.key(select._id, 'ArrowUp')
  assert.equal(select.value, 'One')
  host.key(select._id, ' ')
  assert.equal(document.handleBack(), true)
  assert.equal(document.handleBack(), false)
  assert.equal(select.value, 'One')
  select.showPicker()
  body.replaceChildren()
  assert.equal(host.topLayer.length, 0)
  await inStep(assert)
})

test('a multiple select stays open', () => {
  const select = mount('<select multiple><option>a</option><option>b</option></select>')
  host.tap(select._id)
  for (const row of inside('button')) host.tap(row.id)
  assert.deepEqual(select.selectedOptions.map((option) => option.value), ['a', 'b'])
  host.pointer('click', overlay().id, { x: 5, y: 5 })
  assert.equal(host.topLayer.length, 0)
})

test('range: the engine moves the thumb; steps and limits', async () => {
  const range = mount('<input type="range" min="0" max="1" step="0.1" value="0.5">')
  const log = record(range, 'input', 'change')
  host.type(range._id, '0.3')
  assert.equal(range.value, '0.3')
  host.type(range._id, '0.9')
  host.send({ type: 'change', target: range._id })
  assert.equal(range.value, '0.9')
  assert.deepEqual(log, ['input', 'input', 'change'])
  range.value = '0.44'
  await task()
  host.flush()
  assert.equal(host.getTextState(range._id).value, '0.4')
  range.value = '7'
  assert.equal(range.value, '1')
  const uneven = mount('<input type="range" min="1" max="10" step="4">')
  assert.equal(uneven.value, '5')
  uneven.value = 10
  assert.equal(uneven.value, '9')
})

test('number: steps and text that is no number', () => {
  const field = mount('<input type="number" min="1" max="4" step="0.5" value="1">')
  const log = record(field, 'input', 'change')
  host.key(field._id, 'ArrowUp')
  assert.deepEqual([field.value, log.join()], ['1.5', 'input,change'])
  field.stepUp(20)
  assert.equal(field.value, '4')
  host.type(field._id, '1e')
  assert.deepEqual([field.value, field.validity.badInput, field.validationMessage], ['', true, 'Please enter a number.'])
  field.value = 2
  assert.equal(field.validity.valid, true)
})

test('color: palette, own value and the platform', async () => {
  const input = mount('<input type="color" value="#FF0000">')
  assert.equal(input.value, '#ff0000')
  const log = record(input, 'input', 'change')
  // The engine opens its own color window unless the click is taken.
  assert.equal(host.tap(input._id).prevented, true)
  const chosen = inside('button').find((node) => node.attributes.get('aria-label') !== input.value)
  host.tap(chosen.id)
  assert.equal(input.value, chosen.attributes.get('aria-label'))
  host.tap(input._id)
  const [field] = inside('input')
  host.type(field.id, '#12AB34')
  host.key(field.id, 'Enter')
  assert.deepEqual([input.value, host.topLayer.length, log.length], ['#12ab34', 0, 4])
  document.platform = { pickColor: async () => '#000001' }
  host.tap(input._id)
  await task()
  assert.equal(input.value, '#000001')
  input.value = 'red'
  assert.equal(input.value, '#000000')
})

test('file: pick, cancel, and a label for a hidden field', async () => {
  const form = mount('<form><label for="f">Pick</label><input id="f" type="file" class="hidden" accept="image/*" required></form>')
  const input = form.lastChild
  const log = record(form, 'change', 'cancel')
  const files = [{ name: 'a.png' }]
  let answer = files
  document.platform = { pickFiles: async (asked) => (assert.equal(asked.accept, 'image/*'), answer) }
  assert.equal(input.validity.valueMissing, true)
  host.tap(form.firstChild._id)
  await task()
  assert.deepEqual([input.files, input.value !== '', input.validity.valid], [files, true, true])
  answer = null
  input.click()
  await task()
  assert.deepEqual(input.files, files)
  assert.deepEqual(log, ['change', 'cancel'])
  input.value = ''
  assert.equal(input.files, null)
  // One dialog, also after a second click while it is open.
  let dialogs = 0
  document.platform = { pickFiles: () => (dialogs++, task().then(() => files)) }
  input.click()
  input.click()
  await task(20)
  assert.deepEqual([dialogs, log.length], [1, 3])
  input.click()
  assert.equal(dialogs, 2)
  await task(20)
})

test('a picker of the app that fails counts as cancelled', async () => {
  const form = mount('<form><input type="file"><input type="date" value="2026-01-02"><input type="color" value="#010203"></form>')
  const log = record(form, 'input', 'change', 'cancel')
  const warnings = []
  const { warn } = console
  console.warn = (message) => warnings.push(message)
  try {
    for (const fail of [async () => { throw new Error('No activity') }, () => { throw new Error('No activity') }]) {
      document.platform = { pickFiles: fail, pickDate: fail, pickColor: fail }
      for (const input of form.children) input.showPicker()
      await task()
    }
  } finally {
    console.warn = warn
  }
  assert.deepEqual(log, ['cancel', 'cancel'])
  assert.deepEqual([...form.children].map(({ value }) => value), ['', '2026-01-02', '#010203'])
  assert.equal(warnings.length, 6)
  assert.match(warnings[0], /failed: No activity/)
})

test('validation: message on the screen, own texts, the invalid state', async () => {
  const form = mount('<form><input required minlength="3"><button>Go</button></form>')
  const [input, button] = form.children
  const invalid = () => (host.flush(), (host.batch.nodes.get(input._id).state & 1024) !== 0)
  assert.equal(invalid(), true)
  let submits = 0
  form.addEventListener('submit', (event) => (event.preventDefault(), submits++))
  host.tap(button._id)
  assert.equal(document.activeElement, input)
  assert.equal(text(overlay()), 'Please fill out this field.')
  // A message is nothing that Back closes.
  assert.equal(document.canHandleBack, false)
  host.type(input._id, 'ab')
  assert.equal(host.topLayer.length, 0)
  assert.deepEqual([input.validity.tooShort, invalid()], [true, true])
  document.validationMessage = (reason) => (reason === 'tooShort' ? 'Zu kurz' : null)
  assert.equal(input.validationMessage, 'Zu kurz')
  host.type(input._id, 'abc')
  assert.equal(invalid(), false)
  input.setCustomValidity('No')
  assert.deepEqual([invalid(), input.validationMessage], [true, 'No'])
  input.setCustomValidity('')
  // Script may set any length.
  input.value = 'a'
  assert.equal(input.validity.valid, true)
  host.tap(button._id)
  assert.equal(submits, 1)
  await inStep(assert)
})

test('checkValidity: what limits a control, and what takes it out', async () => {
  const cases = [
    // Nothing limits these.
    ['<input>', true], ['<input type="checkbox">', true], ['<input type="radio">', true], ['<textarea></textarea>', true],
    ['<select><option value="">-</option></select>', true], ['<input type="range">', true], ['<input type="email">', true],
    ['<input required>', false], ['<input required value="a">', true], ['<textarea required></textarea>', false],
    ['<select required><option value="">-</option><option>1</option></select>', false], ['<select required><option>1</option></select>', true],
    ['<input type="checkbox" required>', false], ['<input type="checkbox" required checked>', true],
    ['<input pattern="[a-z]+" value="1">', false], ['<input pattern="[a-z]+" value="a">', true],
    ['<input type="email" value="nobody">', false], ['<input type="url" value="nowhere">', false],
    ['<input type="number" min="3" value="1">', false], ['<input type="number" max="3" value="4">', false],
    ['<input type="number" value="1.5">', false], ['<input type="number" step="0.5" value="1.5">', true],
    // The user cannot change these.
    ['<input required disabled>', true], ['<input required readonly>', true], ['<fieldset disabled><p><input required></p></fieldset>', true],
    ['<fieldset disabled><input type="checkbox"></fieldset>', true], ['<button required>b</button>', true],
  ]
  for (const [html, valid] of cases) {
    const top = mount(html)
    const control = top.localName === 'fieldset' ? top.querySelector('input') : top
    const invalid = () => (host.flush(), (host.batch.nodes.get(control._id).state & 1024) !== 0)
    const log = record(control, 'invalid')
    assert.deepEqual([control.checkValidity(), log.length, invalid()], [valid, valid ? 0 : 1, !valid], html)
    // A text of the page makes each control invalid that the user can change.
    const changes = control.willValidate
    control.setCustomValidity('No')
    assert.deepEqual([control.checkValidity(), invalid(), control.validationMessage], [!changes, changes, changes ? 'No' : ''], html)
    control.setCustomValidity('')
    assert.deepEqual([control.checkValidity(), invalid()], [valid, !valid], html)
  }
  // A limit that comes and goes while the control is on the page.
  const box = mount('<input type="checkbox">')
  const state = () => (host.flush(), [box.checkValidity(), (host.batch.nodes.get(box._id).state & 1024) !== 0])
  assert.deepEqual(state(), [true, false])
  box.required = true
  assert.deepEqual(state(), [false, true])
  box.disabled = true
  assert.deepEqual(state(), [true, false])
  box.disabled = false
  assert.deepEqual(state(), [false, true])
  box.checked = true
  assert.deepEqual(state(), [true, false])
  box.checked = false
  box.required = false
  assert.deepEqual(state(), [true, false])
  // A form asks all of its controls.
  const form = mount('<form><input required><input type="checkbox"><input required></form>')
  const log = record(form, 'invalid')
  form.addEventListener('invalid', () => log.push('caught'), true)
  assert.deepEqual([form.checkValidity(), log], [false, ['caught', 'caught']])
  for (const input of form.elements) input.value = 'a'
  assert.equal(form.checkValidity(), true)
  await inStep(assert)
})

test('Enter submits without a button only from a single field', () => {
  let submits = 0
  const count = (event) => (event.preventDefault(), submits++)
  const two = mount('<form><input><input></form>')
  two.addEventListener('submit', count)
  host.key(two.firstChild._id, 'Enter')
  assert.equal(submits, 0)
  two.lastChild.remove()
  host.key(two.firstChild._id, 'Enter')
  assert.equal(submits, 1)
})

test('a label leaves links and buttons in it alone', () => {
  const label = mount('<label><input type="checkbox"><a href="/terms"><b>Terms</b></a><i>text</i></label>')
  const seen = []
  document.onNavigate = (navigation) => seen.push(navigation)
  host.tap(label.querySelector('b')._id)
  assert.equal(label.firstChild.checked, false)
  assert.deepEqual(seen, [{ href: '/terms', target: '', download: null }])
  host.tap(label.querySelector('i')._id)
  assert.equal(label.firstChild.checked, true)
})

test('links: address, fragment, download and window.open', () => {
  const seen = []
  document.onNavigate = (navigation) => seen.push(navigation)
  globalThis.location = { href: 'https://example.test/a/b?c#d' }
  const link = mount('<a href="../x?y=1#z" target="_blank">x</a>')
  assert.deepEqual([link.href, link.pathname, link.search, link.hash, link.host], ['https://example.test/x?y=1#z', '/x', '?y=1', '#z', 'example.test'])
  assert.equal(link.getAttribute('href'), '../x?y=1#z')
  host.tap(link._id)
  // The usual way to save a file, outside the document.
  const save = document.createElement('a')
  save.href = 'blob:null/1'
  save.download = 'a.txt'
  save.click()
  globalThis.open('/pay', '_self')
  assert.deepEqual(seen.map(({ href, target, download }) => [href, target, download]), [
    ['https://example.test/x?y=1#z', '_blank', null], ['blob:null/1', '', 'a.txt'], ['https://example.test/pay', '_self', null],
  ])
  mount('<a href="#top">up</a>').click()
  assert.equal(host.scrolls.at(-1).id, document.documentElement._id)
  assert.equal(seen.length, 3)
  // What a router does with its links.
  const routed = mount('<a href="/next">next</a>')
  routed.addEventListener('click', (event) => {
    const { metaKey, altKey, ctrlKey, shiftKey, defaultPrevented, button } = event
    assert.deepEqual([metaKey, altKey, ctrlKey, shiftKey, defaultPrevented, button], [false, false, false, false, false, 0])
    event.preventDefault()
  })
  host.tap(routed._id)
  assert.equal(seen.length, 3)
  delete globalThis.location
  document.setEnvironment(ENVIRONMENT)
})

// ------------------------------------------------------- with a mouse
const withMouse = async (run, size = {}) => {
  document.setEnvironment({ ...ENVIRONMENT, hover: true, ...size })
  try {
    await run()
  } finally {
    body.replaceChildren()
    document.setEnvironment(ENVIRONMENT)
  }
}
const styleOf = (node, name) => new Map((node.attributes.get('style') ?? '').split(';').map((entry) => entry.split(':').map((part) => part.trim()))).get(name)
const OPTIONS = '<option>Apple</option><option>Apricot</option><option disabled>Avocado</option><option>Banana</option><option>Blue berry</option>'
/** Opens the list at a control with the given box. The list is `tall` pixels high. */
const openAt = (select, box, tall) => {
  host.rects.set(select._id, { width: 100, height: 40, ...box })
  const { showTopLayer } = host
  host.showTopLayer = (id, kind) => {
    host.rects.set(id, { x: 0, y: 0, width: 160, height: tall })
    showTopLayer.call(host, id, kind)
  }
  host.tap(select._id)
  delete host.showTopLayer
  host.flush()
  return overlay()
}

test('with a mouse, the list opens beside its control', () => withMouse(async () => {
  const select = mount(`<select>${OPTIONS}</select>`)
  const list = openAt(select, { x: 20, y: 100 }, 200)
  assert.equal(list.tag, 'div')
  assert.deepEqual(['left', 'top', 'min-width', 'position'].map((name) => styleOf(list, name)), ['20px', '144px', '100px', 'fixed'])
  document.handleBack()
  // No space below, no space on the right.
  const above = openAt(select, { x: 380, y: 850 }, 200)
  assert.deepEqual(['left', 'top'].map((name) => styleOf(above, name)), [`${412 - 8 - 160}px`, `${850 - 4 - 200}px`])
  document.handleBack()
  // A list that is too long for both sides scrolls in the larger one.
  const long = openAt(select, { x: 20, y: 300 }, 899)
  assert.deepEqual(['top', 'max-height'].map((name) => styleOf(long, name)), ['344px', `${915 - 8 - 344}px`])
  // Another size of the window: the place is wrong now.
  document.setEnvironment({ ...ENVIRONMENT, hover: true, width: 500 })
  assert.equal(host.topLayer.length, 0)
}))

test('with a mouse, a list in a small window covers its control', () => withMouse(() => {
  const select = mount(`<select>${OPTIONS}</select>`)
  const list = openAt(select, { x: 10, y: 60 }, 180)
  assert.deepEqual(['top', 'max-height'].map((name) => styleOf(list, name)), [`${160 - 8 - 120}px`, '120px'])
}, { width: 200, height: 160 }))

test('with a mouse: keys, letters and the mouse in the open list', () => withMouse(async () => {
  const select = mount(`<select>${OPTIONS}</select>`)
  const log = record(body, 'input', 'change', 'keydown', 'focusin', 'focusout')
  select.focus()
  const open = () => {
    host.tap(select._id)
    return inside('button')
  }
  const at = () => text(host.batch.nodes.get(host.focused))
  let rows = open()
  assert.equal(at(), 'Apple')
  const press = (key, init) => host.key(host.focused, key, init)
  for (const [key, expected] of [['ArrowDown', 'Apricot'], ['ArrowDown', 'Banana'], ['End', 'Blue berry'], ['ArrowDown', 'Blue berry'], ['Home', 'Apple'], ['a', 'Apricot'], ['a', 'Apple']]) {
    assert.equal(press(key).prevented, true)
    assert.equal(at(), expected, key)
  }
  // A word of more than one letter, with a space in it.
  await new Promise((done) => setTimeout(done, 1050))
  for (const key of ['b', 'l', 'u', 'e', ' ', 'b']) press(key)
  assert.equal(at(), 'Blue berry')
  assert.equal(select.value, 'Apple')
  // The mouse moves the mark. A disabled row keeps it where it is.
  host.pointer('pointermove', rows[3].id)
  assert.equal(at(), 'Banana')
  host.pointer('pointermove', rows[2].id)
  assert.equal(at(), 'Banana')
  assert.match(styleOf(rows[3], 'background'), /rgba/)
  assert.equal(styleOf(rows[4], 'background'), undefined)
  // Tab takes the marked row and the focus stays at the control.
  assert.equal(press('Tab').prevented, true)
  assert.deepEqual([select.value, host.topLayer.length, document.activeElement === select], ['Banana', 0, true])
  assert.deepEqual(log, ['focusin', 'input', 'change'])
  // A press beside the list closes it, and the page does not see the press.
  rows = open()
  host.pointer('click', overlay().id, { x: 300, y: 5 })
  assert.deepEqual([select.value, host.topLayer.length], ['Banana', 0])
  open()
  press('ArrowUp', { alt: true })
  assert.deepEqual([select.value, host.topLayer.length], ['Banana', 0])
}))

test('keys of a closed select: value, list, and no scroll of the page', () => {
  const select = mount(`<select>${OPTIONS}</select>`)
  const log = record(select, 'change')
  const press = (key, init) => [host.key(select._id, key, init).prevented, select.value]
  assert.deepEqual(press('ArrowDown'), [true, 'Apricot'])
  assert.deepEqual(press('ArrowDown'), [true, 'Banana'])
  assert.deepEqual(press('Home'), [true, 'Apple'])
  assert.deepEqual(press('ArrowUp'), [true, 'Apple'])
  assert.deepEqual(press('PageDown'), [true, 'Blue berry'])
  assert.deepEqual(press('b'), [true, 'Banana'])
  assert.deepEqual(press('c', { ctrl: true }), [false, 'Banana'])
  assert.deepEqual(press('Escape'), [false, 'Banana'])
  assert.equal(log.length, 5)
  for (const [key, init] of [['Enter'], ['F4'], [' ']]) {
    if (key === ' ') select.value = 'Apple'
    host.key(select._id, key, init)
    assert.equal(host.topLayer.length, key === ' ' ? 0 : 1, key)
    document.handleBack()
  }
  host.key(select._id, 'ArrowDown', { alt: true })
  assert.deepEqual([host.topLayer.length, select.value], [1, 'Apple'])
  document.handleBack()
  assert.deepEqual(press('ArrowDown', { ctrl: true }), [false, 'Apple'])
  select.innerHTML = '<option>a</option><optgroup disabled><option>b</option></optgroup><option>c</option>'
  assert.deepEqual(press('ArrowDown'), [true, 'c'])
})

test('the host knows when the user works with the keys', async () => {
  document.setEnvironment({ ...ENVIRONMENT, hover: true })
  const mouse = { pointerType: 'mouse' }
  try {
    body.innerHTML = '<input><textarea></textarea><input readonly><select><option>one</option><option>two</option></select><button>go</button><input type="checkbox"><input type="range"><a href="#">link</a><div role="listbox" tabindex="0"></div><p>text</p>'
    await inStep(assert)
    const [field, area, fixed, choice, button, box, slider, link, list, plain] = body.children
    /** As the engine: the focus moves after the press. */
    const click = (element, meanwhile) => {
      host.pointer('pointerdown', element._id, { ...mouse, buttons: 1 })
      if (element === plain) host.blur()
      else host.focus(element._id)
      const held = host.keyboardInput
      meanwhile?.()
      host.pointer('pointerup', element._id, mouse)
      host.pointer('click', element._id, { ...mouse, detail: 1 })
      return [held, host.keyboardInput]
    }
    const row = (index) => [...document._bridge.overlays].at(-1).root.querySelectorAll('[role=option]')[index]
    for (const element of [button, box, slider, link, fixed, plain]) assert.deepEqual(click(element), [false, false], element.localName)
    for (const element of [field, area, list]) assert.deepEqual(click(element), [true, true], element.localName)
    assert.deepEqual(click(button), [false, false], 'a button after a field')

    // The list of a select, closed by the mouse and by the keys.
    assert.deepEqual(click(choice), [true, true])
    host.tap(row(1)._id, mouse)
    assert.deepEqual([choice.value, document.activeElement, host.keyboardInput], ['two', choice, false])
    click(choice)
    const first = row(0)._id
    host.key(first, 'Enter')
    host.pointer('click', first, { pointerId: -1, pointerType: '' })
    assert.deepEqual([document._bridge.overlays.size, host.keyboardInput], [0, true], 'the arrow keys go on')

    // With Tab from a field to its button, and back with the mouse.
    click(field)
    host.key(field._id, 'Tab')
    host.focus(button._id)
    assert.equal(host.keyboardInput, true)
    assert.deepEqual(click(button), [false, false])
    // Escape with nothing to close. The next click in the field takes the keys again.
    click(field)
    host.key(field._id, 'Escape')
    assert.deepEqual([document.activeElement, host.keyboardInput], [field, false])
    assert.deepEqual(click(field), [true, true])
    field.remove()
    host.flush()
    assert.equal(host.keyboardInput, false)
  } finally {
    document.setEnvironment(ENVIRONMENT)
    body.innerHTML = ''
  }
})

test('a window that loses the keyboard closes the lists, the palette and the menu, and nothing of the page', async () => {
  const mouse = { pointerType: 'mouse' }
  const board = testClipboard()
  const log = []
  const TYPES = ['input', 'change', 'cancel', 'close', 'click', 'focusin', 'focusout', 'toggle']
  const hear = (event) => log.push(event.type)
  for (const type of TYPES) document.addEventListener(type, hear, true)
  const open = () => document._bridge.overlays.size
  const row = (index) => [...document._bridge.overlays].at(-1).root.querySelectorAll('[role=option]')[index]
  try {
    for (const hover of [true, false]) {
      document.setEnvironment({ ...ENVIRONMENT, hover })
      body.innerHTML = '<dialog><select><option>one</option><option>two</option></select><select multiple><option>a</option><option>b</option></select><input type="color" value="#ff0000"><input value="text"><input required></dialog>'
      await inStep(assert)
      const dialog = body.firstChild
      const [choice, many, color, field] = dialog.children
      dialog.showModal()
      /** What is open and what the page heard, after the window lost the keyboard. */
      const leave = () => {
        log.length = 0
        host.onWindowBlur()
        return [open(), log.splice(0), dialog.open, host.topLayer.map(({ id }) => id)]
      }
      const DIALOG = [0, [], true, [dialog._id]]

      // The mark is on another entry than the value, by the mouse and by the keys.
      for (const byKeys of [false, true]) {
        choice.focus()
        host.tap(choice._id, mouse)
        host.focus(row(0)._id)
        if (byKeys) host.key(row(0)._id, 'ArrowDown')
        assert.deepEqual([open(), host.keyboardInput], [1, true])
        assert.deepEqual(leave(), DIALOG)
        assert.deepEqual([choice.value, document.activeElement, host.keyboardInput], ['one', choice, false])
      }
      // What the user has taken in a list of many stays, and the page knows of it already.
      many.focus()
      host.tap(many._id, mouse)
      log.length = 0
      host.tap(row(1)._id, mouse)
      assert.deepEqual([many.value, log], ['b', ['input', 'change']])
      assert.deepEqual([leave(), many.value], [DIALOG, 'b'])
      color.focus()
      host.tap(color._id, mouse)
      assert.equal(open(), 1)
      assert.deepEqual([leave(), color.value], [DIALOG, '#ff0000'])

      // The message below a control takes no press and goes alone. Chrome keeps it too.
      const [empty] = dialog.querySelectorAll('input:invalid')
      empty.reportValidity()
      assert.deepEqual([leave()[0], document._bridge.overlays.values().next().value.root.className], [1, 'vg-validation'])
      host.type(empty._id, 'x')
      assert.equal(open(), 0)

      // A field has nothing to close, so it stays as it is.
      field.focus()
      assert.deepEqual([leave(), document.activeElement, host.keyboardInput], [DIALOG, field, true])
      if (hover) {
        host.pointer('contextmenu', field._id, { ...mouse, button: 2, buttons: 2 })
        assert.equal(open(), 1)
        assert.deepEqual([leave(), document._bridge.menu, document.activeElement, host.keyboardInput], [DIALOG, null, field, true])
      }
      // The next list opens as before.
      host.tap(choice._id, mouse)
      host.tap(row(1)._id, mouse)
      assert.deepEqual([choice.value, open()], ['two', 0])
      dialog.close()
      await inStep(assert)
    }
  } finally {
    for (const type of TYPES) document.removeEventListener(type, hear, true)
    document.setEnvironment(ENVIRONMENT)
    board.restore()
  }
})

test('with a mouse the engine tells about the right button, also when no page listens', () => {
  const page = new Document()
  const host = new FakeHost()
  page.attach(host, ENVIRONMENT)
  const listens = () => host.listened.has(`${page.documentElement._id} contextmenu`)
  assert.equal(listens(), false)
  page.setEnvironment({ ...ENVIRONMENT, hover: true })
  assert.equal(listens(), true)
  page.detach()
})

test('a page leaves a surface that is freed without a word to it', async () => {
  const page = new Document()
  const host = new FakeHost()
  page.attach(host, { ...ENVIRONMENT, hover: true })
  page.body.innerHTML = '<input value="one"><select><option>a</option></select>'
  const [field, select] = page.body.children
  field.focus()
  select.showPicker()
  assert.equal(page._bridge.overlays.size, 1)
  // Every method of a freed object throws.
  const gone = new Proxy(host, {
    get: (target, name) => {
      if (name === 'isGone') return true
      if (name === 'batch') return target.batch
      throw new Error(`${String(name)} of a freed surface`)
    },
  })
  page._bridge.host = gone
  page.detach()
  assert.deepEqual([page._bridge.host, page._bridge.overlays.size, page._bridge.size], [null, 0, 0])
  // Its app does not know yet.
  field.value = 'two'
  page.body.append(page.createElement('p'))
  await inStep(assert)
})

test('context menu of a text field', async () => {
  const board = testClipboard()
  document.setEnvironment({ ...ENVIRONMENT, hover: true })
  try {
    body.innerHTML = '<input value="one two" maxlength="9"><textarea readonly>text</textarea><input type="password" value="secret"><input type="checkbox"><p>plain</p>'
    await inStep(assert)
    const [field, area, secret, box, plain] = body.children
    const menu = () => [...document._bridge.overlays].at(-1)?.root.firstElementChild ?? null
    const items = () => menu()?.children.map((row) => (row.hasAttribute('aria-disabled') ? '-' : '') + row.textContent)
    const right = (element) => {
      host.pointer('pointerdown', element._id, { pointerType: 'mouse', button: 2, buttons: 2 })
      return host.pointer('contextmenu', element._id, { pointerType: 'mouse', button: 2, buttons: 2, x: 20, y: 30 })
    }
    const select = (element, selectionStart, selectionEnd) => host.setTextState(element._id, { selectionStart, selectionEnd })
    const log = []
    const listener = (event) => log.push(`${event.type} ${event.inputType} ${event.data}`)
    for (const type of ['beforeinput', 'input']) field.addEventListener(type, listener)

    field.focus()
    select(field, 0, 3)
    right(field)
    assert.deepEqual(items(), ['Cut', 'Copy', 'Paste', 'Select all'])
    assert.deepEqual([document.activeElement, host.topLayer.at(-1).kind, menu().style.left, menu().style.top], [field, 'auto', '20px', '30px'])
    host.tap(menu().children[1]._id, { pointerType: 'mouse' })
    await task()
    assert.deepEqual([menu(), board.text, field.value, log], [null, 'one', 'one two', []])

    right(field)
    host.tap(menu().children[0]._id, { pointerType: 'mouse' })
    assert.deepEqual([field.value, field.selectionStart, log.splice(0)], [' two', 0, ['beforeinput deleteByCut null', 'input deleteByCut null']])
    // The limits of the field count: 9 letters, one line.
    board.text = 'a\nbcdefghij'
    select(field, 4, 4)
    right(field)
    assert.deepEqual(items(), ['-Cut', '-Copy', 'Paste', 'Select all'])
    host.tap(menu().children[2]._id, { pointerType: 'mouse' })
    await task()
    assert.deepEqual([field.value, field.selectionEnd, log.splice(0)], [' twoabcde', 9, ['beforeinput insertFromPaste abcdefghij', 'input insertFromPaste abcde']])
    field.addEventListener('beforeinput', (event) => event.preventDefault(), { once: true })
    right(field)
    host.tap(menu().children[2]._id, { pointerType: 'mouse' })
    await task()
    assert.deepEqual([field.value, log.splice(0)], [' twoabcde', ['beforeinput insertFromPaste abcdefghij']])
    // The edit goes into what a listener wrote.
    field.addEventListener('beforeinput', () => (field.value = 'x'), { once: true })
    right(field)
    host.tap(menu().children[2]._id, { pointerType: 'mouse' })
    await task()
    assert.deepEqual([field.value, log.splice(0).length], ['xabcdefgh', 2])

    // `v-model.lazy` waits for the `change`: with Enter, or when the focus leaves. It comes back when the clipboard answers later than that.
    const told = record(field, 'focus', 'input', 'change', 'blur')
    const paste = (text) => {
      board.text = text
      field.focus()
      select(field, 0, 9)
      right(field)
      host.tap(menu().children[2]._id, { pointerType: 'mouse' })
    }
    field.blur()
    field.focus()
    field.blur()
    assert.deepEqual(told.splice(0), ['change', 'blur', 'focus', 'blur'])
    paste('b')
    await task()
    host.key(field._id, 'Enter')
    field.blur()
    assert.deepEqual(told.splice(0), ['focus', 'input', 'change', 'blur'])
    paste('c')
    field.blur()
    await task()
    assert.deepEqual([told.splice(0), field.value, document.activeElement === field], [['focus', 'blur', 'focus', 'input'], 'c', true])
    field.blur()
    assert.deepEqual(told.splice(0), ['change', 'blur'])
    field.value = ' twoabcde'
    field.focus()

    // The keys belong to the menu, which goes round. The page does not see them.
    const keys = []
    const seen = (event) => keys.push(event.key)
    document.addEventListener('keydown', seen)
    right(field)
    assert.deepEqual(['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'x'].map((key) => host.key(field._id, key).prevented), Array(5).fill(true))
    host.key(field._id, 'Enter')
    assert.deepEqual([menu(), field.selectionStart, field.selectionEnd, keys], [null, 0, 9, []])
    host.key(field._id, 'ContextMenu')
    assert.equal(items().length, 4)
    host.key(field._id, 'Escape')
    assert.equal(menu(), null)
    // An input method that starts to write closes it.
    right(field)
    host.send({ type: 'compositionstart', target: field._id, data: '' })
    assert.equal(menu(), null)
    host.send({ type: 'compositionend', target: field._id, data: '' })
    host.key(field._id, 'F10', { shift: true })
    assert.deepEqual([document.handleBack(), menu(), document.handleBack()], [true, null, false])
    document.removeEventListener('keydown', seen)

    // The engine moves the caret with the press. Inside the selection it comes back.
    select(field, 2, 6)
    const press = (at) => {
      host.pointer('pointerdown', field._id, { pointerType: 'mouse', button: 2, buttons: 2 })
      select(field, at, at)
      host.pointer('contextmenu', field._id, { pointerType: 'mouse', button: 2, buttons: 2 })
      return [field.selectionStart, field.selectionEnd]
    }
    assert.deepEqual([press(4), press(8)], [[2, 6], [8, 8]])

    // One menu at a time, and what each field allows.
    select(area, 0, 4)
    right(area)
    assert.deepEqual([document._bridge.overlays.size, items()], [1, ['-Cut', 'Copy', '-Paste', 'Select all']])
    select(secret, 0, 6)
    right(secret)
    assert.deepEqual(items(), ['-Cut', '-Copy', 'Paste', 'Select all'])
    host.tap(menu().parentElement._id, { pointerType: 'mouse', x: 300, y: 300 })
    for (const element of [box, plain]) right(element)
    field.disabled = true
    right(field)
    field.disabled = false
    assert.equal(menu(), null)

    // The page can have its own, and other words.
    field.addEventListener('contextmenu', (event) => event.preventDefault(), { once: true })
    right(field)
    assert.equal(menu(), null)
    document.menuText = (command) => ({ cut: '剪切', copy: '复制' })[command] ?? null
    right(field)
    assert.deepEqual(items(), ['-剪切', '-复制', 'Paste', 'Select all'])
    document.menuText = null
    delete globalThis.navigator
    right(field)
    assert.deepEqual(items(), ['-Cut', '-Copy', '-Paste', 'Select all'])
    document.handleBack()
    // A finger that rests on the field opens it too: a phone has no other way to paste.
    document.setEnvironment(ENVIRONMENT)
    right(field)
    assert.equal(items().length, 4)
    document.handleBack()
  } finally {
    document.setEnvironment(ENVIRONMENT)
    board.restore()
  }
  await inStep(assert)
})

test('an untouched control follows its markup, and a broken pattern counts as absent', async () => {
  body.innerHTML = '<input value="a"><textarea>a</textarea><input pattern="[\\w-.]+" value="b">'
  const [input, area, field] = body.children
  await inStep(assert)
  input.setAttribute('value', 'b')
  area.defaultValue = 'b'
  await inStep(assert)
  assert.deepEqual([input.value, area.value, host.getTextState(area._id).value, field.validity.valid], ['b', 'b', 'b', true])
  host.type(input._id, 'typed')
  input.setAttribute('value', 'c')
  assert.equal(input.value, 'typed')
})

test('FakeHost: an edit of a menu', () => {
  const field = mount('<input value="one two">')
  const log = []
  for (const type of ['beforeinput', 'input']) field.addEventListener(type, (event) => log.push(`${type} ${event.inputType} ${event.data} ${field.value}`))
  field.setSelectionRange(3, 7)
  host.editText(field._id, 'deleteByCut', 'not used')
  host.editText(field._id, 'deleteByCut', '')
  host.editText(field._id, 'insertFromPaste', '!')
  assert.deepEqual(log.splice(0), ['beforeinput deleteByCut null one two', 'input deleteByCut null one', 'beforeinput insertFromPaste ! one', 'input insertFromPaste ! one!'])
  assert.equal(field.selectionEnd, 4)
  field.addEventListener('beforeinput', (event) => event.preventDefault(), { once: true })
  host.editText(field._id, 'insertFromPaste', '?')
  field.readOnly = true
  host.flush()
  host.editText(field._id, 'insertFromPaste', '?')
  assert.deepEqual([field.value, log.length], ['one!', 1])
  // The limit of the field, and nothing at all when it is full.
  field.readOnly = false
  field.setAttribute('maxlength', '6')
  host.flush()
  log.length = 0
  host.editText(field._id, 'insertFromPaste', '1234')
  host.editText(field._id, 'insertFromPaste', '5')
  assert.deepEqual([field.value, log], ['one!12', ['beforeinput insertFromPaste 1234 one!', 'input insertFromPaste 12 one!12', 'beforeinput insertFromPaste 5 one!12']])
})
