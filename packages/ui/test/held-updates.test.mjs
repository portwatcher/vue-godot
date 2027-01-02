import assert from 'node:assert/strict'
import test from 'node:test'
import { h, mount, nextTick, settle, wait } from './setup.mjs'

const { defineComponent, ref } = await import('vue')
const { beginInteraction, NavigationStack, TabPager, untilAtRest } = await import('../dist/index.js')

const text = ref('one')
let renders = []
const Reader = defineComponent({
  props: { name: String },
  setup: ({ name }) => () => {
    renders.push(name)
    return h('p', `${name} ${text.value}`)
  },
})

test('a covered page renders at rest, and at once when it shows again', async () => {
  text.value = 'one'
  const entry = ref({ key: '/a', root: true })
  const view = await mount(() => h(NavigationStack, { entry: entry.value, animated: false }, { default: ({ entry }) => h(Reader, { name: entry.key }) }))
  entry.value = { key: '/b' }
  await settle()
  await wait(300)
  const end = beginInteraction()
  renders = []
  text.value = 'two'
  await settle()
  assert.deepEqual(renders, ['/b'])
  assert.deepEqual(view.all('p').map((page) => page.textContent), ['/a one', '/b two'])
  end()
  await wait(400)
  assert.deepEqual(renders, ['/b', '/a'])

  renders = []
  text.value = 'three'
  entry.value = { key: '/a', root: true }
  await settle()
  await wait(50)
  assert.ok(view.all('p').some((page) => page.textContent === '/a three'))
  assert.deepEqual(view.errors, [])
  view.app.unmount()
})

test('a closed tab keeps its state and waits too', async () => {
  text.value = 'one'
  const tab = ref(0)
  const view = await mount(() => h(TabPager, { keys: [0, 1], modelValue: tab.value, ahead: false, 'onUpdate:modelValue': (next) => (tab.value = next) }, { default: ({ tab }) => h(Reader, { name: `tab ${tab}` }) }))
  tab.value = 1
  await settle()
  await wait(700)
  const end = beginInteraction()
  renders = []
  text.value = 'two'
  await nextTick()
  await nextTick()
  assert.deepEqual(renders, ['tab 1'])
  end()
  await wait(400)
  assert.deepEqual(renders, ['tab 1', 'tab 0'])
  view.app.unmount()
})

test('`untilAtRest` waits for the end of a motion and for a quiet moment', async () => {
  const end = beginInteraction()
  let rests = false
  void untilAtRest(40).then(() => (rests = true))
  await wait(60)
  assert.equal(rests, false)
  end()
  await wait(120)
  assert.equal(rests, true)
})
