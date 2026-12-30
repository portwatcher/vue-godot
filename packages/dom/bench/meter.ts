// What the benchmarks share: the clock, the heap and the steps of one change.
import type { CssSurface } from '@vue-godot/css/host'
import type { ElementHost } from '@vue-godot/css'
import { ClassDB, FileAccess, type Object as GodotObject, Time } from 'godot'
import { nextTick } from 'vue'
import type { Document } from '../src/index'

export type Numbers = Record<string, number>

export const now = (): number => Number(Time.get_ticks_usec()) / 1000
export const median = (values: number[]): number => values.sort((a, b) => a - b)[values.length >> 1]

const info = ClassDB.instantiate('GodotJavaScriptRuntimeInfo') as GodotObject
/** Bytes of the JavaScript heap after a garbage collection. */
export function heap(): number {
  info.call('collect_garbage')
  return Number(info.call('get_memory_usage_bytes'))
}

export function writeAnswer(file: string, answer: unknown): void {
  const out = FileAccess.open(file, FileAccess.ModeFlags.WRITE)
  out.store_string(JSON.stringify(answer))
  out.close()
}

export class Meter {
  readonly samples: Record<string, number[]> = {}
  readonly first: Numbers = {}

  constructor(
    private readonly document: Document,
    private readonly host: ElementHost,
    private readonly surface: CssSurface | null,
  ) {
    // Each step calls `flush()` itself, to measure it alone.
    host.batch.onFirst = null
  }

  note(name: string, value: number): void {
    ;(this.samples[name] ??= []).push(value)
    this.first[name] ??= value
  }

  /** `js` is Vue and the DOM, `flush` the native call, then the steps of the engine. `count` changes, each with its own tick, make one sample. */
  async step(name: string, change: (index: number) => void, count = 1): Promise<void> {
    const { document, host, surface } = this
    const parts: Numbers = { js: 0, flush: 0, layout: 0, paint: 0 }
    for (let index = 0; index < count; index++) {
      const start = now()
      change(index)
      await nextTick()
      document._bridge.settle()
      const afterJs = now()
      host.flush()
      const afterFlush = now()
      parts.js += afterJs - start
      parts.flush += afterFlush - afterJs
      if (!surface) continue
      surface.update_layout()
      const afterLayout = now()
      surface.paint()
      parts.layout += afterLayout - afterFlush
      parts.paint += now() - afterLayout
    }
    for (const part of surface ? ['js', 'flush', 'layout', 'paint'] : ['js', 'flush']) this.note(`${name} ${part}`, parts[part] / count)
  }

  medians(): Numbers {
    return this.each((values) => median([...values]))
  }
  /** What a busy computer changes least. */
  fastest(): Numbers {
    return this.each((values) => Math.min(...values))
  }
  private each(read: (values: number[]) => number): Numbers {
    return Object.fromEntries(Object.entries(this.samples).map(([name, values]) => [name, read(values)]))
  }
}
