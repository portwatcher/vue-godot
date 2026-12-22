// What a long session does: pages come and go, dialogs open over them, elements vanish during their own events.
import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { document, ENVIRONMENT, host, inStep, task } from './setup.mjs'
import { createApp, nextTick, reactive } from 'vue/dist/vue.esm-bundler.js'

setFlagsFromString('--expose-gc')
const gc = runInNewContext('gc')
const { body } = document
const bridge = document._bridge
beforeEach(() => {
  body.replaceChildren()
  document.platform = {}
  host.focused = 0
})
const mounted = (template, data = {}, more = {}) => {
  const root = body.appendChild(document.createElement('div'))
  const state = reactive(data)
  const app = createApp({ template, setup: () => ({ s: state, ...more }) })
  const vm = app.mount(root)
  bridge.settle()
  host.flush()
  return { app, root, state, vm }
}
const composition = (type, element, data) => host.send({ type, target: element._id, data, inputType: 'insertCompositionText' })
const key = (type, element, name) => host.send({ type, target: element._id, key: name, code: name, repeat: false, alt: false, ctrl: false, meta: false, shift: false })

test('events of a teleported dialog go up its own place in the tree, not up its component', async () => {
  const log = []
  const say = (name) => () => log.push(name)
  const { root, vm } = mounted(
    `<section @click="say('component')()" @click.capture="say('component capture')()">
      <Teleport to="body"><dialog ref="box" @click="say('dialog')()" @click.capture="say('dialog capture')()">
        <button id="open" @click="say('button')()"></button><button id="stop" @click.stop="say('stop')()"></button><i id="inner" @click.capture.stop="say('capture stop')()"><b id="deep" @click="say('never')()"></b></i>
      </dialog></Teleport></section>`, {}, { say })
  const outside = say('document')
  const early = say('document capture')
  const wide = say('window')
  document.addEventListener('click', outside)
  document.addEventListener('click', early, true)
  document._window.addEventListener('click', wide)
  vm.$refs.box.showModal()
  const tap = (id) => {
    log.length = 0
    host.tap(document.getElementById(id)._id)
    return log.slice()
  }
  assert.deepEqual(tap('open'), ['document capture', 'dialog capture', 'button', 'dialog', 'document', 'window'])
  assert.deepEqual(tap('stop'), ['document capture', 'dialog capture', 'stop'])
  assert.deepEqual(tap('deep'), ['document capture', 'dialog capture', 'capture stop'])
  log.length = 0
  host.tap(root.firstElementChild._id)
  assert.deepEqual(log, ['document capture', 'component capture', 'component', 'document', 'window'])
  document.removeEventListener('click', outside)
  document.removeEventListener('click', early, true)
  document._window.removeEventListener('click', wide)
})

test('a node that goes away during its own event', async () => {
  body.innerHTML = '<main><p><button id="a"></button></p></main>'
  const [main, p, a] = ['main', 'p', '#a'].map((name) => body.querySelector(name))
  const log = []
  a.addEventListener('click', () => (log.push('a'), p.remove()))
  p.addEventListener('click', () => log.push('p'))
  main.addEventListener('click', () => log.push('main'))
  host.tap(a._id)
  // The way of an event is fixed when it starts.
  assert.deepEqual(log, ['a', 'p', 'main'])
  await inStep(assert)

  // The engine still has the click of the old button in its queue. It must not press the new one.
  body.innerHTML = '<button id="old"></button>'
  const old = document.getElementById('old')
  const { _id: id } = old
  const fresh = document.createElement('button')
  fresh.addEventListener('click', () => log.push('fresh'))
  old.addEventListener('pointerup', () => old.replaceWith(fresh))
  log.length = 0
  host.tap(id)
  assert.deepEqual([log, fresh._id !== id, bridge.node(id)], [[], true, null])
  await inStep(assert)
  // Afterwards the number is free again.
  const next = body.appendChild(document.createElement('i'))
  assert.equal(next._id, id)

  // No default action of an element that its own listener removed.
  body.innerHTML = '<form><input id="text"><input id="range" type="range"><button></button></form>'
  const [form, text, range] = ['form', '#text', '#range'].map((name) => body.querySelector(name))
  form.addEventListener('submit', (event) => (event.preventDefault(), log.push('submit')))
  text.addEventListener('keydown', () => form.remove())
  key('keydown', text, 'Enter')
  body.append(form)
  range.addEventListener('pointerdown', () => range.remove())
  host.captured.clear()
  host.pointer('pointerdown', range._id, { buttons: 1 })
  assert.deepEqual([log, host.captured.size], [[], 0])
  await inStep(assert)
})

