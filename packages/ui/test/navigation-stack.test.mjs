import assert from 'node:assert/strict'
import test from 'node:test'
import { box, drag, endTransition, h, mount, nextTick, settle, wait } from './setup.mjs'

const { defineComponent, onActivated, onDeactivated, onMounted, onUnmounted, shallowReactive, shallowRef } = await import('vue')
const { afterInteractions, NavigationStack, usePageScope } = await import('../dist/index.js')

async function stack(first, options = {}) {
  const log = []
  const state = shallowReactive({ entry: first, action: undefined })
  const Page = defineComponent({
    props: { name: String },
    setup({ name }) {
      const page = usePageScope()
      onMounted(() => log.push(`mounted ${name}`))
      onActivated(() => log.push(`active ${name}`))
      onDeactivated(() => log.push(`covered ${name}`))
      onUnmounted(() => log.push(`gone ${name}`))
      return () => h('p', `${name} ${page.active.value}`)
    },
  })
  const view = await mount(() => h(NavigationStack, { entry: state.entry, action: state.action, onBack: () => log.push('back'), onSettled: ({ key }) => log.push(`settled ${key}`), ...options }, {
    default: ({ entry }) => h(Page, { name: entry.key }),
    fallback: ({ entry }) => h('i', `wait ${entry.key}`),
  }))
  const top = () => view.all('.vg-stack-page').find((page) => page.getAttribute('aria-hidden') !== 'true')
  return {
    ...view, log, state, top,
    async go(entry, action) {
      Object.assign(state, { entry, action })
      await nextTick()
      await nextTick()
    },
    /** Ends the slide of the page that moves over the other one. */
    async end(text) {
      endTransition(view.all('.vg-stack-page').find((page) => page.textContent.includes(text)))
      await settle()
    },
  }
}
const root = { key: '/a', root: true }

test('a push slides in with the content of the page', async () => {
  const view = await stack(root)
  assert.deepEqual(view.log.splice(0), ['mounted /a', 'active /a', 'settled /a'])
  await view.go({ key: '/b' })
  assert.equal(view.top().textContent, '/b true')
  assert.match(view.top().style.transform, /translateX\(0(\.000)?%\)/)
  assert.deepEqual(view.log.splice(0), ['covered /a', 'mounted /b', 'active /b'])
  await view.end('/b')
  assert.deepEqual(view.log.splice(0), ['settled /b'])
  assert.deepEqual(view.errors, [])
})

test('a page with a slow async setup shows the fallback after a moment', async () => {
  let ready
  const Slow = defineComponent({ async setup() { await new Promise((done) => (ready = done)); return () => h('p', 'here') } })
  const view = await mount(() => h(NavigationStack, { entry: root }, { default: () => h(Slow), fallback: () => h('i', 'wait') }))
  assert.equal(view.find('.vg-stack-page').textContent, '')
  await wait(200)
  assert.equal(view.find('.vg-stack-page').textContent, 'wait')
  ready()
  await settle()
  assert.equal(view.find('.vg-stack-page').textContent, 'here')
})

test('a pop shows the page below as it was, and the page that it leaves comes back as it was', async () => {
  const view = await stack(root)
  await view.go({ key: '/b' })
  await view.end('/b')
  const [below, left] = view.all('.vg-stack-page')
  box(view.all('.vg-stack-scroller')[1], { scrollTop: 90, scrollHeight: 2000 })
  view.log.length = 0
  await view.go(root, 'pop')
  assert.equal(view.top(), below)
  await view.end('/b')
  assert.deepEqual(view.all('.vg-stack-page'), [below, left])
  assert.ok(left.classList.contains('vg-stack-hidden'))
  assert.deepEqual(view.log.filter((line) => /^(mounted|gone)/.test(line)), [])
  assert.ok(view.log.includes('active /a'))
  await view.go({ key: '/b' }, 'push')
  assert.equal(view.top(), left)
  assert.equal(view.all('.vg-stack-scroller')[1].scrollTop, 0)
  await view.end('/b')
  assert.deepEqual(view.log.filter((line) => /^(mounted|gone)/.test(line)), [])
})

test('only some of the pages that the user left stay in memory', async () => {
  const view = await stack(root, { keep: 1, animated: false })
  for (const key of ['/b', '/d']) {
    await view.go({ key }, 'push')
    await settle()
    await view.go(root, 'pop')
    await settle()
  }
  assert.ok(!view.log.includes('gone /b'), 'an old page goes when the app rests')
  await wait(600)
  assert.deepEqual(view.all('.vg-stack-page').map((page) => page.textContent), ['/a true', '/d false'])
  assert.ok(view.log.includes('gone /b'))
})

