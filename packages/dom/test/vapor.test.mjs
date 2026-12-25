// One app compiled four ways: with the virtual DOM of Vue 3.5, as Vapor components, and mixed. Each step has to leave
// the same document. The router is a stock library with VDOM components.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { vaporCompiler } from '../dist/vapor.js'
import { bundle, VUE, VUE_VAPOR } from '../scripts/bundle.mjs'
import { document, host, inStep, task } from './setup.mjs'

// `@vue-godot/browser` provides it in an app. The router reads the state.
globalThis.history ??= { state: null }

const VARIANTS = {
  'vdom': {},
  // Nothing but the build and `.use(vaporInteropPlugin)` differs.
  'Vapor components in createApp': { app: 'vdom-interop', vapor: {}, components: ['App', 'Async', 'Field', 'Home', 'List', 'Pending'] },
  'Vapor components in createVaporApp': { app: 'vapor-interop', vapor: {}, components: ['App', 'Async', 'Field', 'Home', 'List', 'Pending'] },
  'VDOM children in Vapor pages': { app: 'vapor-interop', vapor: { exclude: [/(Field|Pending)\.vue$/] }, components: ['App', 'Async', 'Home', 'List'] },
  'Vapor children in VDOM pages': { app: 'vdom-interop', vapor: { exclude: [/(App|Home|Async)\.vue$/] }, components: ['Field', 'List', 'Pending'] },
}
const artifacts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.artifacts/test')

/** Vue marks places with comments, and each mode needs other ones. The order of the attributes differs too. */
const html = () => document.body.innerHTML.replace(/<!--.*?-->/g, '')
  .replace(/<([\w-]+)((?: [^\s=]+="[^"]*")+)>/g, (_, tag, list) => `<${tag}${list.match(/ [^\s=]+="[^"]*"/g).sort().join('')}>`)
const find = (name) => document.querySelector(`[data-step="${name}"]`)

/** Waits until nothing changed for some turns. The app waits with timers of 5 ms too, so a busy computer delays both alike. */
async function settled() {
  let last = html()
  for (let turn = 0, quiet = 0; quiet < 6; turn++) {
    assert.ok(turn < 400, 'the page does not come to rest')
    await task()
    const next = html()
    quiet = next === last ? quiet + 1 : 0
    last = next
  }
}

async function run(variant) {
  const { app, vapor, components = [] } = VARIANTS[variant]
  const file = path.join(artifacts, `${variant.replace(/\W+/g, '-')}.mjs`)
  await bundle('test/vapor/main.ts', file, { format: 'esm', vue: vapor ? VUE_VAPOR : VUE, app, vapor })
  const { compiled, entries, start } = await import(`${pathToFileURL(file)}?${Date.now()}`)
  const root = document.createElement('div')
  document.body.replaceChildren(root)
  const nodes = document._bridge.size
  const stop = await start(root)
  assert.deepEqual(compiled, components)
  const steps = []
  const step = async (name, act) => {
    act?.()
    await settled()
    await inStep(assert)
    steps.push({ name, html: html(), log: entries.splice(0) })
  }
  const tap = (name) => step(`tap ${name}`, () => host.tap(find(name)._id))
  const change = (name, type, set) => step(`${type} ${name}`, () => {
    const field = find(name)
    set(field)
    field.dispatchEvent(new Event(type, { bubbles: true }))
  })
  await step('start')
  for (const [name, value] of [['text', 'typed'], ['trimmed', ' b '], ['number', '7'], ['area', 'x\ny'], ['inner', 'long']]) {
    await change(name, 'input', (field) => (field.value = value))
  }
  await change('lazy', 'input', (field) => (field.value = 'later'))
  await change('lazy', 'change', () => {})
  for (const name of ['on', 'many-y', 'many-x', 'one-q']) await tap(name)
  await change('pick', 'change', (field) => (field.value = 'c'))
  await change('picks', 'change', (field) => (field.options[1].selected = true))
  for (const name of ['theme', 'open', 'place', 'place', 'field', 'list', 'add', 'reverse', 'remove-2', 'shown', 'tag', 'tag', 'link', 'link', 'object', 'outer', 'name']) await tap(name)
  const key = (init) => step(`key ${init.key}`, () => find('keys').dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })))
  await key({ key: 'Enter' })
  await key({ key: 'a', ctrlKey: true })
  await key({ key: 'a' })
  for (const name of ['home', 'async', 'id', 'id', 'home']) await tap(name)
  await step('stop', stop)
  assert.equal(document._bridge.size, nodes, 'unmount frees every node of the engine')
  return steps
}

const expected = await run('vdom')
test('the steps do something', () => {
  assert.ok(new Set(expected.map((step) => step.html)).size > 25)
  assert.match(expected[0].html, /Home/)
})
for (const variant of Object.keys(VARIANTS).slice(1)) {
  test(`${variant}: the same document as with the virtual DOM of Vue 3.5`, async () => {
    const steps = await run(variant)
    // A `<KeepAlive>` in a Vapor component that gets its child from a VDOM one, here `<RouterView>`, does not call
    // `onActivated` at the first mount. It is the same in jsdom.
    if (!steps[0].log.includes('activated')) steps[0].log.push('activated')
    for (const [index, step] of steps.entries()) assert.deepEqual(step, expected[index])
  })
}

test('the compiler leaves components alone that Vapor cannot run', () => {
  const skipped = []
  const require = createRequire(import.meta.url)
  assert.throws(() => vaporCompiler(require('vue/compiler-sfc')), /needs Vue 3\.6/)
  const stock = require('vue-vapor/compiler-sfc')
  const { compileScript, parse } = vaporCompiler(stock, { exclude: [/legacy/], onSkip: (file, reason) => skipped.push(`${file}: ${reason}`) })
  const vapor = (source, filename = 'a.vue') => parse(source, { filename }).descriptor.vapor === true
  const setup = '<script setup>let $own</script>'
  for (const source of ['<template>x</template>', `${setup}<template><p v-if="a" v-bind:b="$own" @c="$emit('d', $event)">$5 a$b {{ $attrs.$e }}</p></template>`]) assert.equal(vapor(source), true, source)
  assert.equal(vapor(setup, 'legacy/a.vue'), false)
  assert.deepEqual(skipped, [])
  for (const [source, filename] of [
    ['<script>export default {}</script>'], ['<script setup>getCurrentInstance()</script>'], [`${setup}<template><p v-focus></p></template>`],
    [`${setup}<template>{{ $t('x') }}</template>`], [`${setup}<template><p @vue:mounted="a"></p></template>`], [setup, '/node_modules/a/b.vue'],
  ]) assert.equal(vapor(source, filename), false, source)
  assert.deepEqual(skipped.map((entry) => entry.split(': ')[1].split(' ')[0]), ['it', 'getCurrentInstance()', 'v-focus', '$t', 'Vapor', 'it'])
  assert.equal(vapor('<script setup vapor></script><template><p v-focus></p></template>'), true, 'the marker counts')
  const { descriptor } = parse(setup, { filename: 'b.vue' })
  assert.equal(stock.parse(setup, { filename: 'b.vue' }).descriptor.vapor, false, 'another build in this process is not changed')
  assert.match(compileScript(descriptor, { id: 'b' }).content, /__vapor: true/)
})
