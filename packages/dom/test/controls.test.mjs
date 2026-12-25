import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { document, ENVIRONMENT, host, inStep } from './setup.mjs'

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
})
