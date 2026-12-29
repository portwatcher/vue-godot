// `packages/dom/bench/page.vue` with React Native, and the steps of `test/fixtures/webview-race/page/main.ts`.
//
// All 143 rows exist, as in the other engines: the list is a plain view that cuts what does not fit.
import {
  createContext,
  memo,
  useContext,
  useLayoutEffect,
  useState,
} from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { type Mode, Scroll } from './Scroll'
import { createRows, type Row, ROWS } from './shared/rows'
import race from './specs/NativeRace'

interface Config {
  server: string
  run: string
  phases: string[]
  warm: number
  rounds: number
  idleSeconds: number
  /** `Open` as a `Pressable` with a text in it. Without it, it is a text with `onPress`, which is less work. */
  pressable?: boolean
}
interface State {
  open: boolean
  chosen: number
  theme: 'light' | 'dark'
  rows: Row[]
}

const fresh = (): State => ({
  open: true,
  chosen: -1,
  theme: 'light',
  rows: createRows(),
})

/** The colors of `nsh/theme.json`. */
const createTheme = (
  base: string,
  soft: string,
  line: string,
  content: string,
  primary: string,
  onPrimary: string,
) =>
  StyleSheet.create({
    page: { flex: 1, overflow: 'hidden', backgroundColor: base },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: 16,
      paddingVertical: 12,
      borderRadius: 8,
      borderBottomWidth: 1,
      borderBottomColor: line,
    },
    chosen: { opacity: 0.6 },
    avatar: {
      width: 40,
      height: 40,
      flexShrink: 0,
      borderRadius: 8,
      backgroundColor: `${primary}33`,
    },
    texts: { flex: 1, minWidth: 0 },
    title: {
      fontFamily: 'Inter-SemiBold',
      fontSize: 14,
      lineHeight: 20,
      color: content,
      includeFontPadding: false,
    },
    text: {
      fontFamily: 'Inter-Regular',
      fontSize: 12,
      lineHeight: 16,
      color: `${content}99`,
      includeFontPadding: false,
    },
    badge: {
      fontFamily: 'Inter-Regular',
      fontSize: 12,
      lineHeight: 18,
      paddingHorizontal: 10,
      paddingVertical: 1,
      borderRadius: 8,
      overflow: 'hidden',
      includeFontPadding: false,
      color: content,
      backgroundColor: soft,
    },
    badgePrimary: { color: onPrimary, backgroundColor: primary },
    button: { paddingHorizontal: 9, paddingVertical: 3.75, borderRadius: 4 },
    label: {
      fontFamily: 'Inter-SemiBold',
      fontSize: 11,
      lineHeight: 16.5,
      color: content,
      includeFontPadding: false,
    },
    // daisyUI draws this second line with `::after`.
    after: {
      position: 'absolute',
      left: 8,
      right: 8,
      bottom: 0,
      height: 1,
      backgroundColor: `${content}0d`,
    },
  })
const themes = {
  light: createTheme(
    '#ffffff',
    '#f8f8f8',
    '#eeeeee',
    '#18181b',
    '#422ad5',
    '#e0e7ff',
  ),
  dark: createTheme(
    '#1d232a',
    '#191e24',
    '#15191e',
    '#ecf9ff',
    '#605dff',
    '#edf1fe',
  ),
}
const Theme = createContext(themes.light)
const Buttons = createContext(false)

/** With `memo`, so that a change of one row renders one row. */
const Entry = memo(function Entry({
  row,
  chosen,
  choose,
}: {
  row: Row
  chosen: boolean
  choose: (id: number) => void
}) {
  const styles = useContext(Theme)
  const pressable = useContext(Buttons)
  const press = () => choose(row.id)
  return (
    <View style={chosen ? [styles.row, styles.chosen] : styles.row}>
      <View style={styles.avatar} />
      <View style={styles.texts}>
        <Text numberOfLines={1} style={styles.title}>
          {row.title}
        </Text>
        <Text numberOfLines={1} style={styles.text}>
          {row.text}
        </Text>
      </View>
      <Text
        style={row.id % 3 ? styles.badge : [styles.badge, styles.badgePrimary]}
      >{`${row.minutes} min`}</Text>
      {pressable ? (
        <Pressable style={styles.button} onPress={press}>
          <Text style={styles.label}>Open</Text>
        </Pressable>
      ) : (
        <Text style={[styles.button, styles.label]} onPress={press}>
          Open
        </Text>
      )}
      <View style={styles.after} />
    </View>
  )
})

