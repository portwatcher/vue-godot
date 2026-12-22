import { document } from '../src/install'
import { ClassDB, Control, FileAccess, OS, Time, type Object as GodotObject } from 'godot'
import { createApp, nextTick, shallowReactive, type App, type Component } from 'vue'
import { createDirectRenderer, createNullRenderer } from './direct-renderer'
import { type CssSurface, SurfaceHost } from '@vue-godot/css/host'
import { createHost, NullHost, type SurfaceJob } from './hosts'
import Page from './page.vue'
import { createRows, ELEMENTS, type PageState } from './state'

type Variant = 'null' | 'dom' | 'direct' | 'runtime-dom'
interface Job extends SurfaceJob {
  variant: Variant
  engine: boolean
  rounds: number
  out: string
}
type Row = Record<string, number>

const now = (): number => Number(Time.get_ticks_usec()) / 1000
const median = (values: number[]): number => values.sort((a, b) => a - b)[values.length >> 1]

export default class Bench extends Control {
  _ready(): void {
    this.run().then(
      () => this.get_tree().quit(0),
      (error: Error) => {
        console.error(`[dom-bench] ${error.message}\n${error.stack}`)
        this.get_tree().quit(1)
      },
    )
  }

  private info = ClassDB.instantiate('GodotJavaScriptRuntimeInfo') as GodotObject
  private heap(): number {
    this.info.call('collect_garbage')
    return Number(this.info.call('get_memory_usage_bytes'))
  }

  private async run(): Promise<void> {
    // The runtime runs the first microtask after `_ready` has returned. Without this, the first step counts that wait.
    await Promise.resolve()
    const job = JSON.parse(FileAccess.get_file_as_string(OS.get_cmdline_user_args().get(0))) as Job
    const host = job.engine ? createHost(new SurfaceHost(), this, job) : new NullHost()
    const surface = host instanceof SurfaceHost ? (host.control as CssSurface) : null
    // Each step calls `flush()` itself, to measure it alone.
    host.batch.onFirst = null
    document.documentElement.setAttribute('data-theme', 'light')
    document.attach(host, {
      width: job.viewport[0], height: job.viewport[1], pixelRatio: 1, dark: false, reducedMotion: false, hover: false, safeArea: [0, 0, 0, 0],
    })
    const samples: Record<string, number[]> = {}
    const first: Row = {}
    const memory: Row = {}
    const note = (name: string, value: number): void => {
      ;(samples[name] ??= []).push(value)
      first[name] ??= value
    }
    /** `js` is Vue and the DOM, `flush` the native call, then the steps of the engine. */
    const step = async (name: string, change: () => void): Promise<void> => {
      const start = now()
      change()
      await nextTick()
      document._bridge.settle()
      const afterJs = now()
      host.flush()
      const afterFlush = now()
      note(`${name} js`, afterJs - start)
      note(`${name} flush`, afterFlush - afterJs)
      if (!surface) return
      surface.update_layout()
      const afterLayout = now()
      surface.paint()
      note(`${name} layout`, afterLayout - afterFlush)
      note(`${name} paint`, now() - afterLayout)
    }

    for (let round = 0; round < job.rounds; round++) {
      const target = document.createElement('div')
      document.body.append(target)
      const state = shallowReactive<PageState>({ open: true, chosen: -1, rows: createRows() })
      if (job.variant === 'dom') {
        const before = round === 1 ? this.heap() : 0
        await step('mount', () => target.append(build(state)))
        if (round === 1) memory.mounted = this.heap() - before
        await step('unmount', () => target.replaceChildren())
      } else {
        const app = this.app(job.variant, state)
        const before = round === 1 ? this.heap() : 0
        const { bytes, operations } = host as NullHost
        await step('mount', () => void app.mount((job.variant === 'null' ? { parent: null } : target) as never))
        if (round === 1) {
          memory.mounted = this.heap() - before
          memory.batchBytes = (host as NullHost).bytes - bytes
          memory.operations = (host as NullHost).operations - operations
        }
        await step('one class', () => (state.chosen = 70))
        await step('50 texts', () => (state.rows = state.rows.map((row) => (row.id < 50 ? { ...row, title: `Changed ${row.id}` } : row))))
        await step('reverse', () => (state.rows = state.rows.slice().reverse()))
        await step('unmount', () => (state.open = false))
        app.unmount()
      }
      target.remove()
      host.flush()
    }
    // One tap through capture and bubble, without the engine's hit test.
    if (job.variant === 'runtime-dom') {
      const target = document.createElement('div')
      document.body.append(target)
      const state = shallowReactive<PageState>({ open: true, chosen: -1, rows: createRows() })
      createApp(Page, { state }).mount(target as never)
      host.flush()
      const button = target.querySelector('button')!
      const pointer = { target: button._id, related: 0, pointerId: 1, pointerType: 'touch', x: 0, y: 0, button: 0, buttons: 0, detail: 1, alt: false, ctrl: false, meta: false, shift: false } as const
      for (const type of ['pointermove', 'click'] as const) {
        const start = now()
        for (let i = 0; i < 1000; i++) host.onEvent?.({ ...pointer, type })
        note(`event ${type} us`, now() - start)
      }
      if (state.chosen !== 0) throw new Error('The click did not arrive')
    }
    const result = Object.fromEntries(Object.entries(samples).map(([name, values]) => [name, median(values)]))
    const file = FileAccess.open(job.out, FileAccess.ModeFlags.WRITE)
    file.store_string(JSON.stringify({ median: result, first, memory, elements: ELEMENTS, live: document._bridge.size }))
    file.close()
  }

  private app(variant: Variant, state: PageState): Pick<App, 'mount' | 'unmount'> {
    const page = Page as Component
    if (variant === 'runtime-dom') return createApp(page, { state })
    if (variant === 'direct') return createDirectRenderer(document).createApp(page, { state }) as unknown as App
    return createNullRenderer().createApp(page, { state }) as unknown as App
  }
}

/** The same tree by hand: the DOM without Vue. */
function build(state: PageState) {
  const make = (tag: string, name: string, text = '') => {
    const element = document.createElement(tag)
    element.className = name
    if (text) element.textContent = text
    return element
  }
  const list = make('ul', 'list bg-base-100')
  for (const row of state.rows) {
    const item = make('li', 'list-row flex items-center gap-3 border-b border-base-300 px-4 py-3')
    const middle = make('div', 'min-w-0 flex-1')
    middle.append(make('p', 'truncate text-sm font-semibold', row.title), make('p', 'truncate text-xs text-base-content/60', row.text))
    const button = make('button', 'btn btn-ghost btn-xs', 'Open')
    button.addEventListener('click', () => (state.chosen = row.id))
    item.append(make('div', 'size-10 shrink-0 rounded-box bg-primary/20'), middle, make('span', `badge badge-sm ${row.id % 3 ? 'badge-ghost' : 'badge-primary'}`, `${row.minutes} min`), button)
    list.append(item)
  }
  return list
}
