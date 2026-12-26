import {
  Screen3D,
  type Screen3DOptions,
  type Screen3DSettings,
  type ScreenContent,
} from '@vue-godot/browser/screen-3d'
import type { Environment } from '@vue-godot/css'
import { SurfaceHost } from '@vue-godot/css/host'
import { type MeshInstance3D, Rect2, Vector2, type Vector3 } from 'godot'
import { Document } from '../document.js'

/** What `configure()` can change later. */
export interface PageScreen3DSettings extends Screen3DSettings {
  /** `prefers-color-scheme` of the page. Default false. */
  dark?: boolean
  /** `prefers-reduced-motion` of the page. Default false. */
  reducedMotion?: boolean
  /** `(hover: hover)` of the page. Lists open beside their control then, and not as a sheet. Default true. */
  hover?: boolean
}

export interface PageScreen3DOptions extends PageScreen3DSettings, Omit<Screen3DOptions, 'content' | 'viewport'> {
  /** Gives the engine the fonts and the compiled CSS, before it shows the page. */
  prepare: (host: SurfaceHost) => void
  /** The page. Default is a new document with the `platform` of the global one. */
  document?: Document
}

type PageSettings = Pick<Environment, 'dark' | 'reducedMotion' | 'hover'>
/** `undefined` brings a default back. */
const complete = ({ dark = false, reducedMotion = false, hover = true }: Partial<PageSettings>): PageSettings => ({ dark, reducedMotion, hover })

/** A new document can load the same pictures and sounds as the page of the window. */
function createDocument(): Document {
  const page = new Document()
  const { document } = globalThis as { document?: unknown }
  if (document instanceof Document) page.platform = document.platform
  return page
}

/**
 * A page on a mesh in the 3D world, such as the picture of a television. Mount an app in `document.body`
 * and add `node` to the scene. The mouse, touches, the wheel and the keys work on it. The size of the page is
 * `resolution`: `vw`, `vh`, `innerWidth` and media queries mean this screen. Call `dispose()` at the end.
 */
export class PageScreen3D {
  readonly document: Document
  readonly host = new SurfaceHost()
  /** The mesh and its input. */
  readonly screen: Screen3D
  private page: PageSettings
  private isDisposed = false

  constructor(options: PageScreen3DOptions) {
    const { prepare, document = createDocument(), dark, reducedMotion, hover, ...settings } = options
    this.document = document
    this.page = complete({ dark, reducedMotion, hover })
    const { host } = this
    const { _bridge: bridge } = document
    const content: ScreenContent = {
      isTyping: () => bridge.usesKeys,
      hasFocus: () => bridge.active !== null,
      hasOpenLayer: () => document.canHandleBack,
      layerClosed: () => bridge.forgetKeys(),
      closeLayers: () => bridge.closeLists(),
      blur: () => bridge.host?.blur(),
      caret: () => {
        const caret = host.getCaretRect()
        return caret && new Rect2(new Vector2(caret.x, caret.y), new Vector2(caret.width, caret.height))
      },
      // Also when the scene of the screen ends.
      ended: () => this.dispose(),
    }
    const screen = (this.screen = new Screen3D({ ...settings, content }))
    screen.viewport.add_child(host.control)
    prepare(host)
    document.attach(host, this.environment())
    bridge.screen = {
      keysChanged: () => {
        // A page that gives the keys back while its dialog is open does not ask for them again.
        if (bridge.usesKeys || screen.hasKeyboard) screen.updateKeyboard()
      },
      pictureChanged: () => screen.redraw(),
    }
  }

  /** The `MeshInstance3D` with the picture. */
  get node(): MeshInstance3D {
    return this.screen.node
  }

  /** Changes some of the settings. `undefined` brings a default back. */
  configure(changes: PageScreen3DSettings): void {
    const { dark, reducedMotion, hover, ...settings } = { ...this.page, ...changes }
    this.page = complete({ dark, reducedMotion, hover })
    this.screen.configure(settings)
    const before = this.document._window.environment
    const { width, height, pixelRatio, ...page } = this.environment()
    if (width !== before.width || height !== before.height || pixelRatio !== before.pixelRatio || page.dark !== before.dark || page.reducedMotion !== before.reducedMotion || page.hover !== before.hover) {
      this.document.setEnvironment({ width, height, pixelRatio, ...page })
    }
  }

  /** The keys go back to the game, and open lists close. */
  releaseKeyboard(): void {
    this.screen.releaseKeyboard()
  }

  /** The place in the world of a point of the page; `null` where the mesh does not show it. */
  toWorld(x: number, y: number): Vector3 | null {
    return this.screen.toWorld(x, y)
  }

  /** Unmount the app before. The document stays usable. */
  dispose(): void {
    if (this.isDisposed) return
    this.isDisposed = true
    // First: this gives the keys back while the page can still hear it.
    this.screen.dispose()
    this.document._bridge.screen = null
    this.document.detach()
    this.host.dispose()
  }

  private environment(): Environment {
    const { resolution, pixelRatio } = this.screen
    return { width: resolution[0], height: resolution[1], pixelRatio, ...this.page, safeArea: [0, 0, 0, 0] }
  }
}
