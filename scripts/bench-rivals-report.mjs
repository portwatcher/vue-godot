// The tables of `bench-rivals.mjs` that the race with the browsers does not have. Instructions, processor time, memory and
// the start come from `printReport`, the same tables for all.
import { median, printReport, used } from './bench-webview-report.mjs'

const STEPS = ['mount', 'class', 'theme', 'texts', 'reverse', 'unmount']
const list = (values, digits) => {
  const known = values.filter(Number.isFinite)
  if (!known.length) return '–'
  const show = (value) => value.toFixed(digits)
  return `${show(median(known))} (${show(Math.min(...known))}–${show(Math.max(...known))})`
}
const table = (head, rows) =>
  console.log(
    [head, head.map(() => '---'), ...rows]
      .map((row) => `| ${row.join(' | ')} |`)
      .join('\n'),
  )

/**
 * What the threads used for each step: from its mark to the next one, less what they use in the same time at rest.
 * `script` is there only when the script has a thread of its own.
 */
export function stepTimes(marks) {
  const at = (text) => marks.find(({ mark }) => mark === text)
  const [start, end] = [at('use idle:start'), at('use idle:end:1')]
  const rest = (thread) =>
    start && end ? (end[thread] - start[thread]) / (end.at - start.at) : 0
  const kinds = { cold: {}, hot: {} }
  marks.forEach((from, index) => {
    const [, kind, step] = /^step (cold|hot) (\w+)$/.exec(from.mark) ?? []
    const to = marks[index + 1]
    if (!step || !to) return
    const spent = (thread) =>
      to[thread] - from[thread] - rest(thread) * (to.at - from.at)
    ;(kinds[kind][step] ??= []).push({
      main: spent('main'),
      ...(from.script >= 0 && to.script >= 0 && { script: spent('script') }),
    })
  })
  return kinds
}

/**
 * The end of the last turn of the main thread that drew the first page. The page then changes nothing for half a second, so
 * the turns after it are those of a page at rest.
 */
export function firstContent(turns, marks) {
  const until = marks.find(({ mark }) => mark === 'use mounted')?.at
  const before = turns.filter(([start]) => start < until)
  const calm = before.filter(([start]) => start > until - 200)
  const limit = Math.max(
    0.3,
    calm.length ? 3 * median(calm.map(([, , cpu]) => cpu)) : 0,
  )
  return before.findLast(([, , cpu]) => cpu > limit)?.[1]
}

export function printRivals(runs) {
  printReport(runs)
  const names = [...new Set(runs.map(({ name }) => name))]
  const of = (name) => runs.filter((run) => run.name === name)
  for (const kind of ['cold', 'hot']) {
    console.log(
      `\n### ${kind}: ms of the main thread for one step, with the drawing that the app itself does\n`,
    )
    // NSH and PocketJS: the time in which the thread ran. The others: the time on the clock, from the page itself.
    const main = (run, step) =>
      run.threads
        ? run.threads[kind][step]?.map((times) => times.main)
        : run[kind]?.[step]?.map(
            ({ js, layout, paint, draw }) => js + layout + paint + draw,
          )
    const script = (run, step) =>
      run.threads?.[kind][step]
        ?.map((times) => times.script)
        .filter(Number.isFinite)
    const row = (label, step, times) => [
      label,
      ...names.map((name) =>
        list(
          of(name).map((run) => {
            const values = times(run, step)
            return values?.length ? median(values) : NaN
          }),
          2,
        ),
      ),
    ]
    table(
      ['step', ...names],
      STEPS.flatMap((step) => [
        row(`**${step}**`, step, main),
        ...(runs.some((run) => script(run, step)?.length)
          ? [row(`${step}: the thread of the script`, step, script)]
          : []),
      ]),
    )
  }
  console.log('\n### What is there\n')
  table(
    ['', ...names],
    [
      ['size of the package, MB', 'size', 1],
      ['native views', 'views', 0],
      ['layers', 'layers', 0],
      ['idle: milliseconds between start and end', 'idle', 0],
    ].map(([label, key, digits]) => [
      label,
      ...names.map((name) =>
        list(
          of(name).map((run) =>
            key === 'idle' ? used(run, 'idle')?.wall : run[key],
          ),
          digits,
        ),
      ),
    ]),
  )
}
