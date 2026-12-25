// A list of 200 cards under a finger: where does the time of a frame go, and does the list move evenly?
// `res://bench/job.json` has the options, `user://scroll.json` changes them without another export.
import './browser'
import { document } from '../src/install'
import type { CssSurface } from '@vue-godot/css/host'
import { Color, Control, DirAccess, DisplayServer, Engine, FileAccess, Image, ImageTexture, Input, type InputEvent, InputEventScreenDrag, InputEventScreenTouch, OS, Performance, Rect2i, RenderingServer, Vector2 } from 'godot'
import { type App, type Component, createApp } from 'vue'
import { createImageLoader } from '../src/godot'
import type { HTMLElement } from '../src/index'
import { createHost, type SurfaceJob } from './hosts'
import { now, readJson, summary, TimedHost, watchEvents } from './measure'
import Page from './scroll.vue'

interface Job extends SurfaceJob {
  /** `drag`, `fling`, `parts`, `picture`, `cost` or `hold` (the script moves the finger), each with `-all`, `-cells`, `-grid` or `-rows`. */
  tests: string[]
  cards: number
  /** Frames that `cost` draws. */
  frames: number
  /** The part of the card that `cost` leaves out. */
  without?: string
  /** Milliseconds that `hold` waits for the fingers of the script. */
  hold: number
  /** Every frame of the tests, not only the numbers. */
  trace: boolean
  out?: string
}
interface Exposed {
  list: HTMLElement
  resize(height: number): void
}
interface Frame {
  /** The start of the frame, in milliseconds. */
  time: number
  top: number
  script: number
  native: number
  /** From the start of the frame to the end of the drawing, without the wait for the display. */
  work: number
  draw: number
  /** From the end of the drawing to the next frame: the wait for the display, or for a chip that is not ready. */
  rest: number
  calls: number
}

/** What a card can do without: the elements, and the style that takes the part away. */
const PARTS: Record<string, [selector: string, style: string]> = {
  shadow: ['[data-card]', 'box-shadow: none'],
  'round card': ['[data-card]', 'border-radius: 0'],
  'round picture': ['[data-picture]', 'border-radius: 0'],
  picture: ['[data-picture]', 'visibility: hidden'],
  text: ['[data-text]', 'visibility: hidden'],
  button: ['[data-button]', 'visibility: hidden'],
  card: ['[data-card]', 'visibility: hidden'],
}

const PICTURES = 'user://scroll-pictures'
const picture = (index: number): string => `${PICTURES}/${index}.webp`

export default class ScrollBench extends Control {
  private host!: TimedHost
  private job!: Job
  private waiting: (() => void) | null = null
  private drawStart = 0
  private frame: Frame | null = null
  private frames: Frame[] | null = null
  private list: HTMLElement | null = null
  private height = 0
  private ratio = 1
  private readonly report: Record<string, unknown> = {}

  _ready(): void {
    // Before the engine, which moves the list in this step.
    this.process_priority = -1
    RenderingServer.frame_pre_draw.connect(() => (this.drawStart = now()))
    RenderingServer.frame_post_draw.connect(() => this.drawn())
    this.run().catch((error: Error) => {
      this.say('error', `${error.message}\n${error.stack}`)
      this.finish(1)
    })
  }
  _process(): void {
    if (this.frames && this.list) {
      const { clock } = this.host
      const before = this.frames[this.frames.length - 1]
      if (before) before.rest = now() - before.time - before.work
      this.frame = { time: now(), top: 0, script: clock.script, native: clock.native, work: 0, draw: 0, rest: 0, calls: 0 }
    }
    const { waiting } = this
    this.waiting = null
    waiting?.()
  }
  /** The end of a frame: what the engine shows now is what this frame moved. */
  private drawn(): void {
    const { frame, list, frames } = this
    if (!frame || !list || !frames) return
    const end = now()
    const { clock } = this.host
    frame.work = end - frame.time
    frame.draw = end - this.drawStart
    frame.calls = Number(Performance.get_monitor(Performance.Monitor.RENDER_TOTAL_DRAW_CALLS_IN_FRAME))
    frame.script = clock.script
    frame.native = clock.native
    clock.reset()
    frame.top = list.scrollTop
    clock.reset()
    frames.push(frame)
    this.frame = null
  }
  private next(): Promise<void> {
    return new Promise((done) => (this.waiting = done))
  }
  private async pause(milliseconds: number): Promise<void> {
    const end = now() + milliseconds
    while (now() < end) await this.next()
  }
  private say(name: string, value: unknown): void {
    this.report[name] = value
    console.log(`[scroll] ${JSON.stringify({ [name]: value })}`)
  }
  private finish(code: number): void {
    const file = FileAccess.open(this.job.out ?? 'user://scroll-result.json', FileAccess.ModeFlags.WRITE)
    file?.store_string(JSON.stringify(this.report))
    file?.close()
    console.log('[scroll] end')
    this.get_tree().quit(code)
  }

