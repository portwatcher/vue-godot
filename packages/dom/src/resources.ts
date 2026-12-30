import { queueTask, warn } from './env.js'
import { Event } from './events.js'
import { reflect } from './reflect.js'
import { HTMLElement } from './tree.js'

/** `<link>` and `<script>`: a page puts them into its head and waits for `load` or `error`. */
abstract class HTMLResourceElement extends HTMLElement {
  private told = false
  /** The event for this element, or null when browsers send none. */
  abstract _answer(): 'load' | 'error' | null

  /** @internal */
  override _inserted(): void {
    if (this.told || !this.isConnected) return
    const type = this._answer()
    if (!type) return
    this.told = true
    // Later, because a page adds its listeners after the element.
    queueTask(() => this.dispatchEvent(new Event(type)))
  }
}

/** The kinds of link that load something. */
const LOADED = /(?:^|\s)(?:stylesheet|modulepreload|preload|prefetch)(?:\s|$)/i

/**
 * `<link>`. The build has put all styles and chunks into the app, so there is nothing to load, and the page hears so.
 * Vite waits for this event before it shows an async component.
 */
export class HTMLLinkElement extends HTMLResourceElement {
  declare href: string
  declare rel: string
  declare as: string
  declare media: string
  declare type: string
  declare crossOrigin: string
  /** Tells a page that it need not fetch its own chunks first. The helper of Vite asks before it does so. */
  get relList(): { supports(token: string): boolean } {
    return { supports: (token) => LOADED.test(token) }
  }
  override _answer(): 'load' | null {
    return this.hasAttribute('href') && LOADED.test(this.rel) ? 'load' : null
  }
}

/** `<script>` never runs. One with an address gets `error`, so that a page does not wait for ever. */
export class HTMLScriptElement extends HTMLResourceElement {
  declare src: string
  declare type: string
  declare async: boolean
  declare defer: boolean
  declare crossOrigin: string
  override _answer(): 'error' | null {
    if (!this.hasAttribute('src')) return null
    warn(`A <script> does not run: ${this.src}`)
    return 'error'
  }
}
reflect('string', [HTMLLinkElement], 'href rel as media type crossOrigin')
reflect('string', [HTMLScriptElement], 'src type crossOrigin')
reflect('boolean', [HTMLScriptElement], 'async defer')
