/*! godot-js-runtime:format=commonjs */
// The page of the comparison: stock Vue, one style sheet. Blink, WebKit and vue-godot run this same bundle.
import { type App, type Component, nextTick, shallowReactive } from 'vue'
// `vdom.ts` or `vapor.ts`: the build makes one bundle with each. Nothing else differs.
import { createPage } from 'race-app'
import List from '../../../../packages/dom/bench/page.vue'
import Virtual from '../../../../packages/dom/bench/phone.vue'
import {
  createRows,
  type PageState,
  type Row,
} from '../../../../packages/dom/bench/state'
import { browserHost, type RaceConfig, type RaceHost, type Step } from './host'
import Mixed from './Mixed.vue'

const globals = globalThis as { raceHost?: RaceHost; raceConfig?: RaceConfig }
const config =
  globals.raceConfig ??
  (JSON.parse(decodeURIComponent(location.search.slice(1))) as RaceConfig)
const host = globals.raceHost ?? browserHost(config.server)
const now = (): number => performance.now()
const wait = (time: number): Promise<void> =>
  new Promise((done) => setTimeout(done, time))

/** 40 cards of 25 elements, or 143 rows of 7. */
const COUNT = { list: 143, mixed: 40 }[config.page]
const page = { list: List, mixed: Mixed }[config.page] as Component

/** Milliseconds between two changes when the processor time is measured. */
const PACE = 50

type Times = {
  js: number
  layout: number
  paint: number
  draw: number
  /** In thousands. `native` is the part of the script in which the engine takes the changes. */
  instructions?: {
    js: number
    native: number
    layout: number
    paint: number
    draw: number
  }
}
type Samples = Record<string, Times[]>

const answer: Record<string, unknown> = {
  engine: host.engine,
  pid: host.pid,
  errors: [],
}
const call = (path: string): Promise<unknown> =>
  fetch(`${config.server}/api/${path}`)
/** The script reads the processor time and the memory of all processes of this engine. */
const usage = (label: string): Promise<unknown> =>
  call(`usage?label=${encodeURIComponent(label)}`)

/** Everything that was changed has a place when this returns. The same call for all engines. */
const settle = (): number =>
  document.documentElement.getBoundingClientRect().height

/**
 * One change and the picture after it.
 * `js` ends when Vue has written its changes to the document, `layout` when a position can be read.
 */
async function measure(change: () => void): Promise<Times> {
  const counted = host.instructions?.()
  const start = now()
  change()
  await nextTick()
  const written = now()
  const after = host.instructions?.()
  settle()
  const placed = now()
  const layout = (host.instructions?.().all ?? 0) - (after?.all ?? 0)
  const { paint, draw, instructions } = await host.frame()
  const times: Times = {
    js: written - start,
    layout: placed - written,
    paint,
    draw,
  }
  if (counted && after && instructions) {
    const native = after.native - counted.native
    const js = after.all - counted.all - native
    times.instructions = { js, native, layout, ...instructions }
  }
  return times
}

class Shown {
  readonly state: PageState
  private readonly target = document.createElement('div')
  private readonly app: App

  constructor(
    component: Component = page,
    rows: Row[] = createRows().slice(0, COUNT),
  ) {
    this.state = shallowReactive<PageState>({ open: true, chosen: -1, rows })
    this.app = createPage(component, { state: this.state })
  }
  mount(): void {
    document.body.append(this.target)
    this.app.mount(this.target)
  }
  unmount(): void {
    this.app.unmount()
    this.target.remove()
  }
}

const theme = (name: string): void =>
  document.documentElement.setAttribute('data-theme', name)
const renamed = (state: PageState, name: string): void => {
  state.rows = state.rows.map((row) =>
    row.id < 50 ? { ...row, title: `${name} ${row.id}` } : row,
  )
}
const reversed = (state: PageState): void => {
  state.rows = state.rows.slice().reverse()
}

/** Each step once, on a new page. */
async function round(
  samples: Samples,
  shown = new Shown(),
  mounted?: Times,
): Promise<void> {
  const { state } = shown
  const note = (name: string, times: Times): void => {
    ;(samples[name] ??= []).push(times)
  }
  note('mount', mounted ?? (await measure(() => shown.mount())))
  note('class', await measure(() => (state.chosen = COUNT >> 1)))
  note('theme', await measure(() => theme('dark')))
  note('texts', await measure(() => renamed(state, 'Changed')))
  note('reverse', await measure(() => reversed(state)))
  note('unmount', await measure(() => shown.unmount()))
  theme('light')
  settle()
  await host.frame()
}

/** The first time of each step in this process, then the same steps after they ran many times. */
async function steps(first: Shown, mounted: Times): Promise<void> {
  const [cold, warm, hot]: Samples[] = [{}, {}, {}]
  await round(cold, first, mounted)
  for (let index = 0; index < config.warm; index++) await round(warm)
  for (let index = 0; index < config.rounds; index++) await round(hot)
  Object.assign(answer, {
    cold,
    hot,
    warming: warm.mount?.map(
      ({ js, layout, paint, draw }) => js + layout + paint + draw,
    ),
  })
}

