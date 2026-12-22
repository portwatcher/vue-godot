// Measures the compile, the first mount and single class changes.
//
//   GODOT_BIN=… node scripts/bench.mjs [fixture …] [--html file --css file] [--rounds 15]
import fs from 'node:fs'
import { parseArgs } from 'node:util'
import { compileCss } from '../dist/compiler/index.js'
import { benchChanges, printBench } from './bench-report.mjs'
import { BENCH_CLASSES, preparePage, runGodot } from './lib.mjs'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { html: { type: 'string' }, css: { type: 'string' }, rounds: { type: 'string', default: '15' } },
})
const names = positionals.length ? positionals : values.html ? ['page'] : ['login-card', 'list']
const ms = (value) => value.toFixed(2)

for (const name of names) {
  const page = await preparePage(name, {
    html: values.html && fs.readFileSync(values.html, 'utf8'),
    css: values.css && fs.readFileSync(values.css, 'utf8'),
    extraClasses: BENCH_CLASSES,
  })
  const compiles = Array.from({ length: 9 }, () => {
    const start = performance.now()
    compileCss(page.css)
    return performance.now() - start
  })
  const first = compiles[0]
  const elements = page.chrome.nodes.filter((n) => n.tag)
  const result = runGodot({ ...page.job, mode: 'bench', rounds: Number(values.rounds), changes: benchChanges(name, elements) }, { window: true })
  compiles.sort((a, b) => a - b)
  console.log(`\n## ${name}: ${elements.length} elements, ${page.chrome.nodes.length} nodes`)
  console.log(`CSS ${page.cssBytes} bytes -> table ${page.compiled.stats.bytes} bytes, ${page.compiled.stats.rules} rules`)
  console.log(`compile: ${ms(compiles[4])} ms median (first ${ms(first)} ms)`)
  printBench(result, elements.length, values.rounds)
  if (result.log.length) console.log(`\nGodot log: ${[...new Set(result.log)].slice(0, 5).join('\n')}`)
}
