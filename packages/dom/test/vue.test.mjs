// The stock `vue` package: templates are compiled by its own compiler.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { document, ENVIRONMENT, host, inStep, task } from './setup.mjs'

const { createApp, nextTick, reactive, ref } = createRequire(import.meta.url)('vue')
const { createMemoryHistory, createRouter, RouterLink } = createRequire(import.meta.url)('vue-router')
const { body } = document

async function mounted(template, state = {}, extra = {}) {
  body.replaceChildren()
  const root = document.createElement('div')
  body.append(root)
  const data = reactive(state)
  const app = createApp({ template, setup: () => ({ s: data }), ...extra })
  const vm = app.mount(root)
  await inStep(assert)
  return { root, data, app, vm }
}

test('mount, patch, v-if, v-show and unmount', async () => {
  const { root, data, app } = await mounted(
    '<p :class="{ on: s.on }" :style="{ width: s.w + `px` }" :data-n="s.w">{{ s.text }}</p><i v-if="s.on"></i><b v-else></b><u v-show="s.on"></u>',
    { on: false, w: 1, text: 'a' },
  )
  assert.equal(root.innerHTML, '<p class="" style="width: 1px;" data-n="1">a</p><b></b><u style="display: none;"></u>')
  Object.assign(data, { on: true, w: 2, text: 'b' })
  await nextTick()
  await inStep(assert)
  assert.equal(root.innerHTML, '<p class="on" style="width: 2px;" data-n="2">b</p><i></i><u style=""></u>')
  app.unmount()
  await inStep(assert)
  assert.equal(document._bridge.size, 3)
})

test('keyed list: random orders keep the elements', async () => {
  const { root, data } = await mounted('<ul><li v-for="n in s.list" :key="n">{{ n }}</li></ul>', { list: [1, 2, 3] })
  let seed = 3
  const random = (n) => ((seed = (seed * 48271) % 2147483647), seed % n)
  for (let round = 0; round < 60; round++) {
    const elements = new Map(root.querySelectorAll('li').map((li) => [li.textContent, [li, li._id]]))
    data.list = Array.from({ length: 12 }, (_, i) => i).filter(() => random(3)).sort(() => random(3) - 1)
    await nextTick()
    await inStep(assert)
    const items = root.querySelectorAll('li')
    assert.deepEqual(items.map((li) => Number(li.textContent)), [...data.list])
    for (const li of items) {
      const old = elements.get(li.textContent)
      if (old) assert.deepEqual([old[0] === li, old[1] === li._id], [true, true])
    }
  }
})

test('listeners with modifiers', async () => {
  const log = []
  const { root } = await mounted('<div @click="hit(`div`)"><button @click.stop="hit(`stop`)"></button><a href="/" @click.prevent="hit(`a`)"><i></i></a><input @keydown.enter="hit(`enter`)"></div>', {}, {
    methods: { hit: (name) => log.push(name) },
  })
  document.onNavigate = () => log.push('navigate')
  host.tap(root.querySelector('button')._id)
  host.tap(root.querySelector('i')._id)
  host.key(root.querySelector('input')._id, 'Enter')
  host.key(root.querySelector('input')._id, 'a')
  assert.deepEqual(log, ['stop', 'a', 'div', 'enter'])
})

test('v-model on every kind of control', async () => {
  const { root, data } = await mounted(
    `<input v-model.trim="s.text"><textarea v-model="s.area"></textarea><input type="number" v-model="s.number">
     <input type="checkbox" value="x" v-model="s.many"><input type="radio" value="r" v-model="s.radio">
     <select v-model="s.choice"><option v-for="o in s.options" :key="o" :value="o">{{ o }}!</option></select>`,
    { text: 'a', area: 'b', number: 1, many: [], radio: '', choice: 'two', options: ['one', 'two'] },
  )
  const [text, number, box, radio] = root.querySelectorAll('input')
  const [area, select] = [root.querySelector('textarea'), root.querySelector('select')]
  assert.equal(host.getTextState(text._id).value, 'a')
  assert.equal(host.getTextState(area._id).value, 'b')
  assert.equal(host.dump(select._id), '<select>two!</select>')
  host.type(text._id, ' c ')
  host.type(area._id, 'd')
  host.type(number._id, '42')
  host.tap(box._id)
  host.tap(radio._id)
  select.selectedIndex = 0
  select.dispatchEvent(new globalThis.Event('change', { bubbles: true }))
  assert.deepEqual({ ...data, options: 0, many: [...data.many] }, { text: 'c', area: 'd', number: 42, many: ['x'], radio: 'r', choice: 'one', options: 0 })
  data.text = 'script'
  data.choice = 'two'
  await nextTick()
  await inStep(assert)
  assert.equal(host.getTextState(text._id).value, 'script')
  assert.equal(host.dump(select._id), '<select>two!</select>')
})

