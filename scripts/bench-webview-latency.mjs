// From a key to the picture that shows its change: what each engine says about the four moments of one change.
//
//   A  the key goes to the process of the app      B  the handler of the page runs, before the change
//   C  the main thread has finished the picture    D  the graphics processor has finished it, so it can be shown
//
// B and C come from the page, with the same code everywhere. A and D come from outside: `quiet.m` for Godot, the host of
// `WKWebView` for WebKit, and the records that Blink keeps of itself. All times are milliseconds of one clock, the one that
// macOS calls CLOCK_UPTIME_RAW. `docs/performance.md` says what each time means.
import fs from 'node:fs'
import {
  at,
  cell,
  clockOf,
  median,
  table,
  verdict,
} from './bench-webview-report.mjs'

/** Added to the time between two keys: a part of a frame, so that keys arrive at any moment of it. */
const FRAME = 1000 / 60

/**
 * Parts of a frame that cover it evenly, however many are used. An engine that takes keys once in a frame lets them wait
 * for up to a whole one, and with parts by chance the median of 60 changes is wrong by 1 ms from that alone.
 */
export function* phases(first = Math.random()) {
  for (let part = first; ; part = (part + (Math.sqrt(5) - 1) / 2) % 1)
    yield part
}

/** What the runner of an engine needs for the keys. `send(text)` presses one that counts, at least `rest` ms after the last change. */
export function presser(send, rest) {
  const parts = phases()
  return () => {
    setTimeout(() => void send('a'), rest + parts.next().value * FRAME)
  }
}

/** The parts of each change, from the moments of the page and those from outside. */
export function join(samples, outside, toOutside) {
  if (samples.length !== outside.length)
    throw new Error(`${samples.length} changes, but ${outside.length} keys`)
  return samples.map(({ step, seen, done }, index) => {
    const [a, d, shown] = outside[index]
    const [b, c] = [toOutside(seen), shown ?? toOutside(done)]
    if (!(a <= b && b <= c && a < d))
      throw new Error(
        `Key ${index} (${step}) has moments in a wrong order: ${[a, b, c, d]}`,
      )
    return { step, wait: b - a, main: c - b, picture: d - c, total: d - a }
  })
}

/** What `times.m` wrote, in milliseconds: lists of pairs for each kind. */
export function readTimes(file) {
  const times = { key: [], swap: [], part: [] }
  if (!fs.existsSync(file)) return times
  for (const line of fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)) {
    const [kind, ...pair] = line.split(' ')
    times[kind].push(pair.map((time) => time / 1e6))
  }
  return times
}

/** Godot: the times of `quiet.m`. */
export function timesOfGodot(
  { key, swap, part },
  { latency, clocks: [clock] },
) {
  // The page has the clock without its highest bits.
  const turn = 2 ** 31 / 1000
  const high = Math.round((key[0][0] - clock.script) / turn) * turn
  const toOutside = (time) => time - clock.page + clock.script + high
  const outside = key.map(([sent], index) => {
    const [seen, done] = [latency[index].seen, latency[index].done].map(
      toOutside,
    )
    const own = part.filter(([given]) => given >= seen && given <= done)
    // The page hears of the picture only after Godot has waited for the graphics processor.
    const [, shown] = swap.find(([start]) => start >= seen) ?? []
    return [sent, Math.max(...own.map(([, finished]) => finished)), shown]
  })
  return {
    changes: join(latency, outside, toOutside),
    error: clock.error,
    colours: latency.map(({ colour }) => colour),
  }
}

/** WebKit: the host wrote the keys and compared the clocks. */
export function timesOfWebKit(
  { times: { keys, colours }, clock },
  { latency },
) {
  const best = clock.reduce((a, b) => (a.error < b.error ? a : b))
  const drift = Math.abs(
    clock[0].script - clock[0].page - (clock.at(-1).script - clock.at(-1).page),
  )
  return {
    changes: join(latency, keys, (time) => time - best.page + best.script),
    error: best.error,
    drift,
    colours,
  }
}

