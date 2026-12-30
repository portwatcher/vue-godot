// Measures the compile, the first mount and single class changes.
//
//   GODOT_BIN=… node scripts/bench.mjs [fixture …] [--html file --css file] [--rounds 15] [--count]
//
// `--count` counts the instructions of a mount instead, on a Mac only: they are nearly the same in each run, also on a busy computer.
import fs from 'node:fs'
import { parseArgs } from 'node:util'
import { compileCss } from '../dist/compiler/index.js'
import { benchChanges, printBench } from './bench-report.mjs'
import { BENCH_CLASSES, preparePage, runGodot } from './lib.mjs'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { html: { type: 'string' }, css: { type: 'string' }, rounds: { type: 'string', default: '15' }, count: { type: 'boolean', default: false } },
})
const names = positionals.length ? positionals : values.html ? ['page'] : ['login-card', 'list']
const ms = (value) => value.toFixed(2)

for (const name of names) {
  const page = await preparePage(name, {
    html: values.html && fs.readFileSync(values.html, 'utf8'),
    css: values.css && fs.readFileSync(values.css, 'utf8'),
    extraClasses: BENCH_CLASSES,
  })
  if (values.count) {
    // What the start of Godot and the first mount take is in both runs.
    const [few, many] = [20, 120].map((mounts) => runGodot({ ...page.job, mode: 'reuse', mounts, steps: [] }, { count: true }).instructions)
    console.log(`${name}: ${((many - few) / 100 / 1e6).toFixed(2)} million instructions for each mount`)
    continue
  }
  const compiles = Array.from({ length: 9 }, () => {
    const start = performance.now()
    compileCss(page.css)
    return performance.now() - start
  })
  const first = compiles[0]
  const elements = page.chrome.nodes.filter((n) => n.tag)
  const result = runGodot({ ...page.job, mode: 'bench', rounds: Number(values.rounds), changes: benchChanges(name, elements) }, { draw: true })
  compiles.sort((a, b) => a - b)
  console.log(`\n## ${name}: ${elements.length} elements, ${page.chrome.nodes.length} nodes`)
  console.log(`CSS ${page.cssBytes} bytes -> table ${page.compiled.stats.bytes} bytes, ${page.compiled.stats.rules} rules`)
  console.log(`compile: ${ms(compiles[4])} ms median (first ${ms(first)} ms)`)
  printBench(result, elements.length, values.rounds)
  if (result.log.length) console.log(`\nGodot log: ${[...new Set(result.log)].slice(0, 5).join('\n')}`)
}
