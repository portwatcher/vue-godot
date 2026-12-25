// `new FormData(form, submitter)` of @vue-godot/browser on the elements of this package. The cases follow
// web-platform-tests: xhr/formdata/constructor-formelement.html and constructor-submitter.html.
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { document } from './setup.mjs'

register(new URL('../../browser/test/godot-loader.mjs', import.meta.url).href)
const { GodotFormData: FormData } = await import('@vue-godot/browser')

function form(html) {
  document.body.innerHTML = `<form id="f">${html}</form>`
  return document.getElementById('f')
}
const list = (data) => [...data].map(([name, value]) => `${name}=${typeof value === 'string' ? value : `file:${value.name}:${value.size}`}`)

test('text, hidden, textarea and select, in the order of the document', () => {
  const element = form(`
    <input name="a" value="1"><input type="hidden" name="b" value="2"><input value="no name"><input name="" value="empty name">
    <textarea name="c">3</textarea>
    <select name="d"><option value="x">X</option><option selected>Y</option></select>
    <select name="e" multiple><option selected>1</option><option>2</option><option selected>3</option><option selected disabled>4</option></select>
    <input name="a" value="again">`)
  assert.deepEqual(list(new FormData(element)), ['a=1', 'b=2', 'c=3', 'd=Y', 'e=1', 'e=3', 'a=again'])
  element.querySelector('input').value = 'typed'
  assert.equal(new FormData(element).get('a'), 'typed')
})

test('checkboxes and radio buttons only when checked', () => {
  const element = form(`
    <input type="checkbox" name="a" checked><input type="checkbox" name="b"><input type="checkbox" name="c" value="v" checked>
    <input type="radio" name="r" value="1"><input type="radio" name="r" value="2" checked>`)
  assert.deepEqual(list(new FormData(element)), ['a=on', 'c=v', 'r=2'])
})

test('no disabled controls, also not in a disabled fieldset', () => {
  const element = form('<input name="a" value="1" disabled><fieldset disabled><input name="b" value="2"></fieldset><input name="c" value="3" readonly>')
  assert.deepEqual(list(new FormData(element)), ['c=3'])
})

test('a control outside the form that names it', () => {
  const element = form('<input name="a" value="1">')
  document.body.insertAdjacentHTML('beforeend', '<input name="b" value="2" form="f"><input name="c" value="3">')
  assert.deepEqual(list(new FormData(element)), ['a=1', 'b=2'])
})

test('of the buttons only the submitter', () => {
  const element = form('<button name="s" value="1">A</button><button name="s" value="2">B</button><button type="button" name="t" value="3">C</button><input name="a" value="x">')
  const [first, second, plain] = element.querySelectorAll('button')
  assert.deepEqual(list(new FormData(element)), ['a=x'])
  assert.deepEqual(list(new FormData(element, null)), ['a=x'])
  assert.deepEqual(list(new FormData(element, second)), ['s=2', 'a=x'])
  assert.throws(() => new FormData(element, plain), TypeError)
  assert.throws(() => new FormData(element, element.querySelector('input')), TypeError)
  first.remove()
  assert.throws(() => new FormData(element, first), { name: 'NotFoundError' })
})

test('only a form', () => {
  form('')
  assert.throws(() => new FormData(document.body), TypeError)
  assert.throws(() => new FormData(null), TypeError)
  assert.deepEqual(list(new FormData()), [])
  assert.deepEqual(list(new FormData(undefined)), [])
})
