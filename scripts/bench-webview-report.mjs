// Tables of the comparison. Each process gives one value, the median of its samples. A cell shows the median of the
// processes and, in brackets, the lowest and the highest one.
const sorted = (values) => [...values].sort((a, b) => a - b)
export const at = (values, part) => {
  const list = sorted(values)
  return list[Math.min(list.length - 1, Math.floor(list.length * part))]
}
export const median = (values) => at(values, 0.5)
const digits = (value) =>
  Math.abs(value) >= 100
    ? value.toFixed(0)
    : Math.abs(value) >= 10
      ? value.toFixed(1)
      : value.toFixed(2)
const cell = (values) => {
  const known = values.filter(Number.isFinite)
  if (!known.length) return '–'
  const spread =
    known.length > 1
      ? ` (${digits(Math.min(...known))}–${digits(Math.max(...known))})`
      : ''
  return `${digits(median(known))}${spread}`
}
// The parts that all engines do on the main thread. Godot also draws there, browsers do that in other processes, so it
// has a row of its own and the processor time of all processes has a table of its own.
const PARTS = ['js', 'layout', 'paint']
const total = (times) => PARTS.reduce((sum, part) => sum + times[part], 0)
const blocked = (times) => total(times) + times.draw
const table = (head, rows) =>
  console.log(
    `\n| ${head.join(' | ')} |\n|${head.map(() => '---').join('|')}|\n${rows.map((row) => `| ${row.join(' | ')} |`).join('\n')}`,
  )
/** Above 1, vue-godot is faster. Ranges that touch say nothing, and neither do fewer than three processes. */
function verdict(ours, theirs) {
  const [a, b] = [ours, theirs].map((values) => values.filter(Number.isFinite))
  // After the idle time is taken away, a very small value can fall below zero. It has no ratio.
  if (!a.length || !b.length || Math.min(...a, ...b) <= 0) return '–'
  const ratio = median(b) / median(a)
  if (Math.min(a.length, b.length) < 3) return `${digits(ratio)}x`
  const clear =
    Math.max(...a) < Math.min(...b) || Math.max(...b) < Math.min(...a)
  return `${digits(ratio)}x${clear ? (ratio > 1 ? ' win' : ' lose') : ' even'}`
}

/** Processor time and memory between two labels, summed over all processes. */
export function used({ usage }, name) {
  const start = usage?.[`${name}:start`]
  const [label, end] =
    Object.entries(usage ?? {}).find(([key]) =>
      key.startsWith(`${name}:end:`),
    ) ?? []
  if (!start || !end) return null
  const before = new Map(start.processes.map(({ pid, cpuMs }) => [pid, cpuMs]))
  return {
    count: Number(label.split(':').at(-1)),
    wall: end.time - start.time,
    cpu: end.processes.reduce(
      (sum, { pid, cpuMs }) => sum + cpuMs - (before.get(pid) ?? 0),
      0,
    ),
    memory: end.processes.reduce(
      (sum, { footprintMb }) => sum + footprintMb,
      0,
    ),
  }
}
const memoryAt = (run, label) =>
  run.usage?.[label]?.processes.reduce(
    (sum, { footprintMb }) => sum + footprintMb,
    0,
  )

