import { document } from '../src/install'
import { Control, FileAccess, OS } from 'godot'
import { createSurface, type SurfaceJob, SurfaceHost } from './hosts'
import { runScenario } from './scenario'

export default class SliceProof extends Control {
  _ready(): void {
    this.run().catch((error: Error) => {
      console.error(`${error.message}\n${error.stack}`)
      this.get_tree().quit(1)
    })
  }
  private async run(): Promise<void> {
    const job = JSON.parse(FileAccess.get_file_as_string(OS.get_cmdline_user_args().get(0))) as SurfaceJob & { out: string; picture: string }
    const surface = createSurface(this, job)
    const host = new SurfaceHost(surface)
    document.documentElement.setAttribute('data-theme', 'light')
    document.attach(host, {
      width: job.viewport[0], height: job.viewport[1], pixelRatio: 1, dark: false, reducedMotion: false, hover: false, safeArea: [0, 0, 0, 0],
    })
    // The engine has no events yet, so the proof sends the `click` that it will send.
    const press = (element: unknown): void => {
      const target = (element as { _id: number })._id
      host.onEvent?.({ type: 'click', target, related: 0, pointerId: 1, pointerType: 'touch', x: 0, y: 0, button: 0, buttons: 0, detail: 1, alt: false, ctrl: false, meta: false, shift: false })
    }
    const snapshots = await runScenario(document as unknown as Parameters<typeof runScenario>[0], press)
    host.flush()
    surface.update_layout()
    surface.paint()
    const file = FileAccess.open(job.out, FileAccess.ModeFlags.WRITE)
    file.store_string(JSON.stringify(snapshots))
    file.close()
    let frames = 0
    this._process = () => {
      if (++frames < 4) return
      this.get_viewport().get_texture().get_image().save_png(job.picture)
      this.get_tree().quit(0)
    }
  }
  _process(): void {}
}