let update: (change: (state: State) => Partial<State>) => void
let committed: (() => void) | null = null
const choose = (id: number): void => update(() => ({ chosen: id }))
let begun = false

/** The page of a run: the list with its steps, or a list for a finger. */
export function App({ config }: { config: string }) {
  const options = JSON.parse(config) as Config & {
    scroll?: Mode
    pictures: string
  }
  return options.scroll ? (
    <Scroll mode={options.scroll} pictures={options.pictures} />
  ) : (
    <Page options={options} />
  )
}

function Page({ options }: { options: Config }) {
  const [state, setState] = useState(fresh)
  useLayoutEffect(() => {
    update = (change) =>
      setState((before) => ({ ...before, ...change(before) }))
    if (begun) committed?.()
    else {
      begun = true
      void start(options)
    }
  })
  const styles = themes[state.theme]
  return (
    <Theme.Provider value={styles}>
      <Buttons.Provider value={!!options.pressable}>
        <View style={styles.page}>
          {state.open && (
            <View>
              {state.rows.map((row) => (
                <Entry
                  key={row.id}
                  row={row}
                  chosen={row.id === state.chosen}
                  choose={choose}
                />
              ))}
            </View>
          )}
        </View>
      </Buttons.Provider>
    </Theme.Provider>
  )
}

// ---- The steps ----

const PACE = 50
const wait = (time: number): Promise<void> =>
  new Promise((done) => setTimeout(done, time))
type Change = Partial<State> | ((state: State) => Partial<State>)

/** One change and the picture after it. `script` ends when React has given it to the core, with the layout. */
async function apply(change: Change): Promise<number> {
  const done = new Promise<void>((next) => (committed = next))
  update(typeof change === 'function' ? change : () => change)
  await done
  const script = race.now()
  await race.frame()
  return script
}

const renamed =
  (name: string) =>
  ({ rows }: State) => ({
    rows: rows.map((row) =>
      row.id < 50 ? { ...row, title: `${name} ${row.id}` } : row,
    ),
  })
const reversed = ({ rows }: State) => ({ rows: rows.slice().reverse() })
const STEPS: [string, Change][] = [
  ['mount', { open: true }],
  ['class', { chosen: ROWS >> 1 }],
  ['theme', { theme: 'dark' }],
  ['texts', renamed('Changed')],
  ['reverse', reversed],
  ['unmount', { open: false }],
]
/** The state of a new page while nothing is open. */
const reset = () => apply({ ...fresh(), open: false })

type Mark = [name: string, start: number, script: number, end: number]
type Turn = [start: number, end: number, cpu: number]

/** The time in which at least one of the threads works. Where both work at once, it counts once. */
function together(threads: Turn[][], from: number, to: number): number {
  const parts = threads
    .flat()
    .map(([start, end]) => [Math.max(start, from), Math.min(end, to)])
    .filter(([start, end]) => end > start)
    .sort(([a], [b]) => a - b)
  let [sum, last] = [0, from]
  for (const [start, end] of parts) {
    sum += Math.max(0, end - Math.max(start, last))
    last = Math.max(last, end)
  }
  return sum
}

/** The time of a thread between two moments, and how much of it the thread really ran. */
function between(
  turns: Turn[],
  from: number,
  to: number,
): { wall: number; cpu: number } {
  let [wall, cpu] = [0, 0]
  for (const [start, end, used] of turns) {
    const inside = Math.min(end, to) - Math.max(start, from)
    if (inside <= 0) continue
    wall += inside
    cpu += (used * inside) / (end - start)
  }
  return { wall, cpu }
}

