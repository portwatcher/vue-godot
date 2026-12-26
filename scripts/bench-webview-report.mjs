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
export const cell = (values) => {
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
export const table = (head, rows) =>
  console.log(
    `\n| ${head.join(' | ')} |\n|${head.map(() => '---').join('|')}|\n${rows.map((row) => `| ${row.join(' | ')} |`).join('\n')}`,
  )
/** Above 1, vue-godot is faster. Ranges that touch say nothing, and neither do fewer than three processes. */
export function verdict(ours, theirs) {
  const [a, b] = [ours, theirs].map((values) => values.filter(Number.isFinite))
  // After the idle time is taken away, a very small value can fall below zero. It has no ratio.
  if (!a.length || !b.length || Math.min(...a, ...b) <= 0) return '–'
  const ratio = median(b) / median(a)
  if (Math.min(a.length, b.length) < 3) return `${digits(ratio)}x`
  const clear =
    Math.max(...a) < Math.min(...b) || Math.max(...b) < Math.min(...a)
  return `${digits(ratio)}x${clear ? (ratio > 1 ? ' win' : ' lose') : ' even'}`
}

/** What all processes used between two readings. */
function spentBetween(start, end, key) {
  const before = new Map(
    start.processes.map((process) => [process.pid, process[key]]),
  )
  return end.processes.reduce(
    (sum, process) => sum + process[key] - (before.get(process.pid) ?? 0),
    0,
  )
}

/**
 * The clock of the cores that did the work, in GHz, and the part of the time on fast cores. macOS changes both from one
 * minute to the next, and the same work then takes up to twice as long, in every engine.
 */
export function clockOf({ usage: { mounted, end } }) {
  const [time, fast, cycles] = ['cpuMs', 'fastMs', 'cycles'].map((key) =>
    spentBetween(mounted, end, key),
  )
  return { clock: cycles / time / 1e6, fast: fast / time }
}

/** Processor time, instructions and memory between two labels, summed over all processes. */
export function used({ usage }, name) {
  const start = usage?.[`${name}:start`]
  const [label, end] =
    Object.entries(usage ?? {}).find(([key]) =>
      key.startsWith(`${name}:end:`),
    ) ?? []
  if (!start || !end) return null
  const spent = (key) => spentBetween(start, end, key)
  return {
    count: Number(label.split(':').at(-1)),
    wall: end.time - start.time,
    cpu: spent('cpuMs'),
    // Only macOS tells them. They hardly depend on the load of the computer.
    instructions: spent('instructions') / 1e6,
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

/** `godot` against the browsers with the same Vue, then `godot-vapor` against all of them. */
export function printReport(all) {
  const without = (names) => all.filter(({ name }) => !names(name))
  const vapor = (name) => name.endsWith('-vapor')
  if (!all.some(({ name }) => vapor(name))) return print(all, 'godot')
  if (all.some(({ name }) => !vapor(name))) print(without(vapor), 'godot')
  console.log('\n## vue-godot with Vapor')
  print(
    without((name) => name === 'godot'),
    'godot-vapor',
  )
}

function print(all, ours) {
  const runs = all.filter((run) => run.start)
  const failed = all.filter((run) => run.errors?.length)
  const names = [...new Set(runs.map((run) => run.name))]
  const others = names.filter((name) => name !== ours)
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
      ...(names.includes(ours)
        ? others.map((name) => verdict(values[ours], values[name]))
        : []),
    ]
  }
  const head = (first) => [
    first,
    ...names,
    ...(names.includes(ours) ? others.map((name) => `against ${name}`) : []),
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

  // Only the app on the Mac can count them. The names of the parts are those of the times.
  for (const page of pages) {
    const some = of(ours, page).filter(
      (run) => run.hot?.mount?.[0].instructions,
    )
    if (!some.length) continue
    const parts = ['js', 'native', 'layout', 'paint', 'draw']
    console.log(
      `\n### ${page}, hot: where the instructions of the main thread of ${ours} go, million`,
    )
    table(
      [
        'step',
        'Vue and the DOM',
        'the call with the changes',
        'styles, layout and text',
        'paint',
        'drawing',
        'all',
      ],
      Object.keys(some[0].hot).map((step) => {
        const each = (value) =>
          cell(
            some.map(
              (run) =>
                median(
                  run.hot[step].map(({ instructions }) => value(instructions)),
                ) / 1000,
            ),
          )
        return [
          step,
          ...parts.map((part) => each((counted) => counted[part])),
          each((counted) =>
            parts.reduce((sum, part) => sum + counted[part], 0),
          ),
        ]
      }),
    )
  }

  const costs = [
    'mount and unmount',
    'class',
    'theme',
    'texts',
    'reverse',
    'type',
  ]
  /** What the engine uses in a millisecond of rest. */
  const rate = (run, key = 'cpu') => {
    const idle = used(run, 'idle')
    return idle ? idle[key] / idle.wall : NaN
  }
  const restOf = (name, key) =>
    median(
      of(name)
        .map((run) => rate(run, key))
        .filter(Number.isFinite),
    ) || 0
  const units = {
    instructions: 'million instructions',
    cpu: 'processor time, ms',
  }
  for (const page of pages) {
    const done = costs.filter((name) =>
      runs.some((run) => run.page === page && used(run, name)),
    )
    for (const [key, unit] of Object.entries(units)) {
      if (!done.some((name) => runs.some((run) => used(run, name)?.[key] > 0)))
        continue
      const rows = (rest) =>
        done.map((name) =>
          row(
            name,
            (run) => {
              const use = used(run, name)
              return use
                ? (use[key] - rest(run.name, key) * use.wall) / use.count
                : NaN
            },
            page,
          ),
        )
      console.log(
        `\n### ${page}: ${unit} of all threads and processes for one change`,
      )
      table(
        head('with the frames between the changes'),
        rows(() => 0),
      )
      if (runs.some((run) => used(run, 'idle')))
        table(head('without what the engine uses at rest'), rows(restOf))
    }
  }
  if (runs.some((run) => used(run, 'idle'))) {
    console.log('\n### At rest')
    table(head(''), [
      row('processor, % of one core', (run) => rate(run) * 100),
      row(
        'million instructions in a second',
        (run) => rate(run, 'instructions') * 1000,
      ),
      row('memory after the first content, MB', (run) =>
        memoryAt(run, 'mounted'),
      ),
      row('memory at rest, MB', (run) => used(run, 'idle')?.memory),
      row('memory at the end, MB', (run) => memoryAt(run, 'end')),
    ])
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