/** Which processor drew. A picture from a renderer in software says nothing about a real one. */
function drawnBy({ gpu, featureStatus = gpu.featureStatus }) {
  const name = gpu.auxAttributes?.glRenderer ?? gpu.devices[0]?.deviceString
  const { gpu_compositing: joined, rasterization: painted } = featureStatus
  if (
    joined !== 'enabled' ||
    painted !== 'enabled' ||
    /swiftshader|llvmpipe|software/i.test(name)
  )
    throw new Error(`Blink draws in software: ${name}, ${joined}, ${painted}`)
  return `${name}; compositing ${joined}, painting ${painted}`
}

/** The colour of the square in each picture. The page itself can read them. */
const coloursOf = (page, pictures) =>
  page.evaluate(async (pictures) => {
    const colours = []
    for (const picture of pictures) {
      const image = new Image()
      image.src = `data:image/jpeg;base64,${picture}`
      await image.decode()
      const canvas = Object.assign(document.createElement('canvas'), {
        width: image.width,
        height: image.height,
      })
      const context = canvas.getContext('2d')
      context.drawImage(image, 0, 0)
      const middle = (16 * image.width) / innerWidth
      const [red, green, blue] = context.getImageData(middle, middle, 1, 1).data
      colours.push(
        `#${[red, green, blue].map((part) => part.toString(16).padStart(2, '0')).join('')}`,
      )
    }
    return colours
  }, pictures)

/** Pairs of the start and the end of each record with this name. Blink uses the numbers of finished ones again. */
function* spans(events, name) {
  const open = new Map()
  for (const event of events) {
    if (event.name !== name) continue
    const id = JSON.stringify([event.pid, event.id2 ?? event.id])
    if (event.ph === 'b') open.set(id, event)
    else if (event.ph === 'e' && open.has(id)) {
      const start = open.get(id)
      open.delete(id)
      yield {
        start: start.ts / 1000,
        end: event.ts / 1000,
        about: { ...start.args.event_latency, ...event.args.event_latency },
      }
    }
  }
}

/** Blink: its own records, taken over the protocol of the developer tools, and the times of `times.m`. */
export async function blinkRecords(browser, page, { records, square }) {
  const drawn = drawnBy(await browser.send('SystemInfo.getInfo'))
  // Only the session of a page gets its pictures.
  const session = square ? await page.context().newCDPSession(page) : browser
  const events = []
  session.on('Tracing.dataCollected', ({ value }) => events.push(...value))
  return {
    start: () =>
      records &&
      session.send('Tracing.start', {
        transferMode: 'ReportEvents',
        traceConfig: {
          recordMode: 'recordAsMuchAsPossible',
          includedCategories: [
            'input',
            'blink.user_timing',
            ...(square ? ['disabled-by-default-devtools.screenshot'] : []),
          ],
          excludedCategories: ['*'],
        },
      }),
    end: async () => {
      if (!records) return
      const over = new Promise((done) =>
        session.once('Tracing.tracingComplete', done),
      )
      await session.send('Tracing.end')
      await over
    },
    read: async ({ part }, { latency }) => {
      const byTime = events.sort((a, b) => a.ts - b.ts)
      const mark = byTime.find((event) => event.name === 'race-seen-0')
      const toOutside = (time) =>
        time - mark.args.data.startTime + mark.ts / 1000
      // A key with a letter is also written as `KEY_PRESSED`. Its record ends when the picture that it caused is handed over.
      const keys = [...spans(byTime, 'EventLatency')]
        .filter(({ about }) => about.event_type === 'KEY_PRESSED')
        .sort((a, b) => a.start - b.start)
      const outside = keys.map(({ start, end }) => {
        const own = part.filter(([given]) => given >= start && given <= end)
        // A page without anything on it needs no work of the graphics processor.
        return [start, Math.max(end, ...own.map(([, finished]) => finished))]
      })
      const pictures = byTime
        .filter(({ name }) => name === 'Screenshot')
        .map(({ args }) => args.snapshot)
      return {
        drawn,
        changes: join(latency, outside, toOutside),
        // The first one is from before the first key.
        colours: square && (await coloursOf(page, pictures.slice(1))),
      }
    },
  }
}

