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
  /** Writes the picture of the first content into this file. */
  picture?: string
}

declare const require: (path: string) => unknown

const now = (): number => Number(Time.get_ticks_usec()) / 1000
const readJson = (path: string): Partial<Job> =>
  path && FileAccess.file_exists(path)
    ? (JSON.parse(FileAccess.get_file_as_string(path)) as Partial<Job>)
    : {}

export default class Race extends Control {
  private surface!: CssSurface
  private started = 0
  private drawing = 0
  private painted = 0
  private waiting: ((work: FrameWork) => void) | null = null
  private record: ((start: number, end: number) => void) | null = null

  /** Without a window, Godot learns its size from the script that started it, some frames later. */
  _process(): void {
    if (Number(DisplayServer.window_get_size().y) < 100) return
    this.set_process(false)
    this.start()
  }

  private start(): void {
    const argument = OS.get_cmdline_user_args()
    const files = [
      `/sdcard/Android/data/org.vuegodot.race/files/job.json`,
      argument.size() ? String(argument.get(0)) : '',
    ]
    const job = Object.assign(
      {},
      readJson('res://race/job.json'),
      ...files.map(readJson),
    ) as Job
    Engine.max_fps = job.fps
    OS.low_processor_usage_mode = job.lowProcessor

    const window = DisplayServer.window_get_size()
    const ratio = Number(window.x) / job.viewport[0]
    const host = createHost(new SurfaceHost(), this, job)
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

    this.get_tree().process_frame.connect(() => (this.started = now()))
    RenderingServer.frame_pre_draw.connect(() => (this.drawing = now()))
    RenderingServer.frame_post_draw.connect(() => this.drawn())
    const raceShown = (): void => {
      if (job.picture)
        this.get_viewport().get_texture().get_image().save_png(job.picture)
    }
    Object.assign(globalThis, {
      raceHost: this.host(),
      raceConfig: job.config,
      raceShown,
    })
    require('./page.js')
  }

  private drawn(): void {
    const end = now()
    this.record?.(this.started, end)
    const { waiting } = this
    this.waiting = null
    waiting?.({ paint: this.painted, draw: end - this.drawing })
  }

  private host(): RaceHost {
    return {
      engine: `Godot ${String(Engine.get_version_info().get('string'))}, ${RenderingServer.get_video_adapter_name()}`,
      pid: OS.get_process_id(),
      frame: () =>
        new Promise((done) => {
          // The engine does this by itself later in the frame. Here it has a time of its own.
          const start = now()
          this.surface.update_layout()
          this.surface.paint()
          this.painted = now() - start
          this.waiting = done
        }),
      frames: (count, tick) =>
        new Promise((done) => {
          const [work, starts]: number[][] = [[], []]
          const step = (): void => {
            tick()
            if (starts.length + 1 < count) requestAnimationFrame(step)
          }
          requestAnimationFrame(() => {
            this.record = (start, end) => {
              starts.push(start)
              work.push(end - start)
              if (work.length < count) return
              this.record = null
              done({ work, starts })
            }
            step()
          })
        }),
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
