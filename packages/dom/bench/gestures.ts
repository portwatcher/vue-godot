// What arrives from a wheel, a finger and two fingers, and how far the page goes. `scripts/gestures.mjs` sends them to an Android device.
import './browser'
import { document } from '../src/install'
import { SurfaceHost } from '@vue-godot/css/host'
import { Control, FileAccess, type InputEvent, InputEventMouseButton, InputEventPanGesture, InputEventScreenDrag, InputEventScreenTouch, Vector2 } from 'godot'
import { createHost, type SurfaceJob } from './hosts'

/** As Chrome on a screen with 420 dots per inch. */
const RATIO = 420 / 160

export default class Gestures extends Control {
  private readonly say = (kind: string, data: Record<string, unknown> = {}): void => console.log(`GESTURE ${JSON.stringify({ kind, ...data })}`)
  private top = 0
  private still = 0

  _ready(): void {
    const window = this.get_window()!
    window.content_scale_factor = RATIO
    const { x: width, y: height } = this.get_viewport_rect().size
    const job = JSON.parse(FileAccess.get_file_as_string('res://bench/job.json')) as SurfaceJob
    const host = createHost(new SurfaceHost(), this, job)
    host.control.size = new Vector2(width, height)
    document.attach(host, { width, height, pixelRatio: RATIO, dark: false, reducedMotion: false, hover: false, safeArea: [0, 0, 0, 0] })
    document.body.innerHTML = Array.from({ length: 300 }, (_, row) => `<button style="display:block;width:100%;height:60px">Row ${row}</button>`).join('')
    for (const type of ['wheel', 'click', 'pointerdown', 'pointerup', 'pointercancel', 'touchend'] as const) {
      document.addEventListener(type, (event) => {
        const { deltaY, pointerId } = event as unknown as { deltaY?: number; pointerId?: number }
        this.say(type, { deltaY, pointerId })
      })
    }
    this.say('ready', { width, height, scale: (this.get_viewport()!.get_final_transform()).get_scale().y })
  }
  _input(event: InputEvent): void {
    if (event instanceof InputEventPanGesture) this.say('godot pan', { y: event.delta.y, id: String(event.get_instance_id()) })
    else if (event instanceof InputEventMouseButton && event.pressed && event.button_index > 3) this.say('godot wheel', { button: event.button_index, factor: event.factor })
    else if (event instanceof InputEventScreenDrag) this.say('godot drag', { index: event.index, y: event.relative.y })
    else if (event instanceof InputEventScreenTouch) this.say('godot touch', { index: event.index, pressed: event.pressed })
  }
  _process(): void {
    const { scrollTop } = document.documentElement
    this.still = scrollTop === this.top ? this.still + 1 : 0
    this.top = scrollTop
    if (this.still === 15) this.say('rest', { top: scrollTop })
  }
}
