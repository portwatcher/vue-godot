import type { ElementHost, Environment } from '@vue-godot/css'
import { Bridge } from './bridge.js'
import { cookies } from './cookies.js'
import { appLocation, warn } from './env.js'
import { createHtmlElement, createWritten, type FormControl } from './elements.js'
import { CustomEvent, Event, type EventTarget, KeyboardEvent, MouseEvent, UIEvent } from './events.js'
import { parseHtml } from './html.js'
import type { HTMLImageElement } from './image.js'
import { adopt, type Comment, DocumentFragment, DOMException, Element, HTML_NS, type HTMLElement, Node, ParentNode, QuickComment, QuickSvg, QuickText, setNodeType, SVG_NS, type Text } from './tree.js'
import type { MenuCommand } from './menu.js'
import type { Platform } from './platform.js'
import { Range, Selection } from './selection.js'
import type { ValidityReason } from './validation.js'
import { type DocumentWindow, WindowTarget } from './window.js'

export interface Navigation {
  href: string
  target: string
  /** The `download` attribute, or null without one. */
  download: string | null
}

const EVENTS: Partial<Record<string, new (type: string) => Event>> = { event: Event, htmlevent: Event, customevent: CustomEvent, uievent: UIEvent, mouseevent: MouseEvent, keyboardevent: KeyboardEvent }

export class Document extends ParentNode {
  /** @internal */ readonly _bridge = new Bridge(this)
  /** @internal Pictures in the engine. */ readonly _images = new Set<HTMLImageElement>()
  /** @internal Listeners of `window`. */ readonly _window: WindowTarget
  private readonly selection = new Selection(this)
  private scroller: HTMLElement | null = null
  readonly documentElement: HTMLElement
  readonly head: HTMLElement
  readonly body: HTMLElement
  readonly readyState = 'complete'
  readonly referrer = ''
  readonly compatMode = 'CSS1Compat'
  /** Always empty: the build compiles the styles. Libraries that search a rule find none. */
  readonly styleSheets: readonly never[] = []
  visibilityState: 'visible' | 'hidden' = 'visible'
  /** The user pressed a link and no listener prevented it. */
  onNavigate: ((navigation: Navigation) => void) | null = null
  /** Pictures, files and other things that the DOM cannot do alone. */
  platform: Platform = {}
  /** Text for a control that is not valid. Null gives the English default. */
  validationMessage: ((reason: ValidityReason, control: FormControl) => string | null) | null = null
  /** Text for an entry of the context menu of a text field or of selected text. Null gives the English default. */
  menuText: ((command: MenuCommand) => string | null) | null = null

  constructor() {
    // A document has no owner; its nodes get this object.
    super(null as unknown as Document)
    this._window = new WindowTarget(this)
    this.documentElement = this.createElement('html')
    this.head = this.createElement('head')
    this.body = this.createElement('body')
    this.documentElement.append(this.head, this.body)
    this.insertBefore(this.documentElement, null)
  }

  declare readonly nodeType: number
  get nodeName(): string {
    return '#document'
  }
  /** `globalThis` for the document of `installDom()`. Another one has an object that differs only in what belongs to the document. */
  get defaultView(): DocumentWindow {
    return this._window._eventFace()
  }
  get location(): { href?: string } | undefined {
    return appLocation()
  }
  get URL(): string {
    return appLocation()?.href ?? 'about:blank'
  }
  /** There is no `<base>`. */
  get baseURI(): string {
    return this.URL
  }
  override get textContent(): null {
    return null
  }
  override _eventParent(event: Event): EventTarget | null {
    return event.type === 'load' ? null : this._window
  }
  override _listenerAdded(type: string): void {
    this._bridge.want(type)
  }

  // -------------------------------------------------------------- engine
  /** Shows the document in an engine surface. Everything in the tree is written at once. */
  attach(host: ElementHost, environment?: Environment): void {
    if (environment) this._window.setEnvironment(environment, host)
    this._bridge.attach(host)
  }
  detach(): void {
    this._bridge.detach()
  }
  /** Size, theme, safe area: call it when the surface or a system setting changes. */
  setEnvironment(environment: Environment): void {
    this._window.setEnvironment(environment, this._bridge.host)
  }
  /** Call it when the app goes to the background and comes back. The window has no focus while it is hidden. */
  setVisibility(state: 'visible' | 'hidden'): void {
    if (state === this.visibilityState) return
    const isShown = state === 'visible'
    if (!isShown) this._bridge.show(false)
    this.visibilityState = state
    this.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
    if (isShown) this._bridge.show(true)
  }

  // ---------------------------------------------------------------- back
  /**
   * The back button or gesture of the platform: closes the topmost modal dialog or open list, as Escape does.
   * False when there was none, so the app can leave the page. A dialog that keeps itself open with
   * `preventDefault()` on `cancel` has used the press too.
   */
  handleBack(): boolean {
    return this._bridge.back()
  }
  /** `handleBack()` would close something. For a preview of the back gesture. */
  get canHandleBack(): boolean {
    return this._bridge.layers.length > 0
  }

  // --------------------------------------------------------------- links
  /** Makes documents that no window shows. */
  readonly implementation = {
    hasFeature: () => true,
    createHTMLDocument: (title?: string): Document => {
      const document = new Document()
      if (title !== undefined) document.title = title
      return document
    },
  }

