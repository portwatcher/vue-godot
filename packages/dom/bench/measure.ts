// Times of the script and of the engine, for the test apps.
import type { BoxMetrics, ScrollTarget } from '@vue-godot/css'
import { SurfaceHost } from '@vue-godot/css/host'
import { FileAccess, Time } from 'godot'
import { nextTick } from 'vue'
import type { Document } from '../src/index'

export const now = (): number => Number(Time.get_ticks_usec()) / 1000
export const at = (values: number[], part: number): number => {
  const sorted = [...values].sort((a, b) => a - b)
  return Number((sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))] ?? 0).toFixed(2))
}
export const summary = (values: number[]) => ({ median: at(values, 0.5), p95: at(values, 0.95), max: at(values, 1), first: Number((values[0] ?? 0).toFixed(2)) })
export const readJson = <T>(path: string): Partial<T> => (FileAccess.file_exists(path) ? (JSON.parse(FileAccess.get_file_as_string(path)) as Partial<T>) : {})

/** Splits the time between the script and the engine, also when an event runs inside a native call. */
export class Clock {
  script = 0
  native = 0
  private side: 'script' | 'native' | null = null
  private since = 0

  /** Charges the time so far and goes to the other side. Returns the side to go back to. */
  to(side: 'script' | 'native' | null): 'script' | 'native' | null {
    const time = now()
    const before = this.side
    if (before) this[before] += time - this.since
    this.since = time
    this.side = side
    return before
  }
  inside<T>(side: 'script' | 'native', work: () => T): T {
    const before = this.to(side)
    try {
      return work()
    } finally {
      this.to(before)
    }
  }
  reset(): void {
    this.script = this.native = 0
  }
}

export class TimedHost extends SurfaceHost {
  readonly clock = new Clock()
  override flush(): void {
    this.clock.inside('native', () => super.flush())
  }
  override getMetrics(id: number): BoxMetrics {
    return this.clock.inside('native', () => super.getMetrics(id))
  }
  override scrollTo(id: number, target: ScrollTarget): void {
    this.clock.inside('native', () => super.scrollTo(id, target))
  }
}

/** Counts the events of the engine and the updates of Vue after them, but not the wait between the two, which `onWait` gets. */
export function watchEvents(host: TimedHost, document: Document, onWait: (milliseconds: number) => void = () => undefined): void {
  const { clock } = host
  const receive = host.onEvent!
  let waiting = false
  host.onEvent = (event) => {
    if (!waiting) {
      waiting = true
      const seen = now()
      // Runs before Vue's update, which the listener asks for later.
      void Promise.resolve().then(() => {
        onWait(now() - seen)
        clock.to('script')
      })
    }
    const answer = clock.inside('script', () => receive(event))
    if (waiting) {
      waiting = false
      void nextTick().then(() => {
        document._bridge.settle()
        host.flush()
        clock.to(null)
      })
    }
    return answer
  }
}