  private async run(): Promise<void> {
    const args = OS.get_cmdline_user_args()
    this.job = { ...(readJson<Job>('res://bench/job.json') as Job), ...readJson<Job>('user://scroll.json'), ...(args.size() ? readJson<Job>(String(args.get(0))) : {}) }
    const { job } = this
    // Without a window the size comes over a connection.
    while (Number(DisplayServer.window_get_size().x) < 100) await this.next()
    const window = DisplayServer.window_get_size()
    this.ratio = Number(window.x) / job.viewport[0]
    this.height = Math.round(Number(window.y) / this.ratio)
    this.host = createHost(new TimedHost(), this, job)
    this.host.batch.onFirst = () => void Promise.resolve().then(() => this.host.flush())
    this.host.control.scale = new Vector2(this.ratio, this.ratio)
    document.platform = { loadImage: createImageLoader() }
    document.documentElement.setAttribute('data-theme', 'light')
    document.attach(this.host, { width: job.viewport[0], height: this.height, pixelRatio: this.ratio, dark: false, reducedMotion: false, hover: false, safeArea: [0, 0, 0, 0] })
    this.watchScript()
    this.makePictures()
    this.say('device', { model: OS.get_model_name(), window: [Number(window.x), Number(window.y)], ratio: this.ratio, refresh: DisplayServer.screen_get_refresh_rate(), gpu: RenderingServer.get_video_adapter_name() })
    for (const name of job.tests) {
      const [test, mode = 'all'] = name.split('-')
      const app = await this.show(mode)
      if (test === 'parts') await this.parts(name)
      else if (test === 'cost') await this.cost(name)
      else if (test === 'picture') this.steps(name)
      else await this.record(name, test)
      app.unmount()
      document.body.replaceChildren()
      await this.pause(300)
    }
    this.finish(0)
  }

  /** The work of the page: listeners, updates of Vue and what runs in `requestAnimationFrame`, such as lazy pictures. */
  private watchScript(): void {
    const { clock } = this.host
    watchEvents(this.host, document)
    const target = globalThis as unknown as { requestAnimationFrame(callback: (time: number) => void): number }
    const ask = target.requestAnimationFrame
    target.requestAnimationFrame = (callback) => ask((time) => clock.inside('script', () => callback(time)))
  }

  /** 200 different pictures, once for each installation. */
  private makePictures(): void {
    const { cards } = this.job
    if (FileAccess.file_exists(picture(cards - 1))) return
    DirAccess.make_dir_recursive_absolute(PICTURES)
    const [width, height] = [360, 480]
    for (let index = 0; index < cards; index++) {
      const image = Image.create_empty(width, height, false, Image.Format.FORMAT_RGB8)
      for (let step = 0; step < 48; step++) {
        image.fill_rect(new Rect2i(0, step * 10, width, 10), Color.from_hsv(((index * 37) % 360) / 360, 0.3, 0.9))
        image.fill_rect(new Rect2i((step * 53) % width, step * 10, width, 10 + ((step * index) % 40)), Color.from_hsv(((index * 37 + step * 3) % 360) / 360, 0.5, 0.5 + (step % 24) / 48))
      }
      image.save_webp(picture(index), true, 0.8)
    }
  }

