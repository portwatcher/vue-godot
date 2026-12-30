import './platform'
import { htmlPlugin } from '@vue-godot/html'
import { createApp } from '@vue-godot/runtime-tscn'
import { type Camera3D, type InputEvent, Node3D, OS } from 'godot'
import App from './App.vue'
import { handle, walk } from './player'
import type { View } from './smoke'

export default class Root extends Node3D {
  private app: ReturnType<typeof createApp> | null = null
  private camera: Camera3D | null = null

  _ready() {
    if (OS.get_environment('SCREEN_3D_BENCH')) {
      void import('./bench/bench').then(({ runBench }) => runBench(this))
      return
    }
    this.app?.unmount()
    const app = createApp(App)
    app.use(htmlPlugin)
    const view = app.mount(this) as unknown as View
    this.app = app
    this.camera = view.camera
    if (Number(OS.get_environment('VUE_GODOT_SMOKE'))) void import('./smoke').then(({ runSmoke }) => runSmoke(view))
  }

  _process(delta: number) {
    if (this.camera) walk(this.camera, delta)
  }

  _unhandled_input(event: InputEvent) {
    if (this.camera) handle(event, this.camera)
  }

  _exit_tree() {
    this.camera = null
    this.app?.unmount()
    this.app = null
  }
}