test('large pages that the user left stay only as long as there is room', async () => {
  const sizes = { '/b': 20, '/c': 20, '/d': 90 }
  const entry = shallowRef(root)
  const view = await mount(() => h(NavigationStack, { entry: entry.value, keepSize: 50, animated: false }, {
    default: ({ entry: { key } }) => h('div', { class: 'content', title: key }, Array.from({ length: sizes[key] ?? 1 }, () => h('p'))),
  }))
  const visit = async (key) => {
    for (const next of [{ key }, root]) {
      entry.value = next
      await settle()
    }
    await wait(900)
    return view.all('.content').map((page) => page.title)
  }
  assert.deepEqual(await visit('/b'), ['/a', '/b'])
  assert.deepEqual(await visit('/c'), ['/a', '/b', '/c'])
  assert.deepEqual(await visit('/d'), ['/a', '/d'], 'the last one stays, whatever its size')
  assert.deepEqual(view.errors, [])
})

test('a push and a pop render only the pages that show', async () => {
  const rendered = []
  const state = shallowReactive({ entry: root, action: undefined })
  const view = await mount(() => h(NavigationStack, { ...state, animated: false }, {
    default: ({ entry, active }) => {
      rendered.push(entry.key)
      return h('p', `${entry.key} ${active}`)
    },
  }))
  const go = async (key, action) => {
    Object.assign(state, { entry: key === root.key ? root : { key }, action })
    await settle()
  }
  for (const key of ['/b', '/c', '/d']) {
    await go(key, 'push')
    await go(root.key, 'pop')
  }
  await wait(60)
  rendered.length = 0
  await go('/e', 'push')
  await go(root.key, 'pop')
  await wait(60)
  assert.deepEqual([...new Set(rendered)].sort(), ['/a', '/e'])
  assert.deepEqual(view.all('p').map((page) => page.textContent), ['/a true', '/b false', '/c false', '/d false', '/e false'])
  assert.deepEqual(view.errors, [])
})

test('work that can wait comes after the motion, one piece in each frame', async () => {
  const view = await stack(root)
  const done = []
  await afterInteractions()
  await view.go({ key: '/b' })
  for (const name of ['one', 'two']) void afterInteractions().then(() => done.push(name))
  await settle()
  assert.deepEqual(done, [])
  await view.end('/b')
  await wait(60)
  assert.deepEqual(done, ['one', 'two'])
})

test('pages of the tab bar change without a motion and stay', async () => {
  const view = await stack(root)
  await view.go({ key: '/c', root: true }, 'push')
  await settle()
  assert.equal(view.top().textContent, '/c true')
  await view.go(root, 'push')
  await settle()
  assert.equal(view.log.filter((line) => line === 'mounted /a').length, 1)
  assert.equal(view.all('.vg-stack-page').length, 2)
})

test('`replace` takes the place of the top page', async () => {
  const view = await stack(root)
  await view.go({ key: '/b' })
  await view.end('/b')
  await view.go({ key: '/d' }, 'replace')
  await settle()
  assert.deepEqual(view.all('.vg-stack-page').map((page) => page.textContent), ['/a false', '/d true'])
})

test('only the newest pages keep their content', async () => {
  const view = await stack(root, { limit: 1, animated: false })
  for (const key of ['/b', '/d']) {
    await view.go({ key })
    await settle()
  }
  assert.deepEqual(view.all('.vg-stack-page').map((page) => page.textContent), ['/a false', '', '/d true'])
  await view.go({ key: '/b' })
  await settle()
  assert.equal(view.top().textContent, '/b true')
})

test('a drag from the edge goes back, and a short one does not', async () => {
  const view = await stack(root, { edgeSwipe: true })
  await view.go({ key: '/b' })
  await view.end('/b')
  view.log.length = 0
  const edge = view.find('.vg-stack-edge')
  await drag(edge, [[2, 300], [20, 300], [30, 300], [30, 300]], 'pointercancel')
  await view.end('/b')
  assert.equal(view.log.includes('back'), false)
  await drag(edge, [[2, 300], [60, 302], [200, 304], [300, 305]])
  await view.end('/b')
  assert.ok(view.log.includes('back'))
  await view.go(root, 'pop')
  await settle()
  assert.equal(view.top().textContent, '/a true')
})

test('each page has its own box that scrolls, and the top one is that of the window', async () => {
  const view = await stack(root)
  const scroller = view.find('.vg-stack-scroller')
  box(scroller, { scrollTop: 120, scrollHeight: 2000 })
  assert.equal(document.scrollingElement, scroller)
  await view.go({ key: '/b' })
  await view.end('/b')
  assert.notEqual(document.scrollingElement, scroller)
  assert.equal(scroller.scrollTop, 120)
  view.app.unmount()
  await wait(0)
  assert.equal(document.scrollingElement, document.documentElement)
})