test('v-model hears Cut and Paste of the context menu, and v-model.lazy when the focus leaves', async () => {
  // A clipboard of the test, not the one of the computer.
  const board = { text: '', readText: async () => board.text, writeText: async (text) => void (board.text = text) }
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: board } })
  document.setEnvironment({ ...ENVIRONMENT, hover: true })
  try {
    const { root, data } = await mounted('<input v-model="s.now"><input v-model.lazy="s.lazy">', { now: 'one two', lazy: 'one two' })
    const pick = async (field, index) => {
      host.pointer('contextmenu', field._id, { pointerType: 'mouse', button: 2, buttons: 2 })
      host.tap([...document._bridge.overlays].at(-1).root.firstElementChild.children[index]._id, { pointerType: 'mouse' })
      await task()
    }
    for (const field of root.children) {
      field.focus()
      field.setSelectionRange(0, 4)
      await pick(field, 0)
    }
    assert.deepEqual([{ ...data }, root.children.map((field) => field.value), board.text], [{ now: 'two', lazy: 'one two' }, ['two', 'two'], 'one '])
    root.children[1].blur()
    assert.equal(data.lazy, 'two')
    for (const field of root.children) {
      field.focus()
      await pick(field, 2)
    }
    assert.deepEqual({ ...data }, { now: 'one two', lazy: 'two' })
    root.children[0].focus()
    assert.deepEqual({ ...data }, { now: 'one two', lazy: 'one two' })
  } finally {
    document.setEnvironment(ENVIRONMENT)
    if (had) Object.defineProperty(globalThis, 'navigator', had)
  }
})

test('refs, Teleport and a dialog in it', async () => {
  body.replaceChildren()
  const { root, data, vm } = await mounted('<Teleport to="body"><dialog ref="box"><p>{{ s.n }}</p></dialog></Teleport><span ref="own"></span>', { n: 1 })
  const { box, own } = vm.$refs
  assert.equal(box.parentNode, body)
  assert.equal(own.parentNode, root)
  box.showModal()
  data.n = 2
  await nextTick()
  await inStep(assert)
  assert.equal(host.topLayer.length, 1)
  assert.equal(box.textContent, '2')
})

test('KeepAlive keeps the element and its engine node', async () => {
  const { root, data } = await mounted('<KeepAlive><component :is="s.page"></component></KeepAlive>', { page: 'A' }, {
    components: { A: { template: '<p><input></p>' }, B: { template: '<b></b>' } },
  })
  const page = root.firstElementChild
  const id = page._id
  data.page = 'B'
  await nextTick()
  assert.equal(root.innerHTML, '<b></b>')
  assert.equal(page._id, id)
  data.page = 'A'
  await nextTick()
  assert.equal(root.firstElementChild, page)
  assert.equal(page._id, id)
})

test('Transition: classes, frames and transitionend', async () => {
  const { root, data } = await mounted('<Transition name="fade"><p v-if="s.on"></p></Transition>', { on: true })
  const p = root.querySelector('p')
  host.computed.set(`${p._id} transition-duration`, '1s')
  host.computed.set(`${p._id} transition-delay`, '0s')
  data.on = false
  await nextTick()
  assert.equal(p.className, 'fade-leave-from fade-leave-active')
  // Two animation frames, which take longer on a busy computer.
  for (let count = 0; count < 100 && p.classList.contains('fade-leave-from'); count++) await task()
  assert.equal(p.className, 'fade-leave-active fade-leave-to')
  assert.equal(p.isConnected, true)
  host.send({ type: 'transitionend', target: p._id, name: 'opacity', elapsed: 0.05, pseudoElement: '' })
  assert.equal(p.isConnected, false)
  await inStep(assert)
})

test('hoisted static content and v-html', async () => {
  const items = Array.from({ length: 30 }, (_, i) => `<li class="x">${i}</li>`).join('')
  const { root, data } = await mounted(`<ul>${items}</ul><div v-html="s.html"></div>`, { html: '<b>1</b><script>x</script>' })
  assert.equal(root.querySelectorAll('li.x').length, 30)
  assert.equal(root.lastElementChild.innerHTML, '<b>1</b>')
  data.html = '<i>2</i>'
  await nextTick()
  await inStep(assert)
})

test('a deep ref keeps the element itself, not a proxy', () => {
  const element = document.createElement('dialog')
  assert.equal(ref(element).value, element)
  assert.equal(reactive({ event: new Event('x') }).event instanceof Event, true)
  assert.deepEqual([element, new Event('x'), element.style, element.classList].map((value) => Object.prototype.toString.call(value)), [
    '[object HTMLDialogElement]', '[object Event]', '[object CSSStyleDeclaration]', '[object DOMTokenList]',
  ])
  const target = [new Event('x'), document, new globalThis.ResizeObserver(() => {})]
  target.forEach((value) => assert.equal(ref(value).value, value))
})

test('RouterLink takes its own links, and leaves the others to onNavigate', async () => {
  // `@vue-godot/browser` provides it in an app.
  globalThis.history ??= { state: null }
  const page = (text) => ({ template: `<h1>${text}</h1>` })
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: page('Home') }, { path: '/next', component: page('Next') }] })
  const seen = []
  document.onNavigate = ({ href }) => seen.push(href)
  body.replaceChildren()
  const root = document.createElement('div')
  body.append(root)
  const app = createApp({
    components: { RouterLink },
    template: `<RouterLink to="/next"><b>Next</b></RouterLink><RouterLink to="/" target="_blank">New</RouterLink><a href="https://example.test/">Out</a><RouterView></RouterView>`,
  })
  app.use(router)
  await router.push('/')
  app.mount(root)
  await task()
  const [next, blank, outside] = root.querySelectorAll('a')
  host.tap(next.firstChild._id)
  await task()
  assert.deepEqual([router.currentRoute.value.path, root.querySelector('h1').textContent, next.className], ['/next', 'Next', 'router-link-active router-link-exact-active'])
  host.tap(blank._id)
  host.tap(outside._id)
  await task()
  assert.equal(router.currentRoute.value.path, '/next')
  assert.deepEqual(seen, ['/', 'https://example.test/'])
  app.unmount()
  await inStep(assert)
})
