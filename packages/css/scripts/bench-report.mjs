// The class changes and the tables that the desktop and the Android benchmark share.
import fs from 'node:fs'
import path from 'node:path'
import { ChangeBatch } from '../dist/index.js'
import { artifacts, packBatch } from './lib.mjs'

const ms = (value) => value.toFixed(2)

/** One batch to turn each change on and one to turn it off. */
export function benchChanges(name, elements) {
  // The middle button of the page, and the root for the worst case.
  const buttons = elements.filter((n) => /\bbtn\b/.test(n.attributes.class ?? ''))
  const target = buttons[buttons.length >> 1] ?? elements.at(-1)
  const own = target.attributes.class ?? ''
  const change = (label, id, attribute, on, off) => {
    const write = (suffix, value) => {
      const batch = new ChangeBatch()
      batch.setAttribute(id, attribute, value)
      const file = path.join(artifacts, `${name}.${label.replace(/\W+/g, '-')}.${suffix}.bin`)
      fs.writeFileSync(file, packBatch(batch.take()))
      return file
    }
    return { name: label, on: write('on', on), off: write('off', off) }
  }
  return [
    // A button moves to its new colour, so the change itself would paint nothing.
    change('colour class', target.id, 'class', `${own} transition-none bg-red-500`, `${own} transition-none`),
    change('component class', target.id, 'class', `${own} btn-active`, own),
    change('size class', target.id, 'class', `${own} w-full`, own),
    change('theme on the root', elements[0].id, 'data-theme', 'dark', 'light'),
  ]
}

const total = (step) => step.apply + step.cascade + step.layout + step.paint

export function printBench({ mount, first, memory, stats, frames, changes }, elements, rounds) {
  for (const [label, row] of Object.entries(changes)) {
    if (!row.stats.painted) console.log(`WARNING: "${label}" changed nothing on the screen, its time says nothing`)
  }
  console.log(`\n| step | first run ms | median of ${rounds} ms |\n|---|---|---|`)
  const labels = { load: 'load table', apply: 'apply batch', cascade: 'cascade', layout: 'boxes, text shaping, layout', paint: 'paint' }
  for (const [key, label] of Object.entries(labels)) console.log(`| ${label} | ${ms(first[key])} | ${ms(mount[key])} |`)
  console.log(`| **mount without load** | ${ms(total(first))} | ${ms(total(mount))} |`)
  console.log(`| load, mount and first frame on the screen | ${ms(first.shown)} | |`)
  console.log(`\nstats: ${JSON.stringify(stats)}`)
  console.log(
    `bytes for each element: core ${Math.round(memory.core / elements)}, ` +
      `Godot (text, canvas items) ${memory.godot ? Math.round(memory.godot / elements) : 'not counted by a release build'}; rule table in memory ${memory.sheet}`,
  )
  console.log('\n| one change | cascade | layout | paint | total median ms | worst ms | styled | painted |\n|---|---|---|---|---|---|---|---|')
  for (const [label, row] of Object.entries(changes)) {
    console.log(
      `| ${label} | ${ms(row.cascade)} | ${ms(row.layout)} | ${ms(row.paint)} | ${ms(row.total)} | ${ms(row.worst)} | ${row.stats.styled} | ${row.stats.painted} |`,
    )
  }
  console.log(`\nframe (CPU + GPU of the viewport): still ${ms(frames.still)} ms, scrolling ${ms(frames.scroll)} ms`)
  console.log(`one scroll step on the main thread: ${(frames.scroll_step * 1000).toFixed(1)} µs (scrolled ${frames.scrolled} px)`)
}
