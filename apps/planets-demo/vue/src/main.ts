import { installBrowserAPIs } from '@vue-godot/browser'
import { createHtmlStyleContext, htmlPlugin, refreshHtmlStyleContextViewport, registerFontFamily } from '@vue-godot/html'
import { createApp } from '@vue-godot/runtime-tscn'
import { Callable, Control, DisplayServer, OS } from 'godot'
import App from './App.vue'
import './app.css'
import { runFrame } from './frames'
import { theme } from './theme'
import { startTour } from './tour'

installBrowserAPIs()
registerFontFamily('Inter', './fonts/inter-medium.tres')
registerFontFamily('Inter Bold', './fonts/inter-bold.tres')

/** One unit is as large on a phone as in a window: 1/160 inch on Android, a point on iOS and macOS. */
function pixelsPerUnit(): number {
  const wanted = Number(OS.get_environment('PLANETS_SCALE'))
  if (wanted) return wanted
  return OS.get_name() === 'Android' ? DisplayServer.screen_get_dpi() / 160 : DisplayServer.screen_get_scale()
}

export default class Root extends Control {
  private app: ReturnType<typeof createApp> | null = null

  _ready() {
    const window = this.get_window()
    window.content_scale_factor = pixelsPerUnit()
    this.theme = theme()

    const styleContext = createHtmlStyleContext()
    window.size_changed.connect(Callable.create(() => refreshHtmlStyleContextViewport(styleContext)))

    this.app = createApp(App)
    this.app.use(htmlPlugin, { styleContext })
    this.app.mount(this)

    if (OS.get_cmdline_user_args().has('tour')) startTour(this)
    if (Number(OS.get_environment('VUE_GODOT_SMOKE'))) void import('./smoke').then(({ runSmoke }) => runSmoke(this))
  }

  _process(delta: number) {
    runFrame(delta)
  }

  _exit_tree() {
    this.app?.unmount()
    this.app = null
  }
}
