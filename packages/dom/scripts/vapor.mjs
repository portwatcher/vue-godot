// Compares the virtual DOM of Vue 3.5 and 3.6 with Vapor, in godot-js-runtime (QuickJS) inside Godot.
//
//   GODOT_BIN=… GODOT_JS_RUNTIME=<folder of the add-on> node scripts/vapor.mjs
//       [--starts 5] [--rounds 15] [--pages list,cards,feed] [--variants …] [--engine] [--out result.json]
//
// Every variant gets the same templates, and the variants take turns: one start of each, then the next start.
// The cell is the median over all starts, with the lowest and the highest median of one start.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { parseArgs } from 'node:util'
import { fixtureHtml } from '../../css/scripts/lib.mjs'
import { appAlias, bundle, VUE, VUE_VAPOR } from './bundle.mjs'
import { firstDifference } from './difference.mjs'
import { artifacts, createProject, project, root, runProject, surfaceJob } from './lib.mjs'

const VARIANTS = {
  'vdom-3.5': { vue: VUE, app: 'vdom' },
  'vdom-3.6': { vue: VUE_VAPOR, app: 'vdom' },
  vapor: { vue: VUE_VAPOR, app: 'vapor', vapor: {} },
  // All components are Vapor in an app that can take VDOM ones too, as the README says.
  'vapor+interop': { vue: VUE_VAPOR, app: 'vdom-interop', vapor: {} },
  // Two of the three components of a row come from a VDOM library.
  'vapor+vdom-leaves': { vue: VUE_VAPOR, app: 'vdom-interop', vapor: { exclude: [/(badge|action)\.vue$/] } },
  // The page is still VDOM, and its rows are Vapor.
  'vdom+vapor-rows': { vue: VUE_VAPOR, app: 'vdom-interop', vapor: { exclude: [/(page|cards|feed)\.vue$/] } },
}
const { values } = parseArgs({
  options: {
    starts: { type: 'string', default: '5' },
    rounds: { type: 'string', default: '15' },
    pages: { type: 'string', default: 'list,cards,feed' },
    variants: { type: 'string', default: Object.keys(VARIANTS).join() },
    engine: { type: 'boolean', default: false },
    out: { type: 'string' },
  },
})
const variants = values.variants.split(',')
for (const name of variants) if (!VARIANTS[name]) throw new Error(`Unknown variant ${name}`)
const pages = values.pages.split(',')
const { job } = await surfaceJob([fixtureHtml('list'), fs.readFileSync(path.join(root, 'bench/vapor/feed.vue'), 'utf8')].join('\n'), ['opacity-60'])

await createProject('vapor/main.ts', { alias: appAlias() })
const main = path.join(project, 'dist/main.js')
const sizes = {}
const file = (name) => path.join(artifacts, `vapor.${name.replace(/\W+/g, '-')}.js`)
await Promise.all(variants.map(async (name) => {
  const options = VARIANTS[name]
  await bundle('bench/vapor/main.ts', file(name), options)
  const small = file(`${name}.min`)
  const { metafile } = await bundle('bench/vapor/main.ts', small, { ...options, minify: true })
  const [{ inputs }] = Object.values(metafile.outputs)
  const vueBytes = Object.entries(inputs).filter(([input]) => /node_modules\/(vue|@vue|vue-vapor)\//.test(input)).reduce((sum, [, { bytesInOutput }]) => sum + bytesInOutput, 0)
  const pageBytes = Object.entries(inputs).filter(([input]) => input.endsWith('.vue')).reduce((sum, [, { bytesInOutput }]) => sum + bytesInOutput, 0)
  sizes[name] = { all: fs.statSync(small).size, gzip: zlib.gzipSync(fs.readFileSync(small)).length, vue: vueBytes, pages: pageBytes }
}))

const answers = {}
const html = {}
const loads = [os.loadavg()[0]]
for (let start = 0; start < Number(values.starts); start++) {
  for (const page of pages) {
    // The next start begins with another variant, so none is always first.
    const order = variants.map((_, index) => variants[(index + start) % variants.length])
    for (const name of order) {
      fs.copyFileSync(file(name), main)
      const { answer } = await runProject('vapor', { ...job, page, engine: values.engine, rounds: Number(values.rounds) }, { window: values.engine })
      ;((answers[page] ??= {})[name] ??= []).push(answer)
      html[page] ??= answer.html
      if (html[page] !== answer.html) throw new Error(`${name} builds another page than ${variants[0]}: ${page}\n${firstDifference(answer.html, html[page])}\n${firstDifference(html[page], answer.html)}`)
      loads.push(os.loadavg()[0])
    }
  }
}

const sorted = (list) => [...list].sort((a, b) => a - b)
const middle = (list) => sorted(list)[list.length >> 1]
const digits = (value) => (value < 1 ? value.toFixed(3) : value.toFixed(2))
const cell = (list, base) => {
  const value = middle(list)
  const change = base === undefined ? '' : `, ${value >= base ? '+' : '−'}${Math.abs((value / base - 1) * 100).toFixed(0)} %`
  return `${digits(value)} (${digits(Math.min(...list))}–${digits(Math.max(...list))}${change})`
}
console.log(`${values.starts} starts of ${values.rounds} rounds${values.engine ? ' on the engine' : ', JavaScript only'}, ms. System load ${Math.min(...loads).toFixed(1)} to ${Math.max(...loads).toFixed(1)} on ${os.cpus().length} cores.\n`)
for (const page of pages) {
  const runs = answers[page]
  const steps = Object.keys(runs[variants[0]][0].median).filter((step) => values.engine || step.endsWith(' js'))
  console.log(`| ${page} | ${variants.join(' | ')} |\n|---|${'---|'.repeat(variants.length)}`)
  const row = (title, read) => {
    const lists = variants.map((name) => runs[name].map(read))
    console.log(`| ${title} | ${lists.map((list, index) => cell(list, index ? middle(lists[0]) : undefined)).join(' | ')} |`)
  }
  row('first mount js', (run) => run.first['mount js'])
  for (const step of steps) row(step, (run) => run.median[step])
  for (const step of steps) row(`${step}, fastest round`, (run) => run.fastest[step])
  if (page !== 'feed') row('heap KB of the page', (run) => run.memory.mounted / 1024)
  row('heap KB at the start', (run) => run.memory.start / 1024)
  console.log('')
}
console.log(`| Bundle, minified KB | ${variants.join(' | ')} |\n|---|${'---|'.repeat(variants.length)}`)
for (const [title, key] of [['all', 'all'], ['all, gzip', 'gzip'], ['Vue in it', 'vue'], ['the pages', 'pages']]) {
  console.log(`| ${title} | ${variants.map((name) => (sizes[name][key] / 1024).toFixed(1)).join(' | ')} |`)
}
if (values.out) fs.writeFileSync(values.out, JSON.stringify({ values, loads, sizes, answers }))
