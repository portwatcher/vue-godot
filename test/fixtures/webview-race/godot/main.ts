// Runs the page bundle of the comparison on `@vue-godot/dom` and `@vue-godot/css`. The bundle itself is not changed.
import '../../../../packages/dom/bench/browser'
import { document } from '../../../../packages/dom/src/install'
import { type CssSurface, SurfaceHost } from '@vue-godot/css/host'
import {
  Control,
  DisplayServer,
  Engine,
  FileAccess,
  Input,
  InputEventKey,
  type Key,
  OS,
  RenderingServer,
  Time,
  Vector2,
} from 'godot'
import {
  createHost,
  type SurfaceJob,
} from '../../../../packages/dom/bench/hosts'
import type { FrameWork, RaceConfig, RaceHost } from '../page/host'

interface Job extends SurfaceJob {
  config: RaceConfig
  /** 0 is as fast as possible. */
  fps: number
  /** Godot sleeps between frames and draws only what changed. */
  lowProcessor: boolean
  /** CSS pixels of the width; the ratio follows from the window. */
  viewport: [number, number]
  /** A file with more settings, which the script writes before the start. */
  file?: string
  /** `OS.get_process_id()` gives instructions, see `quiet.m`. */
  counts: boolean
  /** Writes the picture of the first content into this file. */
  picture?: string
}

declare const require: (path: string) => unknown

const now = (): number => Number(Time.get_ticks_usec()) / 1000
/** Instructions of this thread in thousands. */
const count = (): number => OS.get_process_id()
const readJson = (path: string): Partial<Job> =>
  path && FileAccess.file_exists(path)
    ? (JSON.parse(FileAccess.get_file_as_string(path)) as Partial<Job>)
    : {}

/** Counts the instructions of the native calls that hand over the changes. */
class CountingHost extends SurfaceHost {
  native = 0
  counts = false
  override flush(): void {
    if (!this.counts || !this.batch.count) return super.flush()
    const start = count()
    super.flush()
    this.native += count() - start
  }
}

export default class Race extends Control {
  private surface!: CssSurface
  private counts = false
  private work = { paint: 0, draw: 0 }
  private drawing = 0
  private painted = 0
  private waiting: ((work: FrameWork) => void) | null = null

  /** Without a window, Godot learns its size from the script that started it, some frames later. */
  _process(): void {
    if (Number(DisplayServer.window_get_size().y) < 100) return
    this.set_process(false)
    this.start()
  }

  private start(): void {
    const argument = OS.get_cmdline_user_args()
    const own = readJson('res://race/job.json')
    const files = [own.file, argument.size() ? String(argument.get(0)) : '']
    const job = Object.assign(
      own,
      ...files.map((file) => readJson(file ?? '')),
    ) as Job
    this.counts = job.counts
    if (this.counts) OS.set_environment('RACE_COUNT', '1')
    Engine.max_fps = job.fps
    OS.low_processor_usage_mode = job.lowProcessor

    const window = DisplayServer.window_get_size()
    const ratio = Number(window.x) / job.viewport[0]
    const host = createHost(new CountingHost(), this, job)
    host.counts = job.counts
    this.surface = host.control as CssSurface
    this.surface.scale = new Vector2(ratio, ratio)
    document.documentElement.setAttribute('data-theme', 'light')
    document.attach(host, {
      width: job.viewport[0],
      height: Math.round(Number(window.y) / ratio),
      pixelRatio: ratio,
      dark: false,
      reducedMotion: false,
      hover: false,
      safeArea: [0, 0, 0, 0],
    })

    RenderingServer.frame_pre_draw.connect(() => {
      this.drawing = now()
      if (this.counts) this.work.draw = count()
    })
    RenderingServer.frame_post_draw.connect(() => this.drawn())
    const raceShown = (): void => {
      if (job.picture)
        this.get_viewport().get_texture().get_image().save_png(job.picture)
    }
    Object.assign(globalThis, {
      raceHost: this.host(host),
      raceConfig: job.config,
      raceShown,
    })
    require('./page.js')
  }

  private drawn(): void {
    const end = now()
    const { waiting } = this
    this.waiting = null
    const { paint, draw } = this.work
    waiting?.({
      paint: this.painted,
      draw: end - this.drawing,
      ...(this.counts && { instructions: { paint, draw: count() - draw } }),
    })
  }

  private host(host: CountingHost): RaceHost {
    return {
      engine: `Godot ${String(Engine.get_version_info().get('string'))}, ${RenderingServer.get_video_adapter_name()}`,
      // The script that starts this app on a computer knows its process.
      pid: this.counts ? 1 : OS.get_process_id(),
      ...(this.counts && {
        instructions: () => ({ all: count(), native: host.native }),
      }),
      frame: () =>
        new Promise((done) => {
          // The engine does this by itself later in the frame. Here it has a time of its own.
          const counted = this.counts ? count() : 0
          const start = now()
          this.surface.update_layout()
          this.surface.paint()
          this.painted = now() - start
          if (this.counts) this.work.paint = count() - counted
          this.waiting = done
        }),
      shown: () => new Promise((done) => (this.waiting = done)),
      colour: (x, y) => {
        const [column, row] = [x, y].map((length) =>
          Math.round(length * Number(this.surface.scale.x)),
        )
        const picture = this.get_viewport().get_texture().get_image()
        return `#${picture.get_pixel(column, row).to_html(false)}`
      },
      clock: () => {
        OS.set_environment('RACE_CLOCK', '1')
        const time = OS.get_process_id() / 1000
        OS.unset_environment('RACE_CLOCK')
        return time
      },
      renderer: () =>
        `${RenderingServer.get_video_adapter_name()}, ${RenderingServer.get_current_rendering_driver_name()} ${RenderingServer.get_video_adapter_api_version()}`,
      key: async (character) => {
        for (const pressed of [true, false]) {
          const event = new InputEventKey()
          event.keycode = character.toUpperCase().codePointAt(0) as Key
          event.unicode = pressed ? character.codePointAt(0)! : 0
          event.pressed = pressed
          Input.parse_input_event(event)
        }
      },
    }
  }
}
