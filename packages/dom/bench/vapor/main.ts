// The same pages with the virtual DOM and with Vapor. `scripts/vapor.mjs` makes one bundle for each variant.
import { document } from '../../src/install'
import { type CssSurface, SurfaceHost } from '@vue-godot/css/host'
import { Control, FileAccess, OS } from 'godot'
import type { Component } from 'vue'
import { createPage } from 'bench-app'
import { createHost, NullHost, type SurfaceJob } from '../hosts'
import { heap, Meter, type Numbers, writeAnswer } from '../measure'
import List from '../page.vue'
import { createState, ELEMENTS } from '../state'
import Cards from './cards.vue'
import Feed from './feed.vue'

interface Job extends SurfaceJob {
  page: 'list' | 'cards' | 'feed'
  engine: boolean
  rounds: number
  out: string
}
const PAGES: Record<Job['page'], Component> = { list: List, cards: Cards, feed: Feed }
const FRAMES = 40

export default class VaporBench extends Control {
  _ready(): void {
    this.run().then(
      () => this.get_tree().quit(0),
      (error: Error) => {
        console.error(`[vapor-bench] ${error.message}\n${error.stack}`)
        this.get_tree().quit(1)
      },
    )
  }

  private async run(): Promise<void> {
    // The runtime runs the first microtask after `_ready` has returned. Without this, the first step counts that wait.
    await Promise.resolve()
    const job = JSON.parse(FileAccess.get_file_as_string(OS.get_cmdline_user_args().get(0))) as Job
    const host = job.engine ? createHost(new SurfaceHost(), this, job) : new NullHost()
    const meter = new Meter(document, host, host instanceof SurfaceHost ? (host.control as CssSurface) : null)
    document.documentElement.setAttribute('data-theme', 'light')
    document.attach(host, {
      width: job.viewport[0], height: job.viewport[1], pixelRatio: 1, dark: false, reducedMotion: false, hover: false, safeArea: [0, 0, 0, 0],
    })
    const memory: Numbers = {}
    let html = ''
    for (let round = 0; round < job.rounds; round++) {
      const target = document.createElement('div')
      document.body.append(target)
      const state = createState()
      const app = createPage(PAGES[job.page], { state })
      const before = round === 1 ? heap() : 0
      await meter.step('mount', () => void app.mount(target as never))
      if (round === 1) memory.mounted = heap() - before
      if (job.page === 'feed') {
        // One row leaves and one enters in each frame, then four.
        await meter.step('frame, 1 row', () => (state.top += 64), FRAMES)
        await meter.step('frame, 4 rows', (index) => (state.top += index < FRAMES / 2 ? 256 : -256), FRAMES)
      } else {
        await meter.step('one class', () => (state.chosen = 70))
        await meter.step('50 texts', () => (state.rows = state.rows.map((row) => (row.id < 50 ? { ...row, title: `Changed ${row.id}` } : row))))
        await meter.step('reverse', () => (state.rows = state.rows.slice().reverse()))
      }
      // The variants must build the same page, whatever comments they need.
      if (round === 0) html = target.innerHTML.replace(/<!--.*?-->/g, '')
      await meter.step('unmount', () => (state.open = false))
      app.unmount()
      target.remove()
      host.flush()
      if (round === 0) memory.start = heap()
    }
    memory.end = heap()
    writeAnswer(job.out, { median: meter.medians(), fastest: meter.fastest(), first: meter.first, memory, html, elements: ELEMENTS, live: document._bridge.size })
  }
}