/** The square is blue after the first key, red after the second, and so on. */
function checkColours(colours, keys) {
  if (colours.length !== keys)
    throw new Error(`${colours.length} pictures after ${keys} keys`)
  colours.forEach((colour, index) => {
    const [red, blue] = [1, 5].map((at) =>
      Number.parseInt(colour.slice(at, at + 2), 16),
    )
    if (index % 2 ? red < 200 || blue > 60 : blue < 200 || red > 60)
      throw new Error(
        `The picture after key ${index} shows ${colour || 'no square'}`,
      )
  })
}

/** All times of one run. `main` stays the time of the page alone when the records are off. */
export async function readLatency(
  engine,
  result,
  { records, square, anyRate },
) {
  // Another rate changes how long a key waits.
  if (!anyRate && Math.abs(result.interval - 1000 / 60) > 0.5)
    throw new Error(
      `A frame each ${result.interval.toFixed(2)} ms, not 60 in a second`,
    )
  if (!records) return {}
  const { colours, ...times } = await engine.latency(result)
  if (square) checkColours(colours, result.latency.length)
  return { ...times, checked: square ? result.latency.length : 0 }
}

/** The tables. Each process gives one value for each cell. */
export function printLatency(all) {
  for (const run of all.filter((run) => run.errors.length))
    console.log(
      `ERROR in ${run.name} ${run.page} ${run.round}: ${run.errors.join('; ')}`,
    )
  const runs = all.filter((run) => !run.errors.length)
  const names = [...new Set(runs.map((run) => run.name))]
  for (const name of names) {
    const own = runs.filter((run) => run.name === name)
    const about = [...new Set(own.map((run) => run.drawn ?? run.renderer))]
    console.log(
      `${name}: ${own.length} processes, ${about.join(' and ')}; a frame each ${cell(own.map((run) => run.interval))} ms`,
    )
    const clocks = own.map(clockOf)
    console.log(
      `  ${cell(clocks.map(({ clock }) => clock))} GHz, ${cell(clocks.map(({ fast }) => fast * 100))} % of the time on fast cores`,
    )
  }
  // WebKit tells when it hands the picture over, and does not wait for the graphics processor. That is an earlier moment.
  const early = (name) => name.startsWith('webkit')
  for (const page of new Set(runs.map((run) => run.page))) {
    const here = runs.filter((run) => run.page === page)
    printPage(
      `${page}, ms`,
      here,
      names.filter((name) => !early(name)),
    )
    printPage(
      `${page}, ms, to the moment when WebKit hands the picture over`,
      here,
      names.filter(early),
    )
  }
}

function printPage(title, runs, names) {
  if (!names.length) return
  const rows = []
  const row = (step, label, read, compare = false) => {
    const cells = names.map((name) =>
      runs
        .filter((run) => run.name === name)
        .map((run) =>
          read(run, (list) => list.filter((change) => change.step === step)),
        ),
    )
    const [ours, ...others] = cells
    const verdicts = compare
      ? others.map(
          (theirs, index) => `${names[index + 1]} ${verdict(ours, theirs)}`,
        )
      : []
    rows.push([step, label, ...cells.map(cell), verdicts.join(', ')])
  }
  const part = (key, share) => (run, of) =>
    run.changes
      ? at(
          of(run.changes).map((change) => change[key]),
          share,
        )
      : Number.NaN
  for (const step of new Set(
    runs.flatMap((run) => run.latency.map((change) => change.step)),
  )) {
    if (runs.some((run) => run.changes)) {
      row(step, '**key to picture**', part('total', 0.5), true)
      row(step, 'the same, 95 %', part('total', 0.95), true)
      row(step, 'key to handler', part('wait', 0.5))
      row(step, 'handler to the end of the main thread', part('main', 0.5))
      row(step, 'from there to the picture', part('picture', 0.5))
    }
    row(step, 'handler to the end, as the page sees it', (run, of) =>
      median(of(run.latency).map(({ seen, done }) => done - seen)),
    )
  }
  console.log(`\n### ${title}`)
  table(['', '', ...names, names.length > 1 ? `${names[0]} against` : ''], rows)
}
