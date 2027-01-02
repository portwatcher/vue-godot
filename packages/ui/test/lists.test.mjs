import assert from 'node:assert/strict'
import test from 'node:test'
import { box, drag, endTransition, h, host, mount, settle, wait } from './setup.mjs'

const { defineComponent, ref, shallowReactive } = await import('vue')
const { afterInteractions, beginInteraction, RefreshControl, TabPager, useRowStage, VirtualList } = await import('../dist/index.js')

async function list(count, options = {}, Row = undefined) {
  const state = shallowReactive({ items: Array.from({ length: count }, (_, id) => ({ id })) })
  const control = ref()
  const log = []
  const view = await mount(() => h(VirtualList, { ref: control, items: state.items, itemKey: ({ id }) => id, estimate: 100, onEnd: () => log.push('end'), ...options }, {
    default: ({ item }) => (Row ? h(Row) : h('p', String(item.id))),
  }))
  const element = view.root.firstChild
  box(view.root, { height: 800, scrollHeight: count * 100 })
  const scroll = async (top) => {
    host.rects.set(element._id, { x: 0, y: -top, width: 400, height: count * 100 })
    host.metrics.set(view.root._id, { ...host.metrics.get(view.root._id), scrollTop: top })
    host.send({ type: 'scroll', target: view.root._id })
    await wait(200)
    await settle()
  }
  const shown = () => view.all('p').map((row) => Number(row.textContent))
  return { ...view, state, control, log, scroll, shown, element }
}

test('a list makes the rows near the window only, and keeps the height of all', async () => {
  const view = await list(500)
  await view.scroll(0)
  assert.equal(view.shown()[0], 0)
  assert.ok(view.shown().length >= 9 && view.shown().length <= 18, String(view.shown().length))
  await view.scroll(20000)
  const rows = view.shown()
  assert.ok(rows[0] <= 200 && rows.at(-1) >= 208 && rows.length < 40, rows.join())
  const spaces = view.all('.vg-list-space').map((space) => parseFloat(space.style.height))
  assert.equal(spaces[0] + spaces[1] + rows.length * 100, 50000)
  assert.deepEqual([view.log, view.errors], [[], []])
})

test('the end is told once, and again after more rows', async () => {
  const view = await list(12)
  await view.scroll(400)
  await view.scroll(300)
  assert.deepEqual(view.log, ['end'])
  view.state.items = [...view.state.items, { id: 12 }, { id: 13 }]
  await wait(60)
  assert.deepEqual(view.log, ['end', 'end'])
})

test('a heavy row comes in stages', async () => {
  const seen = []
  const Row = defineComponent({ setup() {
    const stage = useRowStage()
    return () => {
      seen.push(stage.value)
      return h('p', '1')
    }
  } })
  const view = await list(40, { stages: 3 }, Row)
  assert.deepEqual(seen.splice(0), [0])
  await view.scroll(1500)
  assert.ok([0, 1, 2].every((stage) => seen.includes(stage)), seen.join())
  assert.equal(seen.includes(3), false)
})

test('`scrollToIndex` brings a row to the top', async () => {
  const view = await list(100)
  await view.scroll(0)
  view.control.value.scrollToIndex(30)
  assert.equal(view.root.scrollTop, 3000)
})

test('a pull at the top refreshes, and one in the middle of the page does not', async () => {
  let done
  let runs = 0
  const view = await mount(() => h(RefreshControl, { refresh: () => (runs++, new Promise((resolve) => (done = resolve))) }))
  box(view.root, { scrollHeight: 4000 })
  const pull = [[200, 100], [200, 130], [200, 250], [200, 400]]
  const spinner = view.find('.vg-refresh-spinner')
  await drag(view.root, pull.slice(0, 2))
  assert.equal(runs, 0)
  host.metrics.set(view.root._id, { ...host.metrics.get(view.root._id), scrollTop: 50 })
  await drag(view.root, pull)
  assert.equal(runs, 0)
  host.metrics.set(view.root._id, { ...host.metrics.get(view.root._id), scrollTop: 0 })
  await drag(view.root, [[200, 100], [320, 110], [380, 300]])
  assert.equal(runs, 0)
  await drag(view.root, pull)
  await settle()
  assert.deepEqual([runs, spinner.getAttribute('role')], [1, 'status'])
  await drag(view.root, pull)
  assert.equal(runs, 1)
  done()
  await wait(480)
  endTransition(spinner)
  await settle()
  assert.equal(spinner.getAttribute('role'), null)
})

