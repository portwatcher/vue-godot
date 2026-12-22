// Measures the renderers in godot-js-runtime (QuickJS) inside Godot.
//
//   GODOT_BIN=… GODOT_JS_RUNTIME=<folder of the add-on> node scripts/bench.mjs [--rounds 15]
//
// GODOT_JS_RUNTIME is an unpacked `addons/godot_js_runtime` of a release. The release
// payload runs, not the debug one. The engine build of packages/css is needed too.
import { parseArgs } from 'node:util'
import { fixtureHtml } from '../../css/scripts/lib.mjs'
import { createProject, runProject, surfaceJob } from './lib.mjs'

const { values } = parseArgs({ options: { rounds: { type: 'string', default: '15' } } })
const size = await createProject('main.ts')
const { job } = await surfaceJob(fixtureHtml('list'), ['opacity-60'])
const run = (variant, engine, batch = 'plain') =>
  runProject(`${variant}-${batch}${engine ? '-engine' : ''}`, { ...job, variant, engine, batch, rounds: Number(values.rounds) }, { window: engine }).answer

const ms = (value) => (value === undefined ? '–' : value.toFixed(2))
const plain = {}
// One after the other: parallel runs would disturb the times.
for (const variant of ['null', 'dom', 'direct', 'runtime-dom']) plain[variant] = run(variant, false)
const engine = run('runtime-dom', true)
const { elements } = engine

console.log(`bundle ${(size / 1024).toFixed(0)} KB, ${elements} elements, ${values.rounds} rounds, JavaScript only, ms (median)\n`)
console.log(`| step | ${Object.keys(plain).join(' | ')} |\n|---|${'---|'.repeat(Object.keys(plain).length)}`)
console.log(`| first mount | ${Object.values(plain).map((r) => ms(r.first['mount js'])).join(' | ')} |`)
for (const step of ['mount js', 'mount flush', 'one class js', '50 texts js', 'reverse js', 'unmount js']) {
  console.log(`| ${step} | ${Object.values(plain).map((r) => ms(r.median[step])).join(' | ')} |`)
}
console.log(`| us for each element, mount | ${Object.values(plain).map((r) => ms((r.median['mount js'] * 1000) / elements)).join(' | ')} |`)
console.log(`| heap bytes for each element | ${Object.values(plain).map((r) => Math.round(r.memory.mounted / elements)).join(' | ')} |`)
const batches = Object.fromEntries(['silent', 'interned'].map((kind) => [kind, run('runtime-dom', false, kind)]))
const { memory } = plain['runtime-dom']
console.log(`\nbatch of the mount: ${memory.operations} operations, ${memory.batchBytes} bytes`)
console.log(`\nmount with another encoder: none ${ms(batches.silent.median['mount js'])} ms, interned strings ${ms(batches.interned.median['mount js'])} ms and ${batches.interned.memory.batchBytes} bytes`)
console.log(`one event: pointermove ${ms(plain['runtime-dom'].median['event pointermove us'])} us, click ${ms(plain['runtime-dom'].median['event click us'])} us`)
console.log('\nruntime-dom on the engine, ms (first / median)\n\n| step | js | native call | layout | paint |\n|---|---|---|---|---|')
for (const step of ['mount', 'one class', '50 texts', 'reverse', 'unmount']) {
  console.log(`| ${step} | ${['js', 'flush', 'layout', 'paint'].map((part) => `${ms(engine.first[`${step} ${part}`])} / ${ms(engine.median[`${step} ${part}`])}`).join(' | ')} |`)
}
