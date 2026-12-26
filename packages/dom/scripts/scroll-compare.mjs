// Is a new version of the engine slower than an old one on a device? The rule and why it is so: docs/performance.md, "Two versions on Android".
//
//   node scripts/scroll-compare.mjs <old> <new> <folder>...
//
// Each folder is one turn on the device, in which the two versions ran one after the other: `<old>1.md`, `<new>1.md`, `<old>2.md`, …
// with the tables of `scroll-device.sh`, and `mount-<old>1.txt`, … with those of `bench-android.mjs` of `packages/css`.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PERMUTATIONS = 20_000
/** How often each group may fail when the two versions are equal. 5 % together. */
const LIMITS = { 'long list': 0.025, 'other scroll numbers': 0.015, 'first mount': 0.01 }
const LONG = ['long-cells median', 'long-cells-again median']

const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length

/** One-sided t of the new version, for a column whose turns have the mean 0. */
function slower(column, isNew) {
  const groups = [column.filter((_, row) => isNew[row]), column.filter((_, row) => !isNew[row])]
  const [now, before] = groups.map(mean)
  const rest = groups.reduce((sum, group, index) => sum + group.reduce((all, value) => all + (value - [now, before][index]) ** 2, 0), 0)
  return (now - before) / Math.sqrt(Math.max(rest / (column.length - 2), 1e-12) * (1 / groups[0].length + 1 / groups[1].length))
}

/**
 * How often labels that are dealt again, inside each turn, give a largest t as high as the real ones. `rows` have the logarithms of the
 * numbers. The largest of all columns counts, so many columns do not fail more often than one.
 */
export function permutationTest(rows, isNew, turns, permutations = PERMUTATIONS) {
  const columns = rows[0].map((_, index) => {
    const column = rows.map((row) => row[index])
    return column.map((value, row) => value - mean(column.filter((_, other) => turns[other] === turns[row])))
  })
  const largest = (labels) => Math.max(...columns.map((column) => slower(column, labels)))
  const real = largest(isNew)
  const places = [...new Set(turns)].map((turn) => turns.flatMap((other, row) => (other === turn ? [row] : [])))
  // The same numbers in each run.
  let seed = 7
  const random = (below) => (seed = (seed * 48271) % 2147483647) % below
  let high = 1
  for (let round = 0; round < permutations; round++) {
    const labels = [...isNew]
    for (const rowsOfTurn of places) {
      for (let last = rowsOfTurn.length - 1; last > 0; last--) {
        const [a, b] = [rowsOfTurn[last], rowsOfTurn[random(last + 1)]]
        ;[labels[a], labels[b]] = [labels[b], labels[a]]
      }
    }
    if (largest(labels) >= real - 1e-9) high++
  }
  return high / (permutations + 1)
}

const cells = (line) => line.split('|').map((cell) => cell.trim())

/** The median and the 95 % of "all work" for each test, and the pictures that the fingers of the system lost. */
export function readScroll(text) {
  const run = { dropped: 0 }
  for (const line of text.split('\n')) {
    const cell = cells(line)
    if (cell.length === 9 && /^\S+, (drag|fling)$/.test(cell[1])) run.dropped += Number(cell[7])
    else if (cell.length > 12 && Number(cell[2]) > 0) [run[`${cell[1]} median`], run[`${cell[1]} 95 %`]] = cell[7].split('/').map(Number)
  }
  return run
}

/** The first mount of each start, for each page. */
export function readMounts(text) {
  const pages = {}
  let page
  for (const line of text.split('\n')) {
    page = /^## ([^:]+):/.exec(line)?.[1] ?? page
    if (line.startsWith('first mount')) pages[page] = [...line.matchAll(/([\d.]+) \(layout/g)].map((match) => Number(match[1]))
  }
  return pages
}

function main([before, now, ...folders]) {
  if (!folders.length) throw new Error('Usage: scroll-compare.mjs <old> <new> <folder>...')
  const [scrolls, mounts] = [[], []]
  for (const turn of folders) {
    for (const file of fs.readdirSync(turn).sort()) {
      const [, mount, version, ending] = /^(mount-)?(.*?)\d+\.(md|txt)$/.exec(file) ?? []
      if (version !== before && version !== now) continue
      const run = { turn, isNew: version === now }
      const text = fs.readFileSync(path.join(turn, file), 'utf8')
      if (mount && ending === 'txt') {
        const pages = readMounts(text)
        for (const index of Object.values(pages)[0].keys()) mounts.push({ ...run, values: Object.fromEntries(Object.entries(pages).map(([page, times]) => [page, times[index]])) })
      } else if (!mount && ending === 'md') scrolls.push({ ...run, values: readScroll(text) })
    }
  }
  const compare = (group, runs, names, row) => {
    if (!runs.length || !names.length) return true
    for (const name of names) {
      const [old, next] = [false, true].map((isNew) => mean(runs.filter((run) => run.isNew === isNew).map((run) => run.values[name])))
      console.log(`| ${name} | ${old.toFixed(2)} | ${next.toFixed(2)} | ${name === 'dropped' ? '' : `${((next / old - 1) * 100).toFixed(1)} %`} |`)
    }
    const p = permutationTest(runs.map(row), runs.map((run) => run.isNew), runs.map((run) => run.turn))
    const counts = [false, true].map((isNew) => runs.filter((run) => run.isNew === isNew).length)
    console.log(`| **${group}**, ${counts.join(' and ')} | | | p = ${p.toFixed(4)}: ${p <= LIMITS[group] ? '**slower**' : 'no loss seen'} (limit ${LIMITS[group]}) |`)
    return p > LIMITS[group]
  }
  console.log(`| mean of the runs | ${before} | ${now} | |\n|---|---|---|---|`)
  const names = Object.keys(scrolls[0]?.values ?? {})
  const log = (name) => (run) => (name === 'dropped' ? Math.sqrt(run.values[name]) : Math.log(run.values[name]))
  const others = names.filter((name) => !LONG.includes(name))
  const pages = Object.keys(mounts[0]?.values ?? {})
  const passed = [
    compare('long list', scrolls, LONG.filter((name) => names.includes(name)), (run) => [mean(LONG.filter((name) => names.includes(name)).map((name) => log(name)(run)))]),
    compare('other scroll numbers', scrolls, others, (run) => others.map((name) => log(name)(run))),
    compare('first mount', mounts, pages, (run) => pages.map((name) => log(name)(run))),
  ]
  if (passed.includes(false)) process.exitCode = 1
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2))
