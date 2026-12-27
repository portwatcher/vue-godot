import type { SurfaceHost } from '@vue-godot/css/host'
import { PageScreen3D, type PageScreen3DOptions } from '@vue-godot/dom/godot'
import { createWindowApp } from '@vue-godot/dom/vue'
import { ClassDB, FileAccess } from 'godot'
import type { Component } from 'vue'

/** Whether the project has the add-on of @vue-godot/css. `npm run prepare:addons` puts it there. */
export const hasPages = (): boolean => ClassDB.class_exists('CssSurface')

// `vite.config.ts` writes these files.
const file = (name: string): Uint8Array => new Uint8Array(FileAccess.get_file_as_bytes(`res://dist/${name}`).to_array_buffer())

const prepareWith = (sheet: string) => (host: SurfaceHost): void => {
  host.addFont('Inter Variable', file('inter.bin'))
  host.loadTable(file('html.vgcss'), 'user-agent')
  host.loadTable(file(sheet))
}

export interface Page {
  screen: PageScreen3D
  close(): void
}

/** A page on a screen, with a CSS file that `vite.config.ts` compiled. Add `screen.node` to the scene. */
export function openPage(component: Component, sheet: string, options: Omit<PageScreen3DOptions, 'prepare'>, props?: Record<string, unknown>): Page {
  const screen = new PageScreen3D({ prepare: prepareWith(sheet), ...options })
  const app = createWindowApp(screen.document, component, props)
  app.mount(screen.document.body)
  return {
    screen,
    close() {
      app.unmount()
      screen.dispose()
    },
  }
}
