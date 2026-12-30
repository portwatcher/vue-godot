// The page of `App.vue` and `List.vue` with Solid, the framework that PocketJS uses by default. It answers one question:
// how much of the numbers of `pocketjs` comes from its mode for Vue. PocketJS wants each class as one whole string.
// The case `solid list` is its `VirtualList`, which makes only the rows near the visible part. Vue has none.
import { mount } from '@pocketjs/framework'
import { Text, View } from '@pocketjs/framework/components'
import { onFrame } from '@pocketjs/framework/lifecycle'
import { VirtualList } from '@pocketjs/framework/virtual-list'
import { Key } from '@solid-primitives/keyed'
import { createSignal, Show } from 'solid-js'
import { CASE } from './shared/case'
import { plan, type Theme } from './shared/plan'
import { createRows, type Row } from './shared/rows'

const [open, setOpen] = createSignal(true)
const [chosen, setChosen] = createSignal(-1)
const [theme, setTheme] = createSignal<Theme>('light')
const [rows, setRows] = createSignal<Row[]>(createRows())
const dark = () => theme() === 'dark'

const steps = plan({
  open: (there) => void setOpen(there),
  choose: (id) => void setChosen(id),
  theme: (name) => void setTheme(name),
  change: (next) => void setRows((before) => next(before)),
})

function Entry(props: { row: Row }) {
  const plain = () => props.row.id % 3 !== 0
  return (
    <View
      class={
        props.row.id === chosen()
          ? 'relative w-full h-[65] shrink-0 flex-row items-center gap-3 px-4 pb-[1] opacity-60'
          : 'relative w-full h-[65] shrink-0 flex-row items-center gap-3 px-4 pb-[1] opacity-100'
      }
    >
      <View
        class={
          dark()
            ? 'w-10 h-10 shrink-0 rounded-lg bg-[#605dff33]'
            : 'w-10 h-10 shrink-0 rounded-lg bg-[#422ad533]'
        }
      ></View>
      <View class="flex-1 min-w-0 flex-col overflow-hidden">
        <Text
          class={
            dark()
              ? 'text-sm leading-5 font-bold text-[#ecf9ff]'
              : 'text-sm leading-5 font-bold text-[#18181b]'
          }
        >
          {props.row.title}
        </Text>
        <Text
          class={
            dark()
              ? 'text-xs leading-4 text-[#ecf9ff99]'
              : 'text-xs leading-4 text-[#18181b99]'
          }
        >
          {props.row.text}
        </Text>
      </View>
      <View
        class={
          plain()
            ? dark()
              ? 'h-5 shrink-0 flex-row items-center px-[10] rounded-lg bg-[#191e24]'
              : 'h-5 shrink-0 flex-row items-center px-[10] rounded-lg bg-[#f8f8f8]'
            : dark()
              ? 'h-5 shrink-0 flex-row items-center px-[10] rounded-lg bg-[#605dff]'
              : 'h-5 shrink-0 flex-row items-center px-[10] rounded-lg bg-[#422ad5]'
        }
      >
        <Text
          class={
            plain()
              ? dark()
                ? 'text-xs leading-[18] text-[#ecf9ff]'
                : 'text-xs leading-[18] text-[#18181b]'
              : dark()
                ? 'text-xs leading-[18] text-[#edf1fe]'
                : 'text-xs leading-[18] text-[#e0e7ff]'
          }
        >
          {`${props.row.minutes} min`}
        </Text>
      </View>
      <View
        class="h-6 shrink-0 flex-row items-center px-[9] rounded"
        focusable
        onPress={() => setChosen(props.row.id)}
      >
        <Text
          class={
            dark()
              ? 'text-[11px] font-bold text-[#ecf9ff]'
              : 'text-[11px] font-bold text-[#18181b]'
          }
        >
          Open
        </Text>
      </View>
      <View
        class={
          dark()
            ? 'absolute left-0 right-0 bottom-0 h-[1] bg-[#15191e]'
            : 'absolute left-0 right-0 bottom-0 h-[1] bg-[#eeeeee]'
        }
      ></View>
      <View
        class={
          dark()
            ? 'absolute left-2 right-2 bottom-[1] h-[1] bg-[#ecf9ff0d]'
            : 'absolute left-2 right-2 bottom-[1] h-[1] bg-[#18181b0d]'
        }
      ></View>
    </View>
  )
}

function App() {
  let ticks = 0
  onFrame(() => {
    if (--ticks > 0) return
    const next = steps.next()
    ticks = next.done ? Infinity : Math.round((next.value * 60) / 1000)
  })
  return (
    <View
      class={
        dark()
          ? 'w-full h-full flex-col overflow-hidden bg-[#1d232a]'
          : 'w-full h-full flex-col overflow-hidden bg-[#ffffff]'
      }
    >
      <Show when={open()}>
        {CASE === 'solid list' ? (
          <VirtualList
            count={rows().length}
            rowHeight={65}
            height={915}
            renderRow={(index) => <Entry row={rows()[index]} />}
          />
        ) : (
          <View class="w-full flex-col shrink-0">
            <Key each={rows()} by="id">
              {(row) => <Entry row={row()} />}
            </Key>
          </View>
        )}
      </Show>
    </View>
  )
}

mount(() => <App />)
