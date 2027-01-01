import assert from 'node:assert/strict'
import test from 'node:test'
import { box, drag, endTransition, h, mount, nextTick, settle, wait } from './setup.mjs'

const { defineComponent, onActivated, onDeactivated, onMounted, onUnmounted, shallowReactive } = await import('vue')
const { NavigationStack, usePageScope } = await import('../dist/index.js')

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

test('a push slides first and makes the content of the page after that', async () => {
  const view = await stack(root)
  assert.deepEqual(view.log.splice(0), ['mounted /a', 'active /a', 'settled /a'])
  await view.go({ key: '/b' })
  assert.equal(view.top().textContent, 'wait /b')
  assert.match(view.top().style.transform, /translateX\(0(\.000)?%\)/)
  assert.deepEqual(view.log.splice(0), ['covered /a'])
  await view.end('wait /b')
  assert.equal(view.top().textContent, '/b true')
  assert.deepEqual(view.log.splice(0), ['settled /b', 'mounted /b', 'active /b'])
  assert.deepEqual(view.errors, [])
})

test('a pop shows the page below as it was, and removes the top one after the slide', async () => {
  const view = await stack(root)
  await view.go({ key: '/b' })
  await view.end('wait /b')
  const below = view.all('.vg-stack-page')[0]
  view.log.length = 0
  await view.go(root, 'pop')
  assert.equal(view.top(), below)
  assert.equal(view.all('.vg-stack-page').length, 2)
  await view.end('/b')
  assert.deepEqual([view.all('.vg-stack-page').length, view.top()], [1, below])
  assert.deepEqual(view.log.filter((line) => /^(mounted|gone)/.test(line)), ['gone /b'])
  assert.ok(view.log.includes('active /a'))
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
  await view.end('wait /b')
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
  assert.deepEqual(view.all('.vg-stack-page').map((page) => page.textContent), ['/a false', 'wait /b', '/d true'])
  await view.go({ key: '/b' })
  await settle()
  assert.equal(view.top().textContent, '/b true')
})

test('a drag from the edge goes back, and a short one does not', async () => {
  const view = await stack(root, { edgeSwipe: true })
  await view.go({ key: '/b' })
  await view.end('wait /b')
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
  assert.equal(view.all('.vg-stack-page').length, 1)
})

test('each page has its own box that scrolls, and the top one is that of the window', async () => {
  const view = await stack(root)
  const scroller = view.find('.vg-stack-scroller')
  box(scroller, { scrollTop: 120, scrollHeight: 2000 })
  assert.equal(document.scrollingElement, scroller)
  await view.go({ key: '/b' })
  await view.end('wait /b')
  assert.notEqual(document.scrollingElement, scroller)
  assert.equal(scroller.scrollTop, 120)
  view.app.unmount()
  await wait(0)
  assert.equal(document.scrollingElement, document.documentElement)
})
