import { installAndroid } from '@vue-godot/android'
import { installBrowserAPIs } from '@vue-godot/browser'
import { htmlPlugin } from '@vue-godot/html'
import { createApp } from '@vue-godot/runtime-tscn'
import { Control } from 'godot'
import App from './App.vue'
import { report } from './report'

installBrowserAPIs()

export default class AndroidDemo extends Control {
  private app: ReturnType<typeof createApp> | null = null

  _ready() {
    const android = installAndroid()
    const states = Object.values(android.statuses()).map(({ capability, state }) => `${capability} ${state}`)
    report('installed', { version: android.nativeVersion, states })
    const app = createApp(App)
    app.use(htmlPlugin)
    app.mount(this)
    this.app = app
  }

  _exit_tree() {
    this.app?.unmount()
    this.app = null
  }
}