export function printReport(all) {
  const runs = all.filter((run) => run.start)
  const failed = all.filter((run) => run.errors?.length)
  const names = [...new Set(runs.map((run) => run.name))]
  const others = names.filter((name) => name !== 'godot')
  const of = (name, page) =>
    runs.filter((run) => run.name === name && (!page || run.page === page))
  const pages = [...new Set(runs.map((run) => run.page))]
  const loads = runs.flatMap((run) => run.load ?? [])
  console.log(
    `\n${runs.length} processes, load of the computer ${digits(Math.min(...loads))} to ${digits(Math.max(...loads))}, median ${digits(median(loads))}`,
  )
  for (const name of names)
    console.log(`${name}: ${of(name)[0].engine}, ${of(name).length} processes`)
  for (const run of failed)
    console.log(
      `ERROR in ${run.name} ${run.page} ${run.round}: ${run.errors.join('; ')}`,
    )

  /** One row for a value of each process, and what vue-godot is worth beside it. */
  const row = (label, value, page) => {
    const values = Object.fromEntries(
      names.map((name) => [name, of(name, page).map(value)]),
    )
    return [
      label,
      ...names.map((name) => cell(values[name])),
      ...(names.includes('godot')
        ? others.map((name) => verdict(values.godot, values[name]))
        : []),
    ]
  }
  const head = (first) => [
    first,
    ...names,
    ...(names.includes('godot') ? others.map((name) => `against ${name}`) : []),
  ]

  console.log('\n### Start, ms')
  table(
    head('from the start of the process'),
    pages.flatMap((page) => [
      row(
        `${page}: the page script runs`,
        (run) => run.start.evaluated - run.started,
        page,
      ),
      row(
        `${page}: **first content**`,
        (run) => run.start.shown - run.started,
        page,
      ),
    ]),
  )
  for (const kind of ['cold', 'hot']) {
    for (const page of pages) {
      const some = runs.find((run) => run.page === page && run[kind])
      if (!some) continue
      console.log(
        `\n### ${page}, ${some.start.elements} elements, ${kind}, ms of the main thread`,
      )
      const rows = []
      for (const step of Object.keys(some[kind])) {
        const value = (of) => (run) =>
          run[kind]?.[step] ? median(run[kind][step].map(of)) : NaN
        rows.push(row(`**${step}**`, value(total), page))
        for (const part of PARTS)
          rows.push(
            row(
              `${step}: ${part}`,
              value((times) => times[part]),
              page,
            ),
          )
        rows.push(
          row(`${step}: with the drawing of Godot`, value(blocked), page),
        )
      }
      table(head('step'), rows)
    }
  }

  const costs = [
    'mount and unmount',
    'class',
    'theme',
    'texts',
    'reverse',
    'virtual 24',
    'virtual 120',
    'long 24',
    'long 120',
    'type',
  ]
  const rate = (run) => {
    const idle = used(run, 'idle')
    return idle ? idle.cpu / idle.wall : 0
  }
  const idleOf = (name) =>
    median(
      of(name)
        .filter((run) => used(run, 'idle'))
        .map(rate),
    ) || 0
  const list = runs.some((run) => used(run, 'class'))
  if (list) {
    for (const page of pages) {
      const rows = (base) =>
        costs
          .filter((name) =>
            runs.some((run) => run.page === page && used(run, name)),
          )
          .map((name) =>
            row(
              name,
              (run) => {
                const use = used(run, name)
                return use
                  ? (use.cpu - base(run.name) * use.wall) / use.count
                  : NaN
              },
              page,
            ),
          )
      console.log(
        `\n### ${page}: processor time of all threads and processes for one change or one frame, ms`,
      )
      table(
        head('everything'),
        rows(() => 0),
      )
      if (runs.some((run) => used(run, 'idle')))
        table(head('without what the engine uses at rest'), rows(idleOf))
    }
  }
  if (runs.some((run) => used(run, 'idle'))) {
    console.log('\n### At rest')
    table(head(''), [
      row('processor, % of one core', (run) =>
        used(run, 'idle') ? rate(run) * 100 : NaN,
      ),
      row('memory after the first content, MB', (run) =>
        memoryAt(run, 'mounted'),
      ),
      row('memory at rest, MB', (run) => used(run, 'idle')?.memory),
      row('memory at the end, MB', (run) => memoryAt(run, 'end')),
    ])
  }
  const scrolls = costs.filter((name) => runs.some((run) => run[name]?.work))
  if (scrolls.length) {
    console.log('\n### Scrolling, ms')
    const part = (name, key, p) => (run) =>
      run[name] ? at(run[name][key].slice(5), p) : NaN
    table(
      head('test'),
      scrolls
        .flatMap((name) => [
          row(
            `**${name}**: work of the main thread, median`,
            part(name, 'work', 0.5),
          ),
          row(`${name}: work, 95 %`, part(name, 'work', 0.95)),
          row(`${name}: work, slowest`, part(name, 'work', 1)),
          row(
            `${name}: frame to frame, median`,
            part(name, 'intervals', 0.5),
          ).slice(0, names.length + 1),
          row(`${name}: late frames (over 25 ms), %`, (run) =>
            run[name]
              ? (100 *
                  run[name].intervals.slice(5).filter((time) => time > 25)
                    .length) /
                (run[name].intervals.length - 5)
              : NaN,
          ).slice(0, names.length + 1),
        ])
        .map((line) => [
          ...line,
          ...Array(head('').length - line.length).fill(''),
        ]),
    )
  }
  if (runs.some((run) => run.keys)) {
    console.log('\n### One key into a field with v-model, ms')
    table(head(''), [
      row('**work of the main thread**', (run) =>
        run.keys ? median(run.keys.map(total)) : NaN,
      ),
      ...PARTS.map((name) =>
        row(name, (run) =>
          run.keys ? median(run.keys.map((key) => key[name])) : NaN,
        ),
      ),
      row('with the drawing of Godot', (run) =>
        run.keys ? median(run.keys.map(blocked)) : NaN,
      ),
      row('from the key to the end of the frame on the main thread', (run) =>
        run.keys ? median(run.keys.map((key) => key.latency)) : NaN,
      ),
      // The end of the frame of Godot includes the swap of the buffers. Of the browsers, only Blink tells its presentation.
      row('keys with their picture 16 ms later or more, %', (run) => {
        const late = run.name.startsWith('godot')
          ? run.keys?.filter((key) => key.latency >= 16)
          : run.presented
        return late && run.keys ? (100 * late.length) / run.keys.length : NaN
      }).map((text, index) => (index > names.length ? '' : text)),
    ])
  }
}
