/// <reference types="@vue-godot/css/client" />
import inter from '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2'
import type { SurfaceHost } from '@vue-godot/css/host'
import { PageScreen3D, type PageScreen3DOptions } from '@vue-godot/dom/godot'
import { createWindowApp } from '@vue-godot/dom/vue'
import { ClassDB, Marshalls } from 'godot'
import type { Component } from 'vue'

/** Whether the project has the add-on of @vue-godot/css. `npm run prepare:addons` puts it there. */
export const hasPages = (): boolean => ClassDB.class_exists('CssSurface')

// Vite puts the file into the code, as `data:font/woff2;base64,…`.
const font = (): Uint8Array => new Uint8Array(Marshalls.base64_to_raw(inter.slice(inter.indexOf(',') + 1)).to_array_buffer())

export interface Page {
  screen: PageScreen3D
  close(): void
}

/** A page on a screen, with the styles of `import loadStyles from './page.css?table'`. Add `screen.node` to the scene. */
export function openPage(component: Component, loadStyles: (host: SurfaceHost) => void, options: Omit<PageScreen3DOptions, 'prepare'>, props?: Record<string, unknown>): Page {
  const prepare = (host: SurfaceHost): void => {
    host.addFont('Inter Variable', font())
    loadStyles(host)
  }
  const screen = new PageScreen3D({ prepare, ...options })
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
