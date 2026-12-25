import { HTMLAudioElement } from './audio.js'
import { Document } from './document.js'
import * as elements from './elements.js'
import { resolveUrl } from './env.js'
import * as events from './events.js'
import { DOMTokenList } from './lists.js'
import { MutationObserver } from './mutations.js'
import { IntersectionObserver, ResizeObserver } from './observers.js'
import { DOMRect } from './rect.js'
import { escapeCss } from './selectors.js'
import { CSSStyleDeclaration } from './style.js'
import * as tree from './tree.js'
import { MediaQueryList } from './window.js'

type Globals = Record<string, unknown>
type AddListener = (type: string, listener: (event: events.Event) => void) => void

/**
 * Puts `window`, `document` and the DOM classes on `globalThis`.
 *
 * It has to run before `@vue/runtime-dom` is loaded, because Vue reads
 * `document` once at that time. The document works without an engine;
 * `document.attach(host)` shows it later.
 */
export function installDom(target: object = globalThis): Document {
  const globals = target as Globals
  if (globals.document instanceof Document) return globals.document
  const document = new Document()
  const view = document._window
  view.face = target as events.EventTarget

  // `@vue-godot/browser` sends `popstate`, `storage` and `online` to its own target. Pass them on.
  const outer = typeof globals.addEventListener === 'function' ? (globals.addEventListener as AddListener) : null
  const forwarded = new Set<string>()
  const addEventListener: events.EventTarget['addEventListener'] = (type, listener, options) => {
    if (outer && !forwarded.has(type)) {
      forwarded.add(type)
      outer(type, (event) => view.dispatchEvent(event instanceof events.Event ? event : foreign(type, event)))
    }
    view.addEventListener(type, listener, options)
  }

  const { Event, EventTarget, CustomEvent, UIEvent, MouseEvent, PointerEvent, WheelEvent, KeyboardEvent, FocusEvent } = events
  const { InputEvent, CompositionEvent, TransitionEvent, AnimationEvent, SubmitEvent, MediaQueryListEvent } = events
  const { Node, CharacterData, Text, Comment, DocumentFragment, ShadowRoot, Element, HTMLElement, SVGElement, DOMException } = tree
  const { HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement, HTMLOptionElement, HTMLButtonElement } = elements
  const { HTMLFormElement, HTMLLabelElement, HTMLDialogElement, HTMLDetailsElement, HTMLAnchorElement } = elements
  const { HTMLImageElement, HTMLProgressElement, HTMLTemplateElement } = elements
  const classes = {
    Event, EventTarget, CustomEvent, UIEvent, MouseEvent, PointerEvent, WheelEvent, KeyboardEvent, FocusEvent,
    InputEvent, CompositionEvent, TransitionEvent, AnimationEvent, SubmitEvent, MediaQueryListEvent,
    Node, CharacterData, Text, Comment, DocumentFragment, ShadowRoot, Document, Element, HTMLElement, SVGElement, DOMException,
    HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement, HTMLOptionElement, HTMLButtonElement,
    HTMLFormElement, HTMLLabelElement, HTMLDialogElement, HTMLDetailsElement, HTMLAnchorElement,
    HTMLImageElement, HTMLProgressElement, HTMLTemplateElement, HTMLAudioElement, HTMLMediaElement: HTMLAudioElement,
    DOMRect, DOMTokenList, CSSStyleDeclaration, MediaQueryList, MutationObserver, ResizeObserver, IntersectionObserver,
  }
  // As in browsers. Bundlers can shorten the names of the classes, so these are text.
  for (const [value, { prototype }] of Object.entries(classes)) {
    Object.defineProperty(prototype, Symbol.toStringTag, { configurable: true, value })
  }
  Object.assign(globals, classes, elements.plainClasses, {
    Image: function Image(width?: number, height?: number) {
      const image = document.createElement('img') as elements.HTMLImageElement
      if (width !== undefined) image.width = width
      if (height !== undefined) image.height = height
      return image
    },
    Audio: function Audio(src?: string) {
      const audio = document.createElement('audio') as HTMLAudioElement
      audio.preload = 'auto'
      if (src !== undefined) audio.src = src
      return audio
    },
    open: (url = '', name = '_blank') => {
      document._navigate({ href: resolveUrl(String(url))?.href ?? String(url), target: String(name), download: null })
      return null
    },
    window: target,
    self: target,
    document,
    CSS: { escape: escapeCss, supports: () => false },
    addEventListener,
    removeEventListener: view.removeEventListener.bind(view),
    dispatchEvent: view.dispatchEvent.bind(view),
    matchMedia: view.matchMedia.bind(view),
    getComputedStyle: view.getComputedStyle.bind(view),
    scrollTo: view.scrollTo.bind(view),
    scrollBy: view.scrollBy.bind(view),
  })
  const live = (name: string, get: () => number): void => {
    Object.defineProperty(globals, name, { configurable: true, enumerable: true, get })
  }
  live('innerWidth', () => view.environment.width)
  live('innerHeight', () => view.environment.height)
  live('devicePixelRatio', () => view.environment.pixelRatio)
  live('scrollX', () => document.documentElement.scrollLeft)
  live('scrollY', () => document.documentElement.scrollTop)
  return document
}

/** Copies the fields of an event of another library, such as `state` or `key`. */
function foreign(type: string, source: object): events.Event {
  const event = new events.Event(type)
  const values = source as Globals
  for (const key of Object.keys(source)) if (!(key in event)) Object.defineProperty(event, key, { value: values[key] })
  return event
}
