import { HTMLAudioElement, HTMLMediaElement, TextTrack, TimeRanges } from './audio.js'
import { Document, DOMParser } from './document.js'
import * as elements from './elements.js'
import * as events from './events.js'
import { DOMTokenList, NodeList } from './lists.js'
import { MutationObserver } from './mutations.js'
import { IntersectionObserver, ResizeObserver } from './observers.js'
import { DOMRect } from './rect.js'
import { Range, Selection } from './selection.js'
import { escapeCss } from './selectors.js'
import { CSSStyleDeclaration } from './style.js'
import * as tree from './tree.js'
import { HTMLVideoElement } from './video.js'
import { followOuterEvents, MediaQueryList } from './window.js'

type Globals = Record<string, unknown>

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
  if (typeof globals.addEventListener === 'function') followOuterEvents(globals.addEventListener as Parameters<typeof followOuterEvents>[0])

  const { Event, EventTarget, CustomEvent, UIEvent, MouseEvent, PointerEvent, WheelEvent, KeyboardEvent, FocusEvent } = events
  const { InputEvent, CompositionEvent, TransitionEvent, AnimationEvent, SubmitEvent, MediaQueryListEvent, ClipboardEvent, DataTransfer } = events
  const { Node, CharacterData, Text, Comment, DocumentFragment, ShadowRoot, Element, HTMLElement, SVGElement, DOMException } = tree
  const { HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement, HTMLOptionElement, HTMLButtonElement } = elements
  const { HTMLFormElement, HTMLLabelElement, HTMLDialogElement, HTMLDetailsElement, HTMLAnchorElement } = elements
  const { HTMLImageElement, HTMLLinkElement, HTMLProgressElement, HTMLScriptElement, HTMLTemplateElement } = elements
  const classes = {
    Event, EventTarget, CustomEvent, UIEvent, MouseEvent, PointerEvent, WheelEvent, KeyboardEvent, FocusEvent,
    InputEvent, CompositionEvent, TransitionEvent, AnimationEvent, SubmitEvent, MediaQueryListEvent, ClipboardEvent, DataTransfer,
    Node, CharacterData, Text, Comment, DocumentFragment, ShadowRoot, Document, DOMParser, Element, HTMLElement, SVGElement, DOMException,
    HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement, HTMLOptionElement, HTMLButtonElement,
    HTMLFormElement, HTMLLabelElement, HTMLDialogElement, HTMLDetailsElement, HTMLAnchorElement,
    HTMLImageElement, HTMLLinkElement, HTMLProgressElement, HTMLScriptElement, HTMLTemplateElement, HTMLAudioElement, HTMLMediaElement, HTMLVideoElement, TimeRanges, TextTrack,
    DOMRect, DOMTokenList, NodeList, CSSStyleDeclaration, Range, Selection, MediaQueryList, MutationObserver, ResizeObserver, IntersectionObserver,
  }
  // As in browsers. Bundlers can shorten the names of the classes, so these are text.
  for (const [value, { prototype }] of Object.entries(classes)) {
    Object.defineProperty(prototype, Symbol.toStringTag, { configurable: true, value })
  }
  Object.assign(globals, classes, elements.plainClasses, { CSS: { escape: escapeCss, supports: () => false } })
  document._window.define(target)
  return document
}
