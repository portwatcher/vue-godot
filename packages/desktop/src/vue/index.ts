// @vue-godot/desktop/vue — components, directive and composables.
import type { App } from '@vue/runtime-core'
import { DesktopWindow } from './DesktopWindow.js'
import { vHitArea } from './directives.js'
import { TrayIcon, TrayMenuCheckbox, TrayMenuItem, TrayMenuSeparator, TraySubmenu } from './TrayIcon.js'

export { DESKTOP_WINDOW_KEY, DesktopWindow, useDesktopWindowContext } from './DesktopWindow.js'
export type { DesktopWindowContext } from './DesktopWindow.js'
export { TrayIcon, TrayMenuCheckbox, TrayMenuItem, TrayMenuSeparator, TraySubmenu } from './TrayIcon.js'
export { vHitArea } from './directives.js'
export { useDesktopWindow, useGlobalHotkey, useHitRegion, usePowerPolicy, useTrayIcon } from './composables.js'
export { DESKTOP_COMPONENT_TAGS } from '../tags.js'

/** app.use(desktopPlugin): registers the components and v-hit-area globally. */
export const desktopPlugin = {
  install(app: App): void {
    app.component('DesktopWindow', DesktopWindow)
    app.component('TrayIcon', TrayIcon)
    app.component('TrayMenuItem', TrayMenuItem)
    app.component('TrayMenuCheckbox', TrayMenuCheckbox)
    app.component('TrayMenuSeparator', TrayMenuSeparator)
    app.component('TraySubmenu', TraySubmenu)
    app.directive('hit-area', vHitArea)
  },
}
