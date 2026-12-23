// The test app for a phone, and the same tests on a Mac: mount, scroll, type and open a dialog.
// `res://bench/job.json` has the options. `user://dom-proof.json` changes them without another export.
import './browser'
import { document } from '../src/install'
import { type CssSurface, SurfaceHost } from '@vue-godot/css/host'
import type { BoxMetrics, ScrollTarget } from '@vue-godot/css'
import { AudioServer, Camera3D, Control, DisplayServer, Engine, FileAccess, Image, Input, InputEventKey, type Key, Node3D, OS, Performance, Time, Vector2 } from 'godot'
import { type App, type Component, createApp, h, nextTick, ref, shallowReactive, vModelText, withDirectives } from 'vue'
import type { GodotViewElement, HTMLAudioElement, HTMLElement, HTMLImageElement } from '../src/index'
import { createNullRenderer } from './direct-renderer'
import { createHost, type SurfaceJob } from './hosts'
import { createAudioLoader, createImageLoader, SceneView } from '../src/godot'
import { hummingPlayer } from './humming'
import { silentMp3, silentWave } from './sounds'
import List from './page.vue'
import Page from './phone.vue'
import { createRows, ELEMENTS, type PageState } from './state'

interface Job extends SurfaceJob {
  tests: string[]
  rounds: number
  frames: number
  /** The app stays open for the user after the tests. */
  stay: boolean
  /** An MP3 on a server of the script. The app alone has none, so it leaves this address out. */
  sound?: string
  /** Set on a Mac: the scripts wait for this file. */
  out?: string
}
interface Exposed {
  list: HTMLElement
  show(): void
  hide(): void
  text: string
}

const now = (): number => Number(Time.get_ticks_usec()) / 1000
const at = (values: number[], part: number): number => {
  const sorted = [...values].sort((a, b) => a - b)
  return Number((sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))] ?? 0).toFixed(2))
}
const summary = (values: number[]) => ({ median: at(values, 0.5), p95: at(values, 0.95), max: at(values, 1), first: Number((values[0] ?? 0).toFixed(2)) })
const readJson = (path: string): Partial<Job> => (FileAccess.file_exists(path) ? (JSON.parse(FileAccess.get_file_as_string(path)) as Partial<Job>) : {})

function keyPress(character: string): InputEventKey {
  const event = new InputEventKey()
  event.keycode = character.toUpperCase().codePointAt(0) as Key
  event.unicode = character.codePointAt(0)!
  event.pressed = true
  return event
}

/** Splits the time between the script and the engine, also when an event runs inside a native call. */
class Clock {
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

class TimedHost extends SurfaceHost {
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

export default class DomProof extends Control {
  private host!: TimedHost
  private job!: Job
  private waiting: (() => void) | null = null
  private last = 0
  private delta = 0
  /** From an event to the update of Vue. */
  private waits: number[] = []
  private started = 0
  private readonly report: Record<string, unknown> = {}

  _ready(): void {
    this.started = now()
    this.run().catch((error: Error) => {
      this.say('error', `${error.message}\n${error.stack}`)
      this.finish(1)
    })
  }
  _process(): void {
    const time = now()
    this.delta = time - this.last
    this.last = time
    const { waiting } = this
    this.waiting = null
    waiting?.()
  }
  private frame(): Promise<void> {
    return new Promise((done) => (this.waiting = done))
  }
  private async frames(count: number): Promise<void> {
    for (let index = 0; index < count; index++) await this.frame()
  }
  private say(name: string, value: unknown): void {
    this.report[name] = value
    console.log(`[dom-proof] ${JSON.stringify({ [name]: value })}`)
  }
  private finish(code: number): void {
    const file = FileAccess.open(this.job.out ?? 'user://dom-proof-result.json', FileAccess.ModeFlags.WRITE)
    file?.store_string(JSON.stringify(this.report))
    file?.close()
    console.log('[dom-proof] end')
    if (!this.job.stay) this.get_tree().quit(code)
  }

