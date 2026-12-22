import './browser'
import { document } from '../src/install'
import { SurfaceHost } from '@vue-godot/css/host'
import { Control, FileAccess, type InputEvent, InputEventKey, InputEventScreenDrag, InputEventScreenTouch, Key, OS, Vector2 } from 'godot'
import type { NodeId } from '../../css/dist'
import { createImageLoader } from '../src/godot'
import { runChecks } from './checks'
import { createHost, type SurfaceJob } from './hosts'
import { type Input, PAGES, type PageName, runScenario, type Snapshot } from './scenario'

const KEYS: Record<string, Key> = {
  Backspace: Key.KEY_BACKSPACE, Tab: Key.KEY_TAB, Escape: Key.KEY_ESCAPE, Enter: Key.KEY_ENTER, ArrowRight: Key.KEY_RIGHT, ArrowUp: Key.KEY_UP, ArrowDown: Key.KEY_DOWN,
}

/** The engine has no `setTexture` and `setControl` yet. This one remembers them and puts a control on its box. */
export class TestHost extends SurfaceHost {
  readonly textures = new Map<NodeId, object>()
  readonly controls = new Map<NodeId, Control>()
  override setTexture(id?: NodeId, texture?: object | null): void {
    if (texture) this.textures.set(id!, texture)
    else this.textures.delete(id!)
  }
  override setControl(id?: NodeId, control?: object | null): void {
    const old = this.controls.get(id!)
    if (old) this.control.remove_child(old)
    this.controls.delete(id!)
    if (!control) return
    this.controls.set(id!, control as Control)
    this.control.add_child(control as Control)
  }
  place(): void {
    for (const [id, control] of this.controls) {
      const box = this.getRect(id)
      control.visible = box !== null
      if (!box) continue
      control.position = new Vector2(box.x, box.y)
      control.size = new Vector2(box.width, box.height)
    }
  }
}

export default class SliceProof extends Control {
  private waiting: { frames: number; done: () => void }[] = []
  private host: TestHost | null = null

  _ready(): void {
    this.run().catch((error: Error) => {
      console.error(`${error.message}\n${error.stack}`)
      this.get_tree().quit(1)
    })
  }
  _process(): void {
    this.host?.place()
    const { waiting } = this
    this.waiting = waiting.filter((entry) => --entry.frames > 0)
    for (const { frames, done } of waiting) if (frames <= 0) done()
  }
  private readonly frames = (frames: number): Promise<void> => new Promise((done) => this.waiting.push({ frames, done }))

  /** Input goes in where Godot itself puts the input of the window. */
  private async send(...events: InputEvent[]): Promise<void> {
    for (const event of events) this.get_viewport().push_input(event, true)
    await this.frames(3)
  }
  private touch(x: number, y: number, pressed: boolean): InputEvent {
    const event = new InputEventScreenTouch()
    event.position = new Vector2(x, y)
    event.pressed = pressed
    return event
  }
  private environment(width: number, height: number): void {
    const environment = { width, height, pixelRatio: 1, dark: false, reducedMotion: false, hover: false, safeArea: [0, 0, 0, 0] as [number, number, number, number] }
    if (document._bridge.host) document.setEnvironment(environment)
    else document.attach(this.host!, environment)
  }
  private readonly input: Input = {
    tap: (x, y) => this.send(this.touch(x, y, true), this.touch(x, y, false)),
    drag: async (fromX, fromY, toX, toY) => {
      await this.send(this.touch(fromX, fromY, true))
      for (let step = 1; step <= 4; step++) {
        const event = new InputEventScreenDrag()
        event.position = new Vector2(fromX + ((toX - fromX) * step) / 4, fromY + ((toY - fromY) * step) / 4)
        event.relative = new Vector2((toX - fromX) / 4, (toY - fromY) / 4)
        await this.send(event)
      }
      await this.send(this.touch(toX, toY, false))
    },
    resize: async (width, height) => {
      this.environment(width, height)
      await this.frames(3)
    },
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
    const job = JSON.parse(FileAccess.get_file_as_string(OS.get_cmdline_user_args().get(0))) as SurfaceJob & { out: string; picture: string; address: string }
    this.host = createHost(new TestHost(), this, job)
    document.platform = { loadImage: createImageLoader({ directory: 'user://slice-images' }) }
    document.documentElement.setAttribute('data-theme', 'light')
    this.environment(...job.viewport)
    await this.frames(2)
    const snapshots: Partial<Record<PageName, Snapshot[]>> = {}
    for (const page of Object.keys(PAGES) as PageName[]) {
      document.documentElement.scrollTop = 0
      snapshots[page] = await runScenario(document as unknown as Document, this.input, page, { address: job.address })
    }
    const checks = await runChecks({ document, host: this.host, input: this.input, frames: this.frames, viewport: this.get_viewport(), address: job.address, picture: job.picture })
    const file = FileAccess.open(job.out, FileAccess.ModeFlags.WRITE)
    file.store_string(JSON.stringify({ snapshots, checks }))
    file.close()
    this.get_tree().quit(0)
  }
}
