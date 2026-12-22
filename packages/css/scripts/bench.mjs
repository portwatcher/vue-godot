// Measures the compile, the first mount and single class changes.
//
//   GODOT_BIN=… node scripts/bench.mjs [fixture …] [--html file --css file] [--rounds 15]
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { ChangeBatch, compileCss } from '../dist/index.js'
import { artifacts, preparePage, runGodot } from './lib.mjs'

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
    // Tailwind only writes classes that it sees; these are the ones the benchmark adds.
    extraClasses: ['opacity-60', 'btn-active', 'w-full', 'bg-red-500'],
  })
  const compiles = Array.from({ length: 9 }, () => {
    const start = performance.now()
    compileCss(page.css)
    return performance.now() - start
  })
  const first = compiles[0]
  const elements = page.chrome.nodes.filter((n) => n.tag)
  // The middle button of the page, and the root for the worst case.
  const buttons = elements.filter((n) => /\bbtn\b/.test(n.attributes.class ?? ''))
  const target = buttons[buttons.length >> 1] ?? elements.at(-1)
  const own = target.attributes.class ?? ''
  const change = (label, id, attribute, on, off) => {
    const write = (suffix, value) => {
      const batch = new ChangeBatch()
      batch.setAttribute(id, attribute, value)
      const file = path.join(artifacts, `${name}.${label.replace(/\W+/g, '-')}.${suffix}.bin`)
      fs.writeFileSync(file, batch.take())
      return file
    }
    return { name: label, on: write('on', on), off: write('off', off) }
  }
  const root = elements[0]
  const changes = [
    change('colour class', target.id, 'class', `${own} bg-red-500`, own),
    change('component class', target.id, 'class', `${own} btn-active`, own),
    change('size class', target.id, 'class', `${own} w-full`, own),
    change('theme on the root', root.id, 'data-theme', 'dark', 'light'),
  ]
  const result = runGodot({ ...page.job, mode: 'bench', rounds: Number(values.rounds), changes }, { window: true })
  const { mount, first: cold, memory, stats, frames } = result
  for (const [label, row] of Object.entries(result.changes)) {
    if (!row.stats.painted) console.log(`WARNING: "${label}" changed nothing on the screen, its time says nothing`)
  }
  const total = (step) => step.apply + step.cascade + step.layout + step.paint
  compiles.sort((a, b) => a - b)
  console.log(`\n## ${name}: ${elements.length} elements, ${page.chrome.nodes.length} nodes`)
  console.log(`CSS ${page.cssBytes} bytes -> table ${page.compiled.stats.bytes} bytes, ${page.compiled.stats.rules} rules`)
  console.log(`compile: ${ms(compiles[4])} ms median (first ${ms(first)} ms)`)
  console.log(`\n| step | first run ms | median of ${values.rounds} ms |\n|---|---|---|`)
  const labels = { load: 'load table', apply: 'apply batch', cascade: 'cascade', layout: 'boxes, text shaping, layout', paint: 'paint' }
  for (const [key, label] of Object.entries(labels)) console.log(`| ${label} | ${ms(cold[key])} | ${ms(mount[key])} |`)
  console.log(`| **mount without load** | ${ms(total(cold))} | ${ms(total(mount))} |`)
  console.log(`\nstats: ${JSON.stringify(stats)}`)
  console.log(
    `bytes for each element: core ${Math.round(memory.core / elements.length)}, ` +
      `Godot (text, canvas items) ${Math.round(memory.godot / elements.length)}; rule table in memory ${memory.sheet}`,
  )
  console.log('\n| one change | cascade | layout | paint | total median ms | worst ms | styled | painted |\n|---|---|---|---|---|---|---|---|')
  for (const [label, row] of Object.entries(result.changes)) {
    console.log(
      `| ${label} | ${ms(row.cascade)} | ${ms(row.layout)} | ${ms(row.paint)} | ${ms(row.total)} | ${ms(row.worst)} | ${row.stats.styled} | ${row.stats.painted} |`,
    )
  }
  console.log(`\nframe (CPU + GPU of the viewport): still ${ms(frames.still)} ms, scrolling ${ms(frames.scroll)} ms`)
  console.log(`one scroll step on the main thread: ${(frames.scroll_step * 1000).toFixed(1)} µs (scrolled ${frames.scrolled} px)`)
  if (result.log.length) console.log(`\nGodot log: ${[...new Set(result.log)].slice(0, 5).join('\n')}`)
}
