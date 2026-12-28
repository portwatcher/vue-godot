// An app in the window of the test, and a person with a mouse, a keyboard and fingers.
import '@vue-godot/browser/register'
import { htmlPlugin, type HtmlPluginOptions } from '@vue-godot/html'
import { createApp } from '@vue-godot/runtime-tscn'
import type { VNodeChild } from '@vue/runtime-core'
import { Camera3D, Control, type Node } from 'godot'
import { Player, root } from '../../../browser/test/runtime/screen-3d-world'

export class MountedApp {
  readonly player = new Player(new Camera3D())
  private readonly parent = new Control()
  private readonly app

  constructor(render: () => VNodeChild, options: HtmlPluginOptions = {}) {
    root().add_child(this.parent)
    this.app = createApp({ render })
    this.app.use(htmlPlugin, options)
    this.app.mount(this.parent)
  }

  /** The first node of the app. */
  get node(): Node {
    return this.parent.get_child(0)
  }

  close(): void {
    this.app.unmount()
    this.parent.queue_free()
    this.player.camera.free()
  }
}