  /** Runs a change, Vue's update and the encoding. Returns the time of the script and of the native call. */
  private async measure(change: () => void): Promise<[script: number, native: number]> {
    const { clock } = this.host
    clock.reset()
    clock.to('script')
    change()
    await nextTick()
    document._bridge.settle()
    this.host.flush()
    clock.to(null)
    return [clock.script, clock.native]
  }
  /** Counts the events of the engine and the updates of Vue after them, but not the wait between the two. */
  private watchEvents(): void {
    const { host } = this
    const { clock } = host
    const receive = host.onEvent!
    let waiting = false
    host.onEvent = (event) => {
      if (!waiting) {
        waiting = true
        const seen = now()
        // Runs before Vue's update, which the listener asks for later.
        void Promise.resolve().then(() => {
          this.waits.push(now() - seen)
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

  /** On a Mac the script gives the path of a job file. */
  private argument(): string {
    const list = OS.get_cmdline_user_args()
    return list.size() ? String(list.get(0)) : ''
  }

  private async run(): Promise<void> {
    this.job = { ...(readJson('res://bench/job.json') as Job), ...readJson('user://dom-proof.json'), ...readJson(this.argument()) }
    const { job } = this
    const window = DisplayServer.window_get_size()
    const [screenWidth, screenHeight] = [Number(window.x), Number(window.y)]
    const [width] = job.viewport
    const ratio = screenWidth / width
    const height = Math.round(screenHeight / ratio)
    this.host = createHost(new TimedHost(), this, job)
    this.host.batch.onFirst = null
    this.host.control.scale = new Vector2(ratio, ratio)
    document.documentElement.setAttribute('data-theme', 'light')
    document.attach(this.host, { width, height, pixelRatio: ratio, dark: false, reducedMotion: false, hover: false, safeArea: [0, 0, 0, 0] })
    this.say('device', { model: OS.get_model_name(), window: [screenWidth, screenHeight], ratio: Number(ratio.toFixed(3)), refresh: DisplayServer.screen_get_refresh_rate(), ready: Math.round(this.started) })
    await this.frames(3)
    for (const test of job.tests) {
      if (test === 'mount') await this.mount()
      else if (test === 'audio') await this.audio()
      else if (test === 'media') await this.media()
      else if (test === 'ime') await this.ime()
      else await this.interact(test)
      await this.frames(5)
    }
    this.say('memory', { static_mb: Math.round(Number(Performance.get_monitor(Performance.Monitor.MEMORY_STATIC)) / 1048576) })
    this.finish(0)
  }

  /** A whole page of 1,002 elements. `vue` is Vue without any host, so the difference is our part. */
  private async mount(): Promise<void> {
    const surface = this.host.control as CssSurface
    const times: Record<string, number[]> = { vue: [], script: [], native: [], layout: [], paint: [], unmount: [] }
    for (let round = 0; round < this.job.rounds; round++) {
      const rows = createRows()
      const bare = createNullRenderer().createApp(List as Component, { state: shallowReactive<PageState>({ open: true, chosen: -1, rows }) })
      const start = now()
      bare.mount({ parent: null })
      times.vue.push(now() - start)
      bare.unmount()

      const target = document.createElement('div')
      document.body.append(target)
      const app = createApp(List as Component, { state: shallowReactive<PageState>({ open: true, chosen: -1, rows }) })
      const [script, native] = await this.measure(() => void app.mount(target as never))
      times.script.push(script)
      times.native.push(native)
      const before = now()
      surface.update_layout()
      const laid = now()
      surface.paint()
      times.layout.push(laid - before)
      times.paint.push(now() - laid)
      await this.frames(2)
      const [off, offNative] = await this.measure(() => {
        app.unmount()
        target.remove()
      })
      times.unmount.push(off + offNative)
      await this.frame()
    }
    this.say('mount', { elements: ELEMENTS, ...Object.fromEntries(Object.entries(times).map(([name, values]) => [name, summary(values)])) })
  }

  /**
   * For a person or `adb`: two fields with `v-model`. Every event of the keyboard goes to the log, and so does the model.
   * Enter in the first field sends its text, except while text is being composed. Ends when `/end` is sent.
   */
  private async ime(): Promise<void> {
    const { batch } = this.host
    batch.onFirst = () => void Promise.resolve().then(() => this.host.flush())
    const line = ref('')
    const area = ref('')
    const sent = ref<string[]>([])
    const log = (event: Event): void => {
      const { type, target, data, key, isComposing } = event as InputEvent & KeyboardEvent
      console.log(`[dom-proof] ${JSON.stringify({ ime: { type, data, key, isComposing, value: (target as unknown as HTMLInputElement).value, line: line.value, area: area.value } })}`)
    }
    const types = ['compositionstart', 'compositionupdate', 'compositionend', 'beforeinput', 'input', 'change', 'keydown', 'focusin', 'focusout']
    const field = 'width:100%;height:56px;font-size:24px;border:1px solid #888'
    const target = document.createElement('div')
    document.body.append(target)
    const app = createApp(() => h('div', { style: 'padding:24px;font-size:24px' }, [
      withDirectives(h('input', { style: field, 'onUpdate:modelValue': (value: string) => (line.value = value), onKeydown: (event: KeyboardEvent) => {
        if (event.key !== 'Enter' || event.isComposing) return
        sent.value = [...sent.value, line.value]
        // As in a chat. A text that starts with `keep` stays, as in a search field.
        if (!line.value.startsWith('keep')) line.value = ''
      } }), [[vModelText, line.value]]),
      withDirectives(h('textarea', { style: field, 'onUpdate:modelValue': (value: string) => (area.value = value) }), [[vModelText, area.value]]),
      h('p', `line: ${line.value}`), h('p', `area: ${area.value}`), h('p', `sent: ${sent.value.join(' / ')}`),
    ]))
    app.mount(target as never)
    for (const type of types) document.addEventListener(type, log as never)
    while (!sent.value.includes('/end')) await this.frames(10)
    for (const type of types) document.removeEventListener(type, log as never)
    app.unmount()
    target.remove()
    this.host.flush()
    batch.onFirst = null
  }

  /** A large picture that a worker thread decodes, and a 3D sound in a `<godot-view>`. */
  private async media(): Promise<void> {
    const path = 'user://phone-test.png'
    Image.create_empty(2048, 2048, false, Image.Format.FORMAT_RGBA8).save_png(path)
    document.platform = { ...document.platform, loadImage: createImageLoader() }
    const image = document.createElement('img') as HTMLImageElement
    const view = document.createElement('godot-view') as GodotViewElement
    image.setAttribute('style', 'display: block; width: 100px')
    view.setAttribute('style', 'display: block; width: 100px; height: 100px')
    document.body.append(image, view)
    await this.frames(5)
    let failed = false
    image.addEventListener('error', () => (failed = true))
    const start = now()
    image.src = path
    let [longest, last] = [0, start]
    while (!image.complete && !failed && now() - start < 10000) {
      await this.frame()
      longest = Math.max(longest, now() - last)
      last = now()
    }
    const picture = { size: [image.naturalWidth, image.naturalHeight], ms: Math.round(now() - start), longestFrame: Math.round(longest) }
    const scene = new Node3D()
    scene.add_child(new Camera3D())
    scene.add_child(hummingPlayer())
    const scenes = new SceneView(scene)
    scenes.attach(view)
    const loudness = (): number => Math.round(AudioServer.get_bus_peak_volume_left_db(0, 0))
    const attached = now()
    while (loudness() < -60) {
      if (now() - attached > 5000) throw new Error('The sound of the scene is not heard')
      await this.frame()
    }
    this.say('media', { picture, sound: `${loudness()} dB` })
    scenes.dispose()
    image.remove()
    view.remove()
  }

  /** Whole sounds from the start to `ended`, by each kind of address. */
  private async audio(): Promise<void> {
    document.platform = { ...document.platform, loadAudio: createAudioLoader(this) }
    const wave = URL.createObjectURL(new Blob([silentWave(0.5)], { type: 'audio/wav' }))
    const mp3 = `data:audio/mpeg;base64,${btoa(String.fromCharCode(...silentMp3(0.5)))}`
    const found: Record<string, unknown> = {}
    for (const [name, address] of Object.entries({ 'MP3, http:': this.job.sound, 'MP3, data:': mp3, 'WAV, blob:': wave })) {
      if (!address) {
        found[name] = 'not tested, no server'
        continue
      }
      const audio = document.createElement('audio') as HTMLAudioElement
      const events: string[] = []
      for (const type of ['playing', 'ended', 'error']) audio.addEventListener(type, () => events.push(type))
      audio.src = address
      const start = now()
      await audio.play()
      while (!audio.ended && now() - start < 5000) await this.frame()
      await this.frames(3)
      if (events.join() !== 'playing,ended') throw new Error(`${name}: ${events.join()}`)
      found[name] = { events, seconds: Number(audio.duration.toFixed(2)), ms: Math.round(now() - start) }
    }
    URL.revokeObjectURL(wave)
    this.say('audio', found)
  }

  /**
   * The way of a key from the engine to Vue. The key goes through the input queue of Godot, as on a phone.
   * `frames` counts the pictures drawn between the event and the update of Vue: 0 is an update in the same frame.
   */
  private async delay(field: HTMLElement, page: Exposed): Promise<void> {
    const [wait, frames]: number[][] = [[], []]
    let answered = 0
    const onInput = (): void => {
      const seen = now()
      const drawn = Number(Engine.get_frames_drawn())
      void nextTick().then(() => {
        wait.push(now() - seen)
        frames.push(Number(Engine.get_frames_drawn()) - drawn)
        answered++
      })
    }
    field.addEventListener('input', onInput)
    field.focus()
    await this.frames(5)
    const text = 'Conversation number 12'
    for (const character of text) {
      Input.parse_input_event(keyPress(character))
      await this.frames(4)
    }
    field.removeEventListener('input', onInput)
    if (answered !== text.length || page.text !== text) throw new Error(`${answered} answers, the text arrived as ${page.text}`)
    this.say('delay', { wait: summary(wait), frames: summary(frames) })
  }

  private async interact(test: string): Promise<void> {
    const target = document.createElement('div')
    document.body.append(target)
    const rows = Array.from({ length: 4 }, createRows).flat().map((row, id) => ({ ...row, id, title: `Conversation number ${id + 1}` }))
    const app: App = createApp(Page as Component, { rows })
    const page = app.mount(target as never) as unknown as Exposed
    document._bridge.settle()
    this.host.flush()
    if (test === 'delay') {
      await this.frames(5)
      await this.delay(target.querySelector('[data-field]') as HTMLElement, page)
      DisplayServer.virtual_keyboard_hide()
      app.unmount()
      target.remove()
      this.host.flush()
      return
    }
    const receive = this.host.onEvent
    this.watchEvents()
    this.waits = []
    await this.frames(5)
    const [script, native, frame]: number[][] = [[], [], []]
    /** One frame with a change in it. */
    const step = async (change: () => void): Promise<void> => {
      const { clock } = this.host
      clock.reset()
      change()
      await this.frame()
      script.push(clock.script)
      native.push(clock.native)
      frame.push(this.delta)
    }
    if (test.startsWith('scroll')) {
      // `scroll` moves like a slow finger, `scroll-120` like a fling: CSS pixels for each frame.
      const distance = Number(test.split('-')[1] ?? 24)
      for (let index = 0; index < this.job.frames; index++) await step(() => (page.list.scrollTop += distance))
      if (page.list.scrollTop < distance * 10) throw new Error('The list did not scroll')
    } else if (test === 'type') {
      const field = target.querySelector('[data-field]') as HTMLElement
      field.focus()
      await this.frames(5)
      for (const character of 'Conversation number 12') {
        const event = keyPress(character)
        await step(() => this.get_viewport().push_input(event, true))
        await this.frames(2)
      }
      if (page.text !== 'Conversation number 12') throw new Error(`The text arrived as ${page.text}`)
      field.blur()
      DisplayServer.virtual_keyboard_hide()
    } else if (test === 'dialog') {
      const surface = this.host.control as CssSurface
      const layout: number[] = []
      for (let round = 0; round < this.job.rounds; round++) {
        const [own, call] = await this.measure(() => page.show())
        const start = now()
        surface.update_layout()
        surface.paint()
        layout.push(now() - start)
        script.push(own)
        native.push(call)
        await this.frame()
        await this.frame()
        frame.push(this.delta)
        if (!document.canHandleBack) throw new Error('The dialog is not open')
        document.handleBack()
        await this.frames(10)
      }
      this.say('dialog-layout-paint', summary(layout))
    } else throw new Error(`Unknown test ${test}`)
    this.host.onEvent = receive
    const total = frame.reduce((sum, value) => sum + value, 0)
    this.say(test, { script: summary(script), native: summary(native), frame: summary(frame), wait: summary(this.waits), fps: Number(((1000 * frame.length) / total).toFixed(1)) })
    app.unmount()
    target.remove()
    this.host.flush()
  }
}
