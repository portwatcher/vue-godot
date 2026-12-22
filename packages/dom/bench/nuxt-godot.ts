// The Nuxt app of `bench/nuxt` on the engine, with the APIs of `@vue-godot/browser` and real taps.
import './browser'
import { document } from '../src/install'
import { SurfaceHost } from '@vue-godot/css/host'
import { Control, FileAccess, InputEventScreenTouch, OS, Vector2 } from 'godot'
import type { HTMLElement } from '../src/index'
import { createHost, type SurfaceJob } from './hosts'
import { checkLinks } from './nuxt-checks.mjs'

export default class NuxtProof extends Control {
  _ready(): void {
    this.run().catch((error: Error) => {
      console.error(`${error.message}\n${error.stack}`)
      this.get_tree().quit(1)
    })
  }
  private readonly wait = (time: number): Promise<void> => new Promise((done) => setTimeout(done, time))
  private readonly press = async (element: HTMLElement): Promise<void> => {
    const { x, y, width, height } = element.getBoundingClientRect()
    for (const pressed of [true, false]) {
      const event = new InputEventScreenTouch()
      event.position = new Vector2(x + width / 2, y + height / 2)
      event.pressed = pressed
      this.get_viewport().push_input(event, true)
      await this.wait(30)
    }
  }
  private async run(): Promise<void> {
    const job = JSON.parse(FileAccess.get_file_as_string(OS.get_cmdline_user_args().get(0))) as SurfaceJob & { out: string }
    const [width, height] = job.viewport
    document.attach(createHost(new SurfaceHost(), this, job), { width, height, pixelRatio: 1, dark: false, reducedMotion: false, hover: false, safeArea: [0, 0, 0, 0] })
    // `nuxt-client` is the entry file of the build.
    // @ts-expect-error It has no types.
    const checks = await checkLinks({ document, wait: this.wait, press: this.press, start: () => import('nuxt-client') })
    const file = FileAccess.open(job.out, FileAccess.ModeFlags.WRITE)
    file.store_string(JSON.stringify({ checks }))
    file.close()
    this.get_tree().quit(0)
  }
}