  private async show(mode: string): Promise<App> {
    const target = document.createElement('div')
    target.setAttribute('style', `height: ${this.height}px`)
    document.body.append(target)
    const app = createApp(Page as Component, { mode, count: this.job.cards, picture })
    const page = app.mount(target as never) as unknown as Exposed
    page.resize(this.height)
    this.list = page.list
    await this.pause(1500)
    return app
  }

  private send(event: InputEvent): void {
    Input.parse_input_event(event)
  }
  private touch(y: number, pressed: boolean): void {
    const event = new InputEventScreenTouch()
    event.position = new Vector2(100 * this.ratio, y * this.ratio)
    event.pressed = pressed
    this.send(event)
  }
  private move(y: number, by: number): void {
    const event = new InputEventScreenDrag()
    event.position = new Vector2(100 * this.ratio, y * this.ratio)
    event.relative = new Vector2(0, by * this.ratio)
    this.send(event)
  }
  /** One finger that moves with a constant speed in pixels for each second, by the time and not by the frame. */
  private async swipe(speed: number, distance: number): Promise<void> {
    const from = this.height * 0.85
    const start = now()
    this.touch(from, true)
    let last = from
    while (from - last < distance) {
      await this.next()
      const y = Math.max(from - distance, from - ((now() - start) / 1000) * speed)
      this.move(y, y - last)
      last = y
    }
    this.touch(last, false)
  }
  private async atRest(): Promise<void> {
    for (let still = 0, top = -1; still < 5; still = this.list!.scrollTop === top ? still + 1 : 0) {
      top = this.list!.scrollTop
      await this.next()
    }
  }

  private async record(name: string, test: string): Promise<void> {
    const list = this.list!
    const frames: Frame[] = []
    this.frame = null
    this.host.clock.reset()
    this.frames = frames
    if (test === 'drag') {
      for (let round = 0; round < 8; round++) {
        await this.swipe(600, this.height * 0.6)
        await this.atRest()
      }
    } else if (test === 'fling') {
      // Through all cards, as fast as a thumb does it.
      while (list.scrollTop < list.scrollHeight - list.clientHeight - 1) {
        await this.swipe(4000, this.height * 0.5)
        await this.atRest()
      }
    } else {
      console.log(`[scroll] hold ${name}`)
      await this.pause(this.job.hold)
    }
    this.frames = null
    this.say(name, { ...evenness(frames), top: Math.round(list.scrollTop) })
    if (this.job.trace) this.say(`${name}:trace`, frames.map(({ time, top, script, native, work, draw, calls }) => [time, top, script, native, work, draw, calls].map((value) => Number(value.toFixed(2)))))
  }

  /** What one picture costs, step by step and all on this thread. The loader decodes on another one. */
  private steps(name: string): void {
    const times: Record<string, number[]> = { read: [], decode: [], halve: [], texture: [] }
    const step = <T>(part: string, work: () => T): T => {
      const start = now()
      const answer = work()
      times[part].push(now() - start)
      return answer
    }
    for (let index = 0; index < 20; index++) {
      const bytes = step('read', () => FileAccess.get_file_as_bytes(picture(index)))
      const image = new Image()
      step('decode', () => image.load_webp_from_buffer(bytes))
      const texture = step('texture', () => ImageTexture.create_from_image(image))
      step('halve', () => image.shrink_x2())
      if (!texture) throw new Error('No texture')
    }
    this.say(name, Object.fromEntries(Object.entries(times).map(([part, values]) => [part, summary(values)])))
  }

