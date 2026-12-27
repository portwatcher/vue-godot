import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'

register(new URL('./godot-loader.mjs', import.meta.url).href)

const [{ createApp }, { h, nextTick, ref }, { Node }] = await Promise.all([
  import('../dist/index.js'),
  import('@vue/runtime-core'),
  import('godot'),
])

/** A field with `v-model`; `answer` is what the app makes of a typed text. */
function mountField(answer = (text) => text, initial = '') {
  const text = ref(initial)
  const root = new Node('root')
  createApp({
    render: () =>
      h('LineEdit', {
        text: text.value,
        onTextChanged: (value) => {
          text.value = answer(value, text.value)
        },
      }),
  }).mount(root)
  const field = root.children[0]
  field.writes = 0
  return { text, field }
}

test('letters go behind each other', async () => {
  const { text, field } = mountField()
  for (const letter of 'hello') {
    field.type(letter)
    field.report()
    await nextTick()
  }
  assert.equal(text.value, 'hello')
  assert.equal(field.text, 'hello')
  assert.equal(field.caret_column, 5)
  // Each text would also end the selection and the undo history.
  assert.equal(field.writes, 0)
})

test('an update of the app does not take away letters that came after the report', async () => {
  const { text, field } = mountField()
  field.type('he')
  field.report()
  field.type('llo')
  await nextTick()
  assert.equal(field.text, 'hello')
  field.report()
  await nextTick()
  assert.equal(text.value, 'hello')
})

test('the app can change what was typed, and the caret stays', async () => {
  const { field } = mountField((value) => value.toUpperCase())
  for (const letter of 'helo') {
    field.type(letter)
    field.report()
    await nextTick()
  }
  assert.equal(field.text, 'HELO')
  assert.equal(field.caret_column, 4)
  field.caret_column = 3
  field.type('l')
  field.report()
  await nextTick()
  assert.equal(field.text, 'HELLO')
  assert.equal(field.caret_column, 4)
})

test('a changed text waits for the letters that came after the report', async () => {
  const { text, field } = mountField((value) => value.toUpperCase())
  field.type('he')
  field.report()
  field.type('l')
  await nextTick()
  assert.equal(field.text, 'hel')
  field.report()
  await nextTick()
  assert.equal(text.value, 'HEL')
  assert.equal(field.text, 'HEL')
  assert.equal(field.caret_column, 3)
  field.frame()
  field.frame()
  assert.equal(field.nextFrame.length, 0)
})

test('a text of the app comes also after a script has changed the field without a report', async () => {
  const { text, field } = mountField()
  field.type('a')
  field.report()
  await nextTick()
  field.text = 'of a script'
  text.value = 'b'
  await nextTick()
  field.frame()
  field.frame()
  assert.equal(field.text, 'b')
})

test('the caret at the end stays there when the app adds something', async () => {
  const { text, field } = mountField((value) => `${value}-`)
  field.type('12')
  field.report()
  await nextTick()
  assert.equal(text.value, '12-')
  assert.equal(field.caret_column, 3)
})

test('the app can cut a text, clear it, and set one that was typed before', async () => {
  const { text, field } = mountField((value) => value.slice(0, 3))
  field.type('hello')
  field.report()
  await nextTick()
  assert.equal(field.text, 'hel')
  field.report()
  await nextTick()
  text.value = ''
  await nextTick()
  assert.equal(field.text, '')
  text.value = 'hello'
  await nextTick()
  assert.equal(field.text, 'hello')
  text.value = undefined
  await nextTick()
  assert.equal(field.text, '')
})

test('a text that the app does not take stays in the field, as in a browser', async () => {
  const { text, field } = mountField((value, before) =>
    /^\d*$/.test(value) ? value : before,
  )
  field.type('1')
  field.report()
  await nextTick()
  field.type('a')
  field.report()
  await nextTick()
  assert.equal(text.value, '1')
  assert.equal(field.text, '1a')
  assert.equal(field.caret_column, 2)
  text.value = ''
  await nextTick()
  assert.equal(field.text, '')
})

test('a field without the focus shows the start of a text', async () => {
  const { text, field } = mountField()
  field.focused = false
  text.value = 'a long address'
  await nextTick()
  assert.equal(field.text, 'a long address')
  assert.equal(field.caret_column, 0)
})

test('a text of the app waits for the end of a composition', async () => {
  const { text, field } = mountField()
  field.type('a')
  field.report()
  await nextTick()
  field.composed = 'ni'
  text.value = 'b'
  await nextTick()
  for (let count = 0; count < 3; count++) field.frame()
  assert.equal(field.text, 'a')
  // The person gives it up.
  field.composed = ''
  field.frame()
  assert.equal(field.text, 'a')
  field.frame()
  assert.equal(field.text, 'b')
  assert.equal(field.nextFrame.length, 0)
})

test('the letters of a composition win over a text of the app that waited', async () => {
  const { text, field } = mountField()
  field.composed = 'ni'
  text.value = 'b'
  await nextTick()
  field.frame()
  field.composed = ''
  field.type('你')
  field.frame()
  field.report()
  await nextTick()
  field.frame()
  assert.equal(field.text, '你')
  assert.equal(text.value, '你')
  assert.equal(field.nextFrame.length, 0)
})
