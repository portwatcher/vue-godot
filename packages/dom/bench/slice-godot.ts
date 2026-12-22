import './browser'
import { document } from '../src/install'
import { Control, FileAccess, type InputEvent, InputEventKey, InputEventScreenTouch, Key, OS, Vector2 } from 'godot'
import { createSurface, type SurfaceJob, SurfaceHost } from './hosts'
import { type Input, runScenario } from './scenario'

const KEYS = { Backspace: Key.KEY_BACKSPACE, Tab: Key.KEY_TAB, Escape: Key.KEY_ESCAPE, Enter: Key.KEY_ENTER }

export default class SliceProof extends Control {
  private waiting: { frames: number; done: () => void } | null = null

  _ready(): void {
    this.run().catch((error: Error) => {
      console.error(`${error.message}\n${error.stack}`)
      this.get_tree().quit(1)
    })
  }
  _process(): void {
    const { waiting } = this
    if (!waiting || --waiting.frames > 0) return
    this.waiting = null
    waiting.done()
  }
  private frames(frames: number): Promise<void> {
    return new Promise((done) => (this.waiting = { frames, done }))
  }

  /** Input goes in where Godot itself puts the input of the window. */
  private async send(...events: InputEvent[]): Promise<void> {
    for (const event of events) this.get_viewport().push_input(event, true)
    await this.frames(3)
  }
  private readonly input: Input = {
    tap: (x, y) => this.send(...[true, false].map((pressed) => {
      const event = new InputEventScreenTouch()
      event.position = new Vector2(x, y)
      event.pressed = pressed
      return event
    })),
    type: async (text) => {
      for (const character of text) {
        const event = new InputEventKey()
        event.keycode = character.toUpperCase().codePointAt(0) as Key
        event.unicode = character.codePointAt(0)!
        event.pressed = true
        await this.send(event)
      }
    },
    key: (name) => this.send(...[true, false].map((pressed) => {
      const event = new InputEventKey()
      event.keycode = event.physical_keycode = KEYS[name]
      event.pressed = pressed
      return event
    })),
  }

  private async run(): Promise<void> {
    const job = JSON.parse(FileAccess.get_file_as_string(OS.get_cmdline_user_args().get(0))) as SurfaceJob & { out: string; picture: string }
    const host = new SurfaceHost(createSurface(this, job))
    document.documentElement.setAttribute('data-theme', 'light')
    document.attach(host, {
      width: job.viewport[0], height: job.viewport[1], pixelRatio: 1, dark: false, reducedMotion: false, hover: false, safeArea: [0, 0, 0, 0],
    })
    await this.frames(2)
    const snapshots = await runScenario(document as unknown as Document, this.input)
    const file = FileAccess.open(job.out, FileAccess.ModeFlags.WRITE)
    file.store_string(JSON.stringify(snapshots))
    file.close()
    document.documentElement.scrollTop = 0
    await this.frames(4)
    this.get_viewport().get_texture().get_image().save_png(job.picture)
    this.get_tree().quit(0)
  }
}