  /** The same number of frames each time, for a count of the instructions: every second one moves the list. */
  private async cost(name: string): Promise<void> {
    const surface = this.host.control as CssSurface
    const { without } = this.job
    if (without) for (const element of this.list!.querySelectorAll(PARTS[without][0])) (element as HTMLElement).setAttribute('style', PARTS[without][1])
    await this.pause(300)
    const start = now()
    for (let step = 0; step < this.job.frames; step++) {
      this.list!.scrollTop = 200 + (step % 200) * 7
      surface.paint()
      RenderingServer.force_draw(false)
      if (step % 50 === 49) await this.next()
    }
    this.say(name, { ms: Number(((now() - start) / this.job.frames).toFixed(3)) })
  }

  /** The cost of one drawn frame without each part of the card. The read at the end waits for the graphics chip. */
  private async parts(name: string): Promise<void> {
    const surface = this.host.control as CssSurface
    const list = this.list!
    // Each picture that is needed, before the clock runs.
    for (let y = 0; y < 4000; y += 400) {
      list.scrollTop = y
      await this.pause(150)
    }
    const measure = async (): Promise<Record<string, number>> => {
      await this.pause(200)
      const viewport = this.get_viewport()
      const times: number[] = []
      const main: number[] = []
      for (let round = 0; round < 7; round++) {
        viewport.get_texture().get_image()
        const start = now()
        for (let step = 0; step < 20; step++) {
          list.scrollTop = 200 + round * 20 + step * 7
          surface.paint()
          const before = now()
          RenderingServer.force_draw(false)
          main.push(now() - before)
        }
        viewport.get_texture().get_image()
        times.push((now() - start) / 20)
        await this.next()
      }
      return { frame: summary(times).median, cpu: summary(main).median, calls: Number(Performance.get_monitor(Performance.Monitor.RENDER_TOTAL_DRAW_CALLS_IN_FRAME)) }
    }
    const found: Record<string, unknown> = {}
    // Each part next to the full page, because the chip changes its speed.
    const compare = async (part: string, change: () => void, back: () => void): Promise<void> => {
      const full = await measure()
      change()
      const without = await measure()
      back()
      found[part] = { full, without }
    }
    const without = (part: string, selector: string, style: string): Promise<void> => {
      const elements = [...list.querySelectorAll(selector)] as HTMLElement[]
      const old = elements.map((element) => element.getAttribute('style'))
      return compare(part, () => elements.forEach((element) => element.setAttribute('style', style)), () => elements.forEach((element, index) => {
        if (old[index] === null) element.removeAttribute('style')
        else element.setAttribute('style', old[index])
      }))
    }
    for (const [part, [selector, style]] of Object.entries(PARTS)) await without(part, selector, style)
    // The cards far away, which nobody sees.
    const cards = [...list.querySelectorAll('[data-card]')].slice(20)
    await compare('180 cards that nobody sees', () => cards.forEach((card) => (card.parentElement as HTMLElement).setAttribute('style', 'display: none')), () => undefined)
    this.say(name, found)
  }
}

/** The length of the frames, and how far the list goes from the way that its speed gives. */
function evenness(frames: Frame[]): Record<string, unknown> {
  const deltas = frames.slice(1).map((frame, index) => frame.time - frames[index].time)
  const moving = frames.slice(1).filter((frame, index) => frame.top !== frames[index].top).length
  let [stops, jumps] = [0, 0]
  for (let index = 2; index < frames.length - 1; index++) {
    const [before, here, after] = [index - 1, index, index + 1].map((at) => frames[at].top - frames[at - 1].top)
    // A frame without a move between two that moved, and a step that is a quarter longer or shorter than those next to it.
    if (here === 0 && before * after > 0) stops++
    else if (before * after > 0 && Math.abs(before) > 4 && Math.abs(after) > 4 && Math.abs(here - (before + after) / 2) > Math.abs(before + after) / 8) jumps++
  }
  const of = (key: 'script' | 'native' | 'work' | 'draw' | 'rest' | 'calls') => summary(frames.map((frame) => frame[key]))
  return { count: frames.length, moving, stops, jumps, frame: summary(deltas), script: of('script'), native: of('native'), work: of('work'), draw: of('draw'), rest: of('rest'), calls: of('calls'), late: deltas.filter((delta) => delta > 25).length, fps: Engine.get_frames_per_second() }
}