/** Whether nothing moves now. */
const rests = () => Promise.race([afterInteractions().then(() => true), wait(5).then(() => false)])

test('a tab gets its content when it opens, and a swipe opens it', async () => {
  const state = shallowReactive({ tab: 'a' })
  const view = await mount(() => h(TabPager, { keys: ['a', 'b', 'c'], modelValue: state.tab, ahead: false, 'onUpdate:modelValue': (key) => (state.tab = key) }, {
    default: ({ tab, active }) => h('p', `${tab} ${active}`),
    placeholder: ({ tab }) => h('i', tab),
  }))
  const pager = view.find('.vg-pager')
  const texts = () => view.all('.vg-pager-page').map((page) => page.textContent)
  box(pager, { scrollWidth: 1200 })
  assert.deepEqual(texts(), ['a true', 'b', 'c'])
  const at = (left, type = 'scroll') => {
    host.metrics.set(pager._id, { ...host.metrics.get(pager._id), scrollLeft: left })
    host.send({ type, target: pager._id })
  }
  at(150)
  assert.equal(await rests(), false)
  // It never rests between two pages.
  const ways = []
  pager.scrollTo = ({ left, behavior }) => ways.push([left, behavior])
  at(150, 'scrollend')
  at(250, 'scrollend')
  delete pager.scrollTo
  assert.deepEqual(ways, [[0, 'smooth'], [400, 'smooth']])
  assert.equal(await rests(), false)
  assert.equal(state.tab, 'a')
  at(400)
  at(400, 'scrollend')
  await wait(200)
  await settle()
  assert.deepEqual([state.tab, texts()], ['b', ['a false', 'b true', 'c']])
  assert.equal(await rests(), true)
  state.tab = 'c'
  await settle()
  assert.equal(pager.scrollLeft, 800)
  assert.deepEqual(view.errors, [])
})

test('placeholders come after the pager is there, and only near the open page', async () => {
  const done = beginInteraction()
  const view = await mount(() => h(TabPager, { keys: ['a', 'b', 'c', 'd', 'e'], modelValue: 'a', ahead: false }, { default: ({ tab }) => tab, placeholder: () => '-' }))
  const texts = () => view.all('.vg-pager-page').map((page) => page.textContent)
  assert.deepEqual(texts(), ['a', '', '', '', ''], 'a page that slides in makes only what shows')
  done()
  await settle()
  assert.deepEqual(texts(), ['a', '-', '-', '', ''])
  assert.deepEqual(view.errors, [])
})

test('the pages beside the open one come while nothing moves', async () => {
  const view = await mount(() => h(TabPager, { keys: ['a', 'b', 'c', 'd'], modelValue: 'b' }, { default: ({ tab }) => tab, placeholder: () => '-' }))
  const texts = () => view.all('.vg-pager-page').map((page) => page.textContent).join('')
  assert.equal(texts(), '-b--')
  const end = beginInteraction()
  await wait(450)
  assert.equal(texts(), '-b--')
  end()
  await settle()
  assert.equal(texts(), '-bc-')
  await wait(450)
  assert.equal(texts(), 'abc-')
})

test('the pages of a window with a broken width stay in line', async () => {
  const keys = ['a', 'b', 'c', 'd', 'e', 'f']
  const width = 1080 / 2.625
  const state = shallowReactive({ tab: 'a' })
  const view = await mount(() => h(TabPager, { keys, modelValue: state.tab, 'onUpdate:modelValue': (key) => (state.tab = key) }, { default: ({ tab }) => tab }))
  const pager = view.find('.vg-pager')
  box(pager, { width, scrollWidth: 6 * width })
  const client = { x: 0, y: 0, width: Math.round(width), height: 800 }
  const put = (left) => host.metrics.set(pager._id, { ...host.metrics.get(pager._id), client, scrollLeft: left })
  put(0)
  state.tab = 'e'
  await settle()
  assert.ok(Math.abs(pager.scrollLeft - 4 * width) < 0.01)
  put(5 * width)
  for (const type of ['scroll', 'scrollend']) host.send({ type, target: pager._id })
  await settle()
  assert.equal(state.tab, 'f')
  assert.deepEqual(view.errors, [])
})
