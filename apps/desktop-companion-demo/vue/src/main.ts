import { installBrowserAPIs } from '@vue-godot/browser'
import { installDesktop } from '@vue-godot/desktop'
import { desktopPlugin } from '@vue-godot/desktop/vue'
import { createApp } from '@vue-godot/runtime-tscn'
import { Control } from 'godot'
import App from './App.vue'
import { startAutomation } from './automation'
import { KEYCHAIN_SERVICE } from './store'

installBrowserAPIs()

export default class DesktopCompanionDemo extends Control {
  private app: ReturnType<typeof createApp> | null = null
  private stopAutomation: (() => void) | null = null

  _ready() {
    installDesktop({ secureStorageService: KEYCHAIN_SERVICE })
    const app = createApp(App)
    app.use(desktopPlugin)
    app.mount(this)
    this.app = app
    this.stopAutomation = startAutomation()
  }

  _exit_tree() {
    this.stopAutomation?.()
    this.app?.unmount()
    this.app = null
  }
}