/** The processor time and the instructions of all threads and processes: the same steps at a fixed pace, so that the rest is idle time. */
async function cost(): Promise<void> {
  const paced = async (
    name: string,
    count: number,
    change: (index: number) => void,
  ): Promise<void> => {
    for (let index = 0; index < 4; index++) change(index)
    await host.frame()
    await usage(`${name}:start`)
    const start = now()
    for (let index = 0; index < count; index++) {
      const rest = start + index * PACE - now()
      if (rest > 0) await wait(rest)
      change(index)
      await nextTick()
      await host.frame()
    }
    await usage(`${name}:end:${count}`)
  }
  let shown = new Shown()
  shown.mount()
  await wait(500)
  const { state } = shown
  await paced('class', 40, (index) => (state.chosen = (index * 7) % COUNT))
  await paced('theme', 30, (index) => theme(index % 2 ? 'light' : 'dark'))
  await paced('texts', 40, (index) => renamed(state, `Changed ${index}`))
  await paced('reverse', 30, () => reversed(state))
  shown.unmount()
  let there = false
  await paced('mount and unmount', 40, () => {
    if (there) shown.unmount()
    else (shown = new Shown()).mount()
    there = !there
  })
  if (there) shown.unmount()
  theme('light')
}

async function idle(): Promise<void> {
  const shown = new Shown()
  shown.mount()
  await wait(1500)
  await usage('idle:start')
  await wait(config.idleSeconds * 1000)
  await usage('idle:end:1')
  shown.unmount()
}

const manyRows = (): Row[] =>
  Array.from({ length: 4 }, createRows)
    .flat()
    .map((row, id) => ({ ...row, id, title: `Conversation number ${id + 1}` }))

/** Types into a field with `v-model` that filters the list. */
async function type(): Promise<void> {
  const target = document.createElement('div')
  document.body.append(target)
  const app = createPage(Virtual as Component, { rows: manyRows() })
  const shown = app.mount(target) as unknown as { text: string }
  const field = target.querySelector('[data-field]') as HTMLInputElement
  field.focus()
  await wait(500)
  const keys: (Times & { latency: number })[] = []
  let [seen, sent] = [0, 0]
  let arrived: (() => void) | null = null
  const onKey = (event: KeyboardEvent): void => {
    seen = now()
    // Browsers tell when the system gave them the key. The DOM of Godot writes a date here.
    sent =
      event.timeStamp > 0 && event.timeStamp <= seen ? event.timeStamp : seen
  }
  const onInput = async (): Promise<void> => {
    await nextTick()
    const written = now()
    settle()
    const placed = now()
    const work = await host.frame()
    keys.push({
      js: written - seen,
      layout: placed - written,
      ...work,
      latency: now() - sent,
    })
    arrived?.()
  }
  addEventListener('keydown', onKey, { capture: true })
  // Browsers also tell when the picture after a key was presented, in steps of 8 ms and only from 16 ms on.
  const presented: number[] = []
  const told =
    !host.pid && PerformanceObserver.supportedEntryTypes.includes('event')
  const observer = !told
    ? null
    : new PerformanceObserver((list) => {
        for (const entry of list.getEntries())
          if (entry.name === 'keydown') presented.push(entry.duration)
      })
  observer?.observe({
    type: 'event',
    durationThreshold: 16,
  } as PerformanceObserverInit)
  field.addEventListener('input', onInput)
  const text = 'Conversation number 12'
  await usage('type:start')
  for (const character of text) {
    const answered = new Promise<void>((done) => (arrived = done))
    await host.key(character)
    await Promise.race([
      answered,
      wait(3000).then(() => {
        throw new Error(`No answer to the key ${character}`)
      }),
    ])
    // Keys at all places between two frames.
    await wait(40 + Math.random() * 17)
  }
  await usage(`type:end:${text.length}`)
  removeEventListener('keydown', onKey, { capture: true })
  if (shown.text !== text) throw new Error(`The text arrived as ${shown.text}`)
  answer.keys = keys
  observer?.disconnect()
  if (told) answer.presented = presented
  app.unmount()
  target.remove()
}

/** The time of the page and of the script at one moment: the closest of some answers. */
function compareClocks(clock: () => number): {
  page: number
  script: number
  error: number
} {
  const answers = Array.from({ length: 50 }, () => {
    const start = now()
    const script = clock()
    const end = now()
    return { page: (start + end) / 2, script, error: (end - start) / 2 }
  })
  return answers.reduce((best, next) => (next.error < best.error ? next : best))
}

/** Milliseconds from one frame to the next, the median of some. */
async function interval(): Promise<number> {
  const times: number[] = []
  while (times.length < 40)
    times.push(
      await new Promise((done) => requestAnimationFrame(() => done(now()))),
    )
  const gaps = times.slice(1).map((time, index) => time - times[index])
  return gaps.sort((a, b) => a - b)[gaps.length >> 1]
}