test('composition: v-model waits, isComposing is told, Enter does not submit', async () => {
  const seen = []
  const { app, root, state } = mounted('<form @submit.prevent="s.sent++"><input v-model="s.text" @keydown="see" @input="see"><button></button></form>', { text: '', sent: 0 }, { see: (event) => seen.push(`${event.type} ${event.isComposing}`) })
  const input = root.querySelector('input')
  input.focus()
  composition('compositionstart', input, '')
  composition('compositionupdate', input, 'ni')
  key('keydown', input, 'Enter')
  assert.deepEqual([state.text, state.sent, seen], ['', 0, ['keydown true']])
  composition('compositionend', input, '')
  // The engine sends the result as typed text after the end.
  host.type(input._id, '你')
  assert.equal(state.text, '你')
  assert.equal(seen.at(-1), 'input false')
  key('keydown', input, 'Enter')
  assert.equal(state.sent, 1)

  // Script writes the value: the engine drops the composition and says nothing.
  composition('compositionstart', input, '')
  input.value = 'script'
  bridge.settle()
  host.type(input._id, 'script 2')
  assert.equal(state.text, 'script 2')
  app.unmount()
})

test('a cached page that leaves in the middle of a composition works when it comes back', async () => {
  const texts = reactive({ text: '' })
  const place = body.appendChild(document.createElement('div'))
  const A = { setup: () => ({ texts }), template: '<input v-model="texts.text">' }
  const page = reactive({ now: 'A' })
  createApp({ components: { A, B: { template: '<b></b>' } }, setup: () => ({ page }), template: '<KeepAlive><component :is="page.now"></component></KeepAlive>' }).mount(place)
  const input = place.querySelector('input')
  const log = []
  input.addEventListener('focus', () => log.push('focus'))
  input.focus()
  composition('compositionstart', input, '')
  page.now = 'B'
  await nextTick()
  host.focused = 0 // As the engine does for a subtree that leaves.
  await task()
  assert.equal(document.activeElement, body)
  page.now = 'A'
  await nextTick()
  input.focus()
  assert.deepEqual([log, document.activeElement === input], [['focus', 'focus'], true])
  host.type(input._id, 'abc')
  assert.equal(texts.text, 'abc')
})

test('50 page changes leave nothing behind', async () => {
  const loaded = { made: 0, released: 0 }
  document.platform.loadImage = async (url, fit) => {
    fit({ width: 100, height: 100 })
    loaded.made++
    return { texture: { url }, width: 100, height: 100, release: () => loaded.released++ }
  }
  const page = {
    props: ['n'],
    template: `<main><img v-for="i in 10" :key="i" :src="'p' + n + '-' + i + '.png'"><input v-model="text" @focus="hit" @keydown="hit"><button @click="hit">x</button>
      <Teleport to="body"><dialog ref="box"><button @click="hit"></button></dialog></Teleport></main>`,
    setup: () => ({ hit() {}, text: 'a' }),
    mounted() {
      this.query = document._window.matchMedia('(min-width: 600px)')
      this.query.addEventListener('change', this.hit)
      this.$refs.box.showModal()
      this.preload = document.createElement('img')
      this.preload.src = `preload-${this.n}.png`
    },
    unmounted() {
      this.query.removeEventListener('change', this.hit)
    },
  }
  const state = reactive({ n: 0 })
  const place = body.appendChild(document.createElement('div'))
  const app = createApp({ components: { page }, setup: () => ({ s: state }), template: '<page :n="s.n" :key="s.n"></page>' })
  app.mount(place)
  await task()
  const nodes = bridge.size
  const refs = []
  for (let n = 1; n <= 50; n++) {
    refs.push(new WeakRef(place.querySelector('img')), new WeakRef(place.querySelector('input')))
    state.n = n
    await nextTick()
    await task(1)
  }
  await task()
  host.flush()
  assert.equal(bridge.size, nodes)
  assert.deepEqual([host.textures.size, loaded.made - loaded.released, document._images.size], [10, 10, 10])
  assert.deepEqual([host.topLayer.length, bridge.layers.length, document._window.queries.size], [1, 1, 1])
  await inStep(assert)
  await task(20)
  gc()
  await task()
  gc()
  assert.ok(refs.filter((ref) => ref.deref()).length <= 4, 'the elements of old pages are garbage')
  app.unmount()
  await task()
  host.flush()
  assert.deepEqual([host.textures.size, loaded.made - loaded.released, document._images.size, document._window.queries.size, bridge.layers.length], [0, 0, 0, 0, 0])
})

test('an element that is observed and removed in one turn is not kept', () => {
  const element = body.appendChild(document.createElement('p'))
  bridge.watchSize(element)
  element.remove()
  bridge.settle()
  assert.equal(bridge.unwatched.size, 0)
})

test('lazy loading works after another host took over', async () => {
  let checks = 0
  const observer = new globalThis.IntersectionObserver(() => checks++)
  const element = body.appendChild(document.createElement('p'))
  observer.observe(element)
  await task(20)
  document.detach()
  await task(20)
  host.batch.nodes.clear()
  host.batch.root = 0
  document.attach(host, ENVIRONMENT)
  await task(20)
  const before = checks
  host.rects.set(element._id, { x: 0, y: 0, width: 10, height: 10 })
  element.className = 'x'
  await task(20)
  assert.equal(checks, before + 1)
  observer.disconnect()
})
