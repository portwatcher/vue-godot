/** Vue in a further window. The first window needs nothing of this: there `createApp` of Vue is right. */
import { type App, type Component, createRenderer, inject, type InjectionKey, nodeOps, patchProp, type Renderer, type RendererOptions } from 'vue'
import type { Document } from './document.js'
import { type Element, type Node, SVG_NS, SVGElement } from './tree.js'
import type { DocumentWindow } from './window.js'

type Options = RendererOptions<Node, Element>
const MATHML_NS = 'http://www.w3.org/1998/Math/MathML'
const WINDOW: InjectionKey<DocumentWindow> = Symbol('window')
const renderers = new WeakMap<Document, Renderer<Element>>()

/** Vue reads the global `document` once, when it is loaded. So each further document needs a renderer of its own. */
function rendererOf(document: Document): Renderer<Element> {
  const known = renderers.get(document)
  if (known) return known
  const renderer = createRenderer<Node, Element>({
    // The types of Vue name the classes of a browser.
    ...(nodeOps as unknown as Options),
    patchProp: patchProp as unknown as Options['patchProp'],
    createElement(tag, namespace, _is, props) {
      const element =
        namespace === 'svg' ? document.createElementNS(SVG_NS, tag) : namespace === 'mathml' ? document.createElementNS(MATHML_NS, tag) : document.createElement(tag)
      // Before the options arrive, as Vue does it.
      if (tag === 'select' && props?.multiple != null) element.setAttribute('multiple', props.multiple)
      return element
    },
    createText: (text) => document.createTextNode(text),
    createComment: (text) => document.createComment(text),
    querySelector: (selector) => document.querySelector(selector),
  })
  renderers.set(document, renderer)
  return renderer
}

/** `createApp` for a document other than the first one: its elements, `<Teleport to="body">` and `useWindow()` belong to that window. */
export function createWindowApp(document: Document, root: Component, props?: Record<string, unknown> | null): App<Element> {
  const app = rendererOf(document).createApp(root, props)
  const { mount } = app
  app.mount = (target: Element | string) => {
    const container = typeof target === 'string' ? document.querySelector(target) : target
    if (!container) throw new Error(`This window has no element for the selector ${String(target)}`)
    container.textContent = ''
    const instance = mount(container, false, container instanceof SVGElement ? 'svg' : undefined)
    container.removeAttribute('v-cloak')
    container.setAttribute('data-v-app', '')
    return instance
  }
  return app.provide(WINDOW, document.defaultView)
}

/**
 * The window of the app that this component belongs to. Call it in `setup`, before the first `await`, and
 * read `view.innerWidth`, `view.document` and the others from it at any time.
 */
export function useWindow(): DocumentWindow {
  return inject(WINDOW, undefined) ?? (globalThis as unknown as DocumentWindow)
}
