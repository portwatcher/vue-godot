// `packages/dom/bench/page.vue` with the views of NSH. `If` and `Each` are globals of NSH.
//
// The rows are in a plain view that cuts what does not fit, not in a `Scroll`: inside a scroll view NSH makes 32 rows
// and adds the others when they come near, so most of the 143 rows would not exist. That is the case `scroll`. The case
// `list` is the recycling list that NSH recommends for data that can grow.
import {
  type Accessor,
  List,
  mount,
  setColorScheme,
  Scroll,
  signal,
  Text,
  View,
} from 'nsh'
import { Window } from 'nsh/desktop'
import inter from './inter.woff2'
import { CASE } from './shared/case'
import { plan } from './shared/plan'
import { createRows, type Row } from './shared/rows'

const open = signal(true)
const chosen = signal(-1)
const rows = signal<Row[]>(createRows())

function Entry(props: { row: Accessor<Row> }) {
  const row = props.row
  return (
    <View
      class="relative flex-row items-center gap-3 rounded-(--radius-box) border-b border-base-300 px-4 py-3"
      classList={{ 'opacity-60': row().id === chosen() }}
    >
      <View class="size-10 shrink-0 rounded-(--radius-box) bg-primary/20" />
      <View class="min-w-0 flex-1">
        <Text class="truncate text-sm font-semibold">{row().title}</Text>
        <Text class="truncate text-xs text-base-content/60">{row().text}</Text>
      </View>
      <Text
        class="rounded-(--radius-box) px-[10px] py-px text-[12px] leading-[18px]"
        classList={{
          'bg-base-200': row().id % 3 !== 0,
          'bg-primary text-primary-content': row().id % 3 === 0,
        }}
      >
        {`${row().minutes} min`}
      </Text>
      <Text
        class="rounded-(--radius-field) px-[9px] py-[3.75px] text-[11px] leading-[16.5px] font-semibold"
        onPress={() => chosen.set(row().id)}
      >
        Open
      </Text>
      {/* daisyUI draws this second line with `::after`. */}
      <View class="absolute inset-x-2 bottom-0 h-px bg-base-content/5" />
    </View>
  )
}

const Rows = () => (
  <Each of={rows()} key={(row) => row.id}>
    {(row) => <Entry row={row} />}
  </Each>
)

function Page() {
  return (
    <View
      class="flex-1 overflow-hidden bg-base-100 text-base-content"
      style={{ fontFamily: inter }}
    >
      <If when={open()}>
        {CASE === 'list' ? (
          <List
            each={rows()}
            keyExtractor={(row) => String(row.id)}
            estimatedItemSize={65}
            class="flex-1"
          >
            {(row) => <Entry row={row} />}
          </List>
        ) : CASE === 'scroll' ? (
          <Scroll class="flex-1">
            <Rows />
          </Scroll>
        ) : (
          <View class="shrink-0">
            <Rows />
          </View>
        )}
      </If>
    </View>
  )
}

mount(() => (
  <Window id="main">
    <Page />
  </Window>
))

async function run(): Promise<void> {
  const steps = plan({
    open: open.set,
    choose: chosen.set,
    theme: setColorScheme,
    change: rows.update,
  })
  for (const time of steps) await new Promise((done) => setTimeout(done, time))
}
run().catch((error: Error) => console.error(`@race error ${error.message}`))
