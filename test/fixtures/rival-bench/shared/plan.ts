// What the pages of NSH and PocketJS do, step by step. It imports nothing of a framework: each page gives it four
// functions and waits as long as it says.
//
// The steps, their numbers and their pace are those of `test/fixtures/webview-race/page/main.ts`. That page runs only
// where there is a DOM, so its driver cannot be used here.
// `scripts/bench-rivals-build.mjs` puts `packages/dom/bench/rows.ts` and `case.ts` beside this file.
import { SHORT } from './case'
import { createRows, type Row, ROWS } from './rows'

export type Theme = 'light' | 'dark'

/** One page. Each call is one change, and the framework may delay it to its next turn. */
export interface RivalPage {
  /** Makes all rows, or takes them away. */
  open(there: boolean): void
  /** The row that gets the class. */
  choose(id: number): void
  theme(name: Theme): void
  change(rows: (before: Row[]) => Row[]): void
}

/** Milliseconds between two changes. */
const PACE = 50
/** Long enough for all work of the last change to end, and for the script outside to read the counters. */
const CALM = 250
// The short plan is for the few minutes in which somebody lends the lit screen. It has only what a dark one changes.
const [WARM, HOT, IDLE] = SHORT ? [2, 5, 3000] : [20, 30, 5000]

/** `scripts/bench-rivals.mjs` looks for this word in what the process writes. */
const mark = (text: string): void => console.log(`@race ${text}`)

const renamed =
  (name: string) =>
  (rows: Row[]): Row[] =>
    rows.map((row) =>
      row.id < 50 ? { ...row, title: `${name} ${row.id}` } : row,
    )
const reversed = (rows: Row[]): Row[] => rows.slice().reverse()

/** Each value is a time to wait, in milliseconds. The page is open when it starts. */
export function* plan(page: RivalPage): Generator<number, void> {
  /** The state of a new page. Nothing is open, so nothing is drawn for it. */
  const reset = (): void => {
    page.change(createRows)
    page.choose(-1)
  }

  function* round(kind: string): Generator<number, void> {
    const steps: [string, () => void][] = [
      ['mount', () => page.open(true)],
      ['class', () => page.choose(ROWS >> 1)],
      ['theme', () => page.theme('dark')],
      ['texts', () => page.change(renamed('Changed'))],
      ['reverse', () => page.change(reversed)],
      ['unmount', () => page.open(false)],
    ]
    // The first page is there already: the start of the process has its own number.
    for (const [name, step] of kind === 'cold' ? steps.slice(1) : steps) {
      mark(`step ${kind} ${name}`)
      step()
      yield PACE
    }
    mark('between')
    page.theme('light')
    reset()
    yield PACE
  }

  function* paced(
    name: string,
    count: number,
    change: (index: number) => void,
  ): Generator<number, void> {
    for (let index = 0; index < 4; index++) {
      change(index)
      yield PACE
    }
    yield CALM
    mark(`use ${name}:start`)
    yield CALM
    for (let index = 0; index < count; index++) {
      change(index)
      yield PACE
    }
    mark(`use ${name}:end:${count}`)
    yield CALM
  }

  mark('begin')
  yield 500
  mark('use mounted')
  yield CALM

  yield* round('cold')
  for (let index = 0; index < WARM; index++) yield* round('warm')
  for (let index = 0; index < HOT; index++) yield* round('hot')

  page.open(true)
  yield 500
  yield* paced('class', 40, (index) => page.choose((index * 7) % ROWS))
  if (!SHORT) {
    yield* paced('theme', 30, (index) =>
      page.theme(index % 2 ? 'light' : 'dark'),
    )
    yield* paced('texts', 40, (index) =>
      page.change(renamed(`Changed ${index}`)),
    )
  }
  yield* paced('reverse', 30, () => page.change(reversed))
  page.open(false)
  yield PACE
  if (!SHORT) {
    let there = false
    yield* paced('mount and unmount', 40, () => {
      if (!there) reset()
      there = !there
      page.open(there)
    })
  }

  reset()
  page.open(true)
  yield 1500
  mark('use idle:start')
  yield IDLE
  mark('use idle:end:1')
  yield CALM
  mark('use end')
  yield CALM
  mark('over')
}