  /** @internal */
  _navigate(navigation: Navigation): void {
    if (this.onNavigate) this.onNavigate(navigation)
    else warn(`\`document.onNavigate\` is not set, so nothing opens ${navigation.href}`)
  }
  /** @internal */
  _scrollToFragment(name: string): void {
    if (name === '' || name === 'top') return this.documentElement.scrollTo({ top: 0 })
    let id = name
    try {
      id = decodeURIComponent(name)
    } catch {
      // A broken escape is taken as it is.
    }
    this.getElementById(id)?.scrollIntoView()
  }

  // ------------------------------------------------------------ creation
  createElement(tag: string): HTMLElement {
    return createWritten(this, tag)
  }
  createElementNS(namespace: string | null, name: string): Element {
    if (namespace === null || namespace === HTML_NS) return createHtmlElement(this, name)
    if (namespace === SVG_NS) return new QuickSvg(this, name)
    const element = new Element(this, name)
    element.namespaceURI = namespace
    return element
  }
  createTextNode(data: string): Text {
    return new QuickText(this, String(data))
  }
  createComment(data: string): Comment {
    return new QuickComment(this, String(data))
  }
  createDocumentFragment(): DocumentFragment {
    return new DocumentFragment(this)
  }
  /** The old way to make an event. `initEvent()` gives it a type. */
  createEvent(name: string): Event {
    const Class = EVENTS[name.toLowerCase().replace(/s$/, '')]
    if (!Class) throw new DOMException(`There is no event of the type ${name}`, 'NotSupportedError')
    return new Class('')
  }
  createRange(): Range {
    return new Range(this)
  }
  importNode<T extends Node>(node: T, deep = false): T {
    return this.adoptNode(node.cloneNode(deep) as T)
  }
  /** Takes a node out of its place, and makes it a node of this document. An insert does the same alone. */
  adoptNode<T extends Node>(node: T): T {
    if (node instanceof Document) throw new DOMException('A document cannot be adopted', 'NotSupportedError')
    node.remove()
    if (node.ownerDocument !== this) adopt(node, this)
    return node
  }
  override _takeOver(child: Node): void {
    if (child.ownerDocument !== this) adopt(child, this)
  }
  cloneNode(): never {
    throw new Error('A document cannot be cloned')
  }

  // ------------------------------------------------------------- queries
  getElementById(id: string): HTMLElement | null {
    return this._walk((element) => element.id === id) as HTMLElement | null
  }
  /** The place in the text at a point of the window. */
  caretRangeFromPoint(x: number, y: number): Range | null {
    const place = this.selection._placeAt(x, y)
    if (!place) return null
    const range = this.createRange()
    range.setStart(...place)
    range.collapse(true)
    return range
  }
  caretPositionFromPoint(x: number, y: number): { offsetNode: Node; offset: number } | null {
    const place = this.selection._placeAt(x, y)
    return place && { offsetNode: place[0], offset: place[1] }
  }
  elementFromPoint(x: number, y: number): Element | null {
    let node = this._bridge.node(this._bridge.read()?.hitTest(x, y) ?? 0)
    while (node && !(node instanceof Element)) node = node.parentNode
    return node
  }
  /** The selected text of the page. That of a text field is in its `selectionStart` and `selectionEnd`. */
  getSelection(): Selection {
    return this.selection
  }
  get activeElement(): Element {
    return this._bridge.active ?? this.body
  }
  /** Whether the window of this document has the keyboard. */
  hasFocus(): boolean {
    return this._bridge.hasWindow
  }
  get hidden(): boolean {
    return this.visibilityState === 'hidden'
  }
  /**
   * What `window.scrollY`, `window.scrollTo()` and the `scroll` events of the document are about. Browsers give the root
   * element and allow no other. Here an app that puts its pages in boxes of their own can name the box of the page that shows.
   */
  get scrollingElement(): HTMLElement {
    return this.scroller?.isConnected ? this.scroller : this.documentElement
  }
  set scrollingElement(element: HTMLElement | null) {
    this.scroller = element
  }
  get title(): string {
    return this.head.querySelector('title')?.textContent ?? ''
  }
  set title(value: string) {
    const title = this.head.querySelector('title') ?? this.head.appendChild(this.createElement('title'))
    title.textContent = value
  }
  /** Names and values only. In memory, until the app calls `keepCookies`. */
  get cookie(): string {
    return cookies.text
  }
  set cookie(text: string) {
    cookies.set(String(text))
  }
}
setNodeType(Document, Node.DOCUMENT_NODE)

/** Reads HTML as `innerHTML` does. For XML there is none. */
export class DOMParser {
  parseFromString(source: string, type: string): Document {
    if (type !== 'text/html') throw new DOMException(`DOMParser does not read ${type}`, 'NotSupportedError')
    const document = new Document()
    const { head, body } = document
    const found = parseHtml(document, String(source), body)
    const [ownHead, ownBody] = [found.querySelector('head'), found.querySelector('body')]
    if (ownHead) {
      head.append(...ownHead.childNodes)
      ownHead.remove()
    }
    for (const { name, value } of ownBody?.attributes ?? []) body.setAttribute(name, value)
    body.append(...(ownBody ?? found.querySelector('html') ?? found).childNodes)
    return document
  }
}