/** From a key to the picture with the change. The script knows the times of both, the page those between them. */
async function latency(): Promise<void> {
  const button = document.createElement('button')
  button.style.cssText = 'position:fixed;right:0;bottom:0;width:8px;height:8px'
  const square = document.createElement('div')
  // A layer of its own, so that the host of WebKit finds its colour among the layers.
  square.style.cssText =
    'position:fixed;left:0;top:0;width:32px;height:32px;background:#f00;will-change:transform'
  document.body.append(button)
  const label = square.cloneNode() as HTMLElement
  if (config.square) document.body.append(square)
  if (config.label) document.body.append(label)
  let shown = new Shown()
  // One round of these ends as it began.
  const steps: Record<string, () => void> = {
    mount: () => (shown = new Shown()).mount(),
    // The second row. The one in the middle, which `round` takes, is outside the window: Blink then makes no picture.
    class: () => (shown.state.chosen = 1),
    unmount: () => shown.unmount(),
  }
  for (let index = 0; index < config.warm; index++) {
    for (const change of Object.values(steps)) {
      change()
      await nextTick()
      await host.frame()
    }
  }
  button.focus()
  answer.interval = await interval()
  const samples: {
    step: string
    seen: number
    done: number
    colour?: string
  }[] = []
  const pressed = (step: string, change: () => void): Promise<void> =>
    new Promise((next, fail) => {
      const late = setTimeout(
        () => fail(new Error(`No picture of ${step}`)),
        5000 + (config.rest ?? 0),
      )
      const onKey = (): void => {
        const seen = now()
        host.mark?.(`race-seen-${samples.length}`)
        while (now() - seen < (config.waste ?? 0));
        change()
        if (config.square)
          square.style.background = samples.length % 2 ? '#f00' : '#00f'
        if (config.label) label.textContent = String(10 + samples.length)
        void host.shown().then(() => {
          const done = now()
          samples.push({
            step,
            seen,
            done,
            ...(config.square && { colour: host.colour?.(16, 16) }),
          })
          clearTimeout(late)
          next()
        })
      }
      addEventListener('keydown', onKey, { capture: true, once: true })
      // The script answers at once and presses the key later.
      call('press').catch(fail)
    })
  if (host.clock) answer.clocks = [compareClocks(host.clock)]
  await call('times?part=start')
  for (let index = 0; index < config.rounds; index++)
    for (const [step, change] of Object.entries(steps))
      await pressed(step, change)
  await wait(300)
  await call('times?part=end')
  answer.latency = samples
  button.remove()
  square.remove()
  label.remove()
}

/** One step again and again, while the script takes samples of the process. */
async function profile(): Promise<void> {
  let shown = new Shown()
  shown.mount()
  await wait(500)
  const { state } = shown
  const changes: Record<Step, (index: number) => void> = {
    class: (index) => (state.chosen = (index * 7) % COUNT),
    theme: (index) => theme(index % 2 ? 'light' : 'dark'),
    texts: (index) => renamed(state, `Changed ${index}`),
    reverse: () => reversed(state),
    mount: (index) => {
      if (index % 2) (shown = new Shown()).mount()
      else shown.unmount()
    },
    idle: () => {},
  }
  let over = false
  void call('profile').finally(() => (over = true))
  let index = 0
  for (; !over || index % 2; index++) {
    changes[config.step!](index)
    await nextTick()
    await host.frame()
  }
  answer.repeated = index
  shown.unmount()
}

async function run(): Promise<void> {
  const evaluated = Date.now()
  // The page has no text yet, so a browser would not load the font by itself. Then all engines show the same picture.
  if (document.fonts)
    await Promise.all(
      [400, 700].map((weight) =>
        document.fonts.load(`${weight} 16px 'Inter Variable'`),
      ),
    )
  const fonts = Date.now()
  const first = new Shown()
  const mounted = await measure(() => first.mount())
  answer.start = {
    evaluated,
    fonts,
    shown: Date.now(),
    viewport: [innerWidth, innerHeight, devicePixelRatio],
    elements: document.querySelectorAll('body *').length,
  }
  ;(globalThis as { raceShown?: () => void }).raceShown?.()
  await call(`hello?pid=${host.pid ?? 0}`)
  await wait(500)
  await usage('mounted')
  if (config.phases.includes('steps')) await steps(first, mounted)
  else first.unmount()
  const phases = { cost, idle, type, latency, profile }
  for (const [name, phase] of Object.entries(phases)) {
    if (!config.phases.includes(name as keyof typeof phases)) continue
    // One test that fails must not take the others away.
    try {
      await phase()
    } catch (error) {
      ;(answer.errors as string[]).push(`${name}: ${String(error)}`)
    }
    await wait(300)
  }
  await usage('end')
  answer.renderer = host.renderer()
}

run()
  .catch((error: Error) =>
    (answer.errors as string[]).push(`${error.message}\n${error.stack}`),
  )
  .then(() =>
    fetch(`${config.server}/api/result?run=${config.run}`, {
      method: 'POST',
      body: JSON.stringify(answer),
    }),
  )
  .catch((error: Error) => console.error(`[race] ${error.message}`))
