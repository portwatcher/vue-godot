// Baseline of one exported Vue Godot app: startup, first mount, frame times in
// lists, QuickJS loops and memory. Each result is one `[baseline] {json}` line;
// scripts/bench-android.mjs reads them from logcat or from standard output.
import { installBrowserAPIs } from '@vue-godot/browser'
import {
  Div,
  htmlPlugin,
  Label,
  ScrollView,
  VirtualList,
} from '@vue-godot/html'
import { createApp } from '@vue-godot/runtime-tscn'
import { defineComponent, h, ref, type Component } from '@vue/runtime-core'
import {
  Callable,
  ClassDB,
  Engine,
  Object as GodotObject,
  OS,
  RenderingServer,
  ScrollContainer,
  Time,
  VBoxContainer,
  type Node,
} from 'godot'
import { runLoops } from './loops'

installBrowserAPIs()

const ROWS = 200
const VIRTUAL_ROWS = 5_000
const ROW_HEIGHT = 56
const REACTIVE_LABELS = 50
const WARMUP_FRAMES = 30
const MEASURED_FRAMES = 240

function log(event: string, data: Record<string, unknown> = {}): void {
  console.log(`[baseline] ${JSON.stringify({ event, ...data })}`)
}

const nowMs = (): number => Number(Time.get_ticks_usec()) / 1000

function row(index: number) {
  return h(
    Div,
    {
      key: index,
      style: {
        flexDirection: 'row',
        gap: 12,
        padding: 8,
        height: ROW_HEIGHT,
        backgroundColor: index % 2 ? '#1f2937' : '#111827',
        borderRadius: 8,
      },
    },
    {
      default: () => [
        h(Label, { text: `#${index}` }),
        h(Label, { text: `Conversation ${index}` }),
        h(Label, { text: `${index % 60} min` }),
      ],
    },
  )
}

const FullList = defineComponent({
  setup: () => () =>
    h(
      ScrollView,
      { style: { height: 860 } },
      {
        default: () => Array.from({ length: ROWS }, (_, index) => row(index)),
      },
    ),
})

// The offset is a prop: this measures the cost of recycling the rows.
const virtualOffset = ref(0)
const VirtualRows = defineComponent({
  setup: () => () =>
    h(
      VirtualList,
      {
        itemCount: VIRTUAL_ROWS,
        itemHeight: ROW_HEIGHT,
        height: 860,
        scrollOffset: virtualOffset.value,
      },
      { default: ({ index }: { index: number }) => row(index) },
    ),
})

const tick = ref(0)
const ReactiveLabels = defineComponent({
  setup: () => () =>
    h(
      Div,
      { style: { flexDirection: 'column' } },
      {
        default: () =>
          Array.from({ length: REACTIVE_LABELS }, (_, index) =>
            h(Label, { key: index, text: `${index}: ${tick.value}` }),
          ),
      },
    ),
})

function findScroll(root: Node): ScrollContainer | null {
  if (root instanceof ScrollContainer) return root
  for (let index = 0; index < root.get_child_count(); index++) {
    const child = root.get_child(index)
    const found = child ? findScroll(child) : null
    if (found) return found
  }
  return null
}

function percentile(sorted: number[], fraction: number): number {
  return sorted[
    Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))
  ]
}

export default class Baseline extends VBoxContainer {
  private app: ReturnType<typeof createApp> | null = null
  private onFrame: ((deltaMs: number) => void) | null = null
  private lastFrameMs = 0

  _ready(): void {
    const readyMs = nowMs()
    const mountMs = this.mount(FullList)
    log('mounted', {
      readyMs,
      mountMs,
      rows: ROWS,
      renderer: RenderingServer.get_current_rendering_method(),
      adapter: RenderingServer.get_video_adapter_name(),
      debug: OS.is_debug_build(),
      runtime: this.runtimeMetrics(),
    })
    RenderingServer.frame_post_draw.connect(
      Callable.create(() => log('first-frame', { ms: nowMs() })),
      GodotObject.ConnectFlags.CONNECT_ONE_SHOT,
    )
    this.set_process(true)
    void this.run().catch((error: unknown) => {
      log('failed', {
        message: error instanceof Error ? error.message : String(error),
      })
    })
  }

  _process(): void {
    const now = nowMs()
    const delta = now - this.lastFrameMs
    this.lastFrameMs = now
    this.onFrame?.(delta)
  }

  _exit_tree(): void {
    this.unmount()
  }

  private mount(component: Component): number {
    this.unmount()
    const startedAt = nowMs()
    const app = createApp(component)
    app.use(htmlPlugin, { defaultStyles: 'browser' })
    app.mount(this)
    this.app = app
    return nowMs() - startedAt
  }

  private unmount(): void {
    this.app?.unmount()
    this.app = null
  }

  private runtimeMetrics(): Record<string, number> {
    const info = ClassDB.instantiate(
      'GodotJavaScriptRuntimeInfo',
    ) as GodotObject
    const read = (method: string): number => Number(info.call(method))
    return {
      runtimeInitMs: read('get_initialization_time_usec') / 1000,
      moduleEvaluationMs: read('get_first_module_evaluation_time_usec') / 1000,
      quickJsBytes: read('get_memory_usage_bytes'),
      wrappers: read('get_live_wrapper_count'),
      godotStaticBytes: Number(OS.get_static_memory_usage()),
    }
  }

  /** Frame intervals of MEASURED_FRAMES frames, and the time `step` takes in them. */
  private frames(name: string, step: (frame: number) => void): Promise<void> {
    return new Promise((resolve) => {
      const intervals: number[] = []
      let stepMs = 0
      let frame = 0
      this.onFrame = (delta) => {
        if (frame >= WARMUP_FRAMES) intervals.push(delta)
        const startedAt = nowMs()
        step(frame)
        if (frame >= WARMUP_FRAMES) stepMs += nowMs() - startedAt
        if (++frame < WARMUP_FRAMES + MEASURED_FRAMES) return
        this.onFrame = null
        const sorted = [...intervals].sort((a, b) => a - b)
        const total = intervals.reduce((sum, value) => sum + value, 0)
        log('frames', {
          name,
          fps: (1000 * intervals.length) / total,
          p50Ms: percentile(sorted, 0.5),
          p95Ms: percentile(sorted, 0.95),
          maxMs: sorted[sorted.length - 1],
          stepMs: stepMs / intervals.length,
        })
        resolve()
      }
    })
  }

  private async scroll(name: string): Promise<void> {
    const container = findScroll(this)
    if (!container) throw new Error(`${name}: no ScrollContainer`)
    await this.frames(name, (frame) => {
      container.scroll_vertical = frame * 24
    })
    log('scrolled', { name, offset: container.scroll_vertical })
  }

  private async run(): Promise<void> {
    await this.frames('idle, 200 rows', () => {})
    await this.scroll('scroll, 200 rows')

    log('mount', { name: 'virtual list', ms: this.mount(VirtualRows) })
    await this.frames(
      'virtual list, 24 px in a frame',
      () => void (virtualOffset.value += 24),
    )

    log('mount', { name: 'reactive labels', ms: this.mount(ReactiveLabels) })
    await this.frames('50 text updates in a frame', () => void tick.value++)

    log('mount', { name: '200 rows again', ms: this.mount(FullList) })
    await this.frames('settle', () => {})
    log('memory', this.runtimeMetrics())
    log('loops', {
      frames: Engine.get_process_frames(),
      ...runLoops(nowMs, this),
    })
    log('done')
    if (OS.get_name() !== 'Android') this.get_tree().quit()
  }
}
