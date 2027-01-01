import assert from 'node:assert/strict'
import test from 'node:test'
import { box, document, drag, endTransition, h, host, mount, settle, wait } from './setup.mjs'

const { shallowReactive } = await import('vue')
const { Button, ListItem, NavigationBar, SegmentedControl, Sheet, Switch, TabBar, TextField } = await import('../dist/index.js')

const press = (element) => (host.flush(), host.tap(element._id))

test('buttons answer a press, and not while they are busy or off', async () => {
  const log = []
  const state = shallowReactive({ loading: false, on: false })
  const view = await mount(() => [
    h(Button, { loading: state.loading, onPress: () => log.push('button') }, () => 'Save'),
    h(Switch, { modelValue: state.on, 'onUpdate:modelValue': (on) => (state.on = on), label: 'Sound' }),
    h(ListItem, { title: 'Name', detail: 'Ann', onPress: () => log.push('item') }),
    h(NavigationBar, { title: 'Page', back: true, onBack: () => log.push('back') }),
  ])
  for (const name of ['.vg-button', '.vg-item', '.vg-bar-back', '.vg-switch']) press(view.find(name))
  state.loading = true
  await settle()
  press(view.find('.vg-button'))
  assert.deepEqual(log, ['button', 'item', 'back'])
  assert.equal(view.find('[role=switch]').getAttribute('aria-checked'), 'true')
  assert.equal(view.find('.vg-button').getAttribute('aria-busy'), 'true')
  assert.deepEqual(view.errors, [])
})

test('choices and tabs say which one is open', async () => {
  const log = []
  const state = shallowReactive({ choice: 1, tab: 'home' })
  const view = await mount(() => [
    h(SegmentedControl, { options: [{ value: 1, label: 'One' }, { value: 2, label: 'Two' }], modelValue: state.choice, 'onUpdate:modelValue': (value) => (state.choice = value) }),
    h(TabBar, { tabs: [{ key: 'home', label: 'Home' }, { key: 'me', label: 'Me', badge: 3 }], modelValue: state.tab, 'onUpdate:modelValue': (key) => (state.tab = key), onAgain: (key) => log.push(key) }),
  ])
  press(view.all('.vg-segment')[1])
  press(view.all('.vg-tab')[0])
  press(view.all('.vg-tab')[1])
  await settle()
  assert.deepEqual([state.choice, state.tab, log], [2, 'me', ['home']])
  assert.match(view.find('.vg-segments-mark').style.transform, /100%/)
  assert.deepEqual(view.all('[role=tab]').map((tab) => tab.getAttribute('aria-selected')), ['false', 'true', 'false', 'true'])
  assert.equal(view.find('.vg-tab-badge').textContent, '3')
})

test('a text field follows its value and tells Enter', async () => {
  const log = []
  const state = shallowReactive({ text: 'a', error: undefined })
  const view = await mount(() => h(TextField, { modelValue: state.text, error: state.error, 'onUpdate:modelValue': (text) => (state.text = text), onSubmit: () => log.push(state.text) }))
  const input = view.find('input')
  host.type(input._id, 'abc')
  host.key(input._id, 'Enter')
  state.error = 'Too short'
  await settle()
  assert.deepEqual([log, view.find('[role=alert]').textContent, input.getAttribute('aria-invalid')], [['abc'], 'Too short', 'true'])
})

test('a sheet closes by a press beside it, by Escape and by a drag', async () => {
  const state = shallowReactive({ open: true })
  const view = await mount(() => h(Sheet, { open: state.open, 'onUpdate:open': (open) => (state.open = open) }, () => 'text'))
  const sheet = () => document.querySelector('.vg-sheet-panel')
  const again = async () => {
    assert.equal(state.open, false)
    await wait(320)
    state.open = true
    await settle()
  }
  press(document.querySelector('.vg-sheet-shade'))
  await again()
  host.key(document.body._id, 'Escape')
  await again()
  box(sheet(), { height: 300 })
  await drag(document.querySelector('.vg-sheet-handle'), [[200, 500], [200, 520], [200, 530]], 'pointercancel')
  endTransition(sheet())
  await settle()
  assert.equal(state.open, true)
  await drag(document.querySelector('.vg-sheet-handle'), [[200, 500], [200, 560], [200, 700]])
  endTransition(sheet())
  await settle()
  assert.equal(state.open, false)
  assert.deepEqual(view.errors, [])
})