async function steps(
  answer: Record<string, unknown>,
  config: Config,
): Promise<void> {
  const kinds: Record<string, Mark[]> = { cold: [], warm: [], hot: [] }
  const views: number[] = []
  const round = async (kind: string): Promise<void> => {
    for (const [name, change] of STEPS) {
      const start = race.now()
      const script = await apply(change)
      kinds[kind].push([name, start, script, race.now()])
      if (kind === 'warm' && (name === 'mount' || name === 'unmount'))
        views.push(race.views())
    }
    // What the measuring itself costs.
    const start = race.now()
    await race.frame()
    kinds[kind].push(['nothing', start, start, race.now()])
    await reset()
  }
  await reset()
  race.watch(true)
  // The records begin with the next message of a thread.
  await race.frame()
  await round('cold')
  for (let index = 0; index < config.warm; index++) await round('warm')
  for (let index = 0; index < config.rounds; index++) await round('hot')
  await race.frame()
  race.watch(false)
  const turns = JSON.parse(race.turns()) as { script: Turn[]; main: Turn[] }
  answer.views = [...new Set(views)]
  for (const kind of ['cold', 'hot']) {
    const samples: Record<string, unknown[]> = {}
    for (const [name, start, , end] of kinds[kind]) {
      const [script, main] = [turns.script, turns.main].map((thread) =>
        between(thread, start, end),
      )
      // The other engines do everything on one thread. Here both can work at once, so `paint` is what the main thread adds.
      // `layout` is in `js`: the core places everything on the thread of the script.
      const busy = together([turns.script, turns.main], start, end)
      ;(samples[name] ??= []).push({
        js: script.wall,
        layout: 0,
        paint: busy - script.wall,
        draw: 0,
        main: main.wall,
        cpu: [script.cpu, main.cpu],
        whole: end - start,
      })
    }
    answer[kind] = samples
  }
}

async function start(config: Config): Promise<void> {
  const evaluated = Date.now()
  await race.frame()
  const answer: Record<string, unknown> = {
    engine: 'React Native 0.89.1',
    errors: [],
    start: {
      evaluated,
      shown: Date.now(),
      elements: ROWS * 7 + 1,
      views: race.views(),
    },
  }
  const call = (path: string) => fetch(`${config.server}/api/${path}`)
  const usage = (label: string) =>
    call(`usage?label=${encodeURIComponent(label)}`)
  const paced = async (
    name: string,
    count: number,
    change: (index: number) => Change,
  ): Promise<void> => {
    for (let index = 0; index < 4; index++) await apply(change(index))
    await usage(`${name}:start`)
    const begin = race.now()
    for (let index = 0; index < count; index++) {
      const rest = begin + index * PACE - race.now()
      if (rest > 0) await wait(rest)
      await apply(change(index))
    }
    await usage(`${name}:end:${count}`)
  }
  try {
    await call('hello?pid=0')
    await wait(500)
    await usage('mounted')
    if (config.phases.includes('steps')) await steps(answer, config)
    // For pictures of each state, which the script outside takes.
    if (config.phases.includes('picture'))
      for (const [, change] of STEPS) {
        await apply(change)
        await wait(1200)
      }
    if (config.phases.includes('cost')) {
      await apply(fresh())
      await wait(500)
      await paced('class', 40, (index) => ({ chosen: (index * 7) % ROWS }))
      await paced('theme', 30, (index) => ({
        theme: index % 2 ? 'light' : 'dark',
      }))
      await paced('texts', 40, (index) => renamed(`Changed ${index}`))
      await paced('reverse', 30, () => reversed)
      await reset()
      await paced(
        'mount and unmount',
        40,
        () =>
          ({ open }) =>
            open ? { ...fresh(), open: false } : { open: true },
      )
      await reset()
    }
    if (config.phases.includes('idle')) {
      await apply(fresh())
      await wait(1500)
      await usage('idle:start')
      await wait(config.idleSeconds * 1000)
      await usage('idle:end:1')
    }
    await usage('end')
  } catch (error) {
    ;(answer.errors as string[]).push(String(error))
  }
  await fetch(`${config.server}/api/result?run=${config.run}`, {
    method: 'POST',
    body: JSON.stringify(answer),
  })
}
