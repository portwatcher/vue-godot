import type { BoxMetrics } from '@vue-godot/css'
import type { Bridge } from './bridge.js'
import type { Document } from './document.js'
import { defineHandlers, type Event, EventTarget, type KeyboardEvent, PointerEvent } from './events.js'
import { parseHtml, serializeChildren, serializeNode } from './html.js'
import { createDataset, DOMTokenList, NodeList, words } from './lists.js'
import { editHost, editKey } from './editing.js'
import { mutations } from './mutations.js'
import { DOMRect } from './rect.js'
import { escapeCss, matchesAny, parseSelectors } from './selectors.js'
import { CSSStyleDeclaration } from './style.js'

export const HTML_NS = 'http://www.w3.org/1999/xhtml'
export const SVG_NS = 'http://www.w3.org/2000/svg'
export const XLINK_NS = 'http://www.w3.org/1999/xlink'

export class DOMException extends Error {
  constructor(message = '', name = 'Error') {
    super(message)
    this.name = name
  }
}

export const [ELEMENT, TEXT, COMMENT, FRAGMENT] = [1, 3, 8, 11]
/** A value and not a getter, because every insert reads it. */
export function setNodeType(owner: { prototype: Node }, value: number): void {
  Object.defineProperty(owner.prototype, 'nodeType', { value })
}

export type Child = Node | string

/**
 * A constructor for what `new Class()` makes, without one `super()` call for each class above it: a mount makes a
 * thousand nodes. `fill` sets the fields of those classes, in the same order. So it fits only a class that adds no
 * fields. A test compares the objects of both.
 */
function quick<Made extends Node, Given extends unknown[]>(
  { prototype }: { prototype: Made },
  fill: (this: never, ...given: Given) => void,
): new (...given: Given) => Made {
  fill.prototype = prototype
  return fill as unknown as new (...given: Given) => Made
}
type Writable<T> = { -readonly [Key in keyof T]: T[Key] }

export abstract class Node extends EventTarget {
  static readonly ELEMENT_NODE = 1
  static readonly TEXT_NODE = 3
  static readonly COMMENT_NODE = 8
  static readonly DOCUMENT_NODE = 9
  static readonly DOCUMENT_FRAGMENT_NODE = 11

  abstract readonly nodeType: number
  abstract readonly nodeName: string

  readonly ownerDocument: Document
  parentNode: ParentNode | null = null
  previousSibling: Node | null = null
  nextSibling: Node | null = null
  /** @internal Id in the engine. 0 while the engine does not know the node. */
  _id = 0
  /** @internal For elements that do something when a script puts them into the page. Not called for what is inside of the node. */
  _inserted?(): void

  // Only nodes with children own these two.
  declare firstChild: Node | null
  declare lastChild: Node | null

  constructor(ownerDocument: Document) {
    super()
    this.ownerDocument = ownerDocument
  }

  get nodeValue(): string | null {
    return null
  }
  set nodeValue(_value: string | null) {}
  get textContent(): string | null {
    return null
  }
  set textContent(_value: string | null) {}

  get parentElement(): Element | null {
    const parent = this.parentNode
    return parent instanceof Element ? parent : null
  }
  /** A snapshot, not a live list. */
  get childNodes(): NodeList<Node> {
    const out = new NodeList<Node>()
    for (let child = this.firstChild; child; child = child.nextSibling) out.push(child)
    return out
  }
  get isConnected(): boolean {
    return this.getRootNode() === this.ownerDocument
  }
  getRootNode(): Node {
    let node: Node = this
    while (node.parentNode) node = node.parentNode
    return node
  }
  /** Joins texts that stand side by side, and drops the empty ones. */
  normalize(): void {
    let next: Node | null = null
    for (let child = this.firstChild; child; child = next) {
      next = child.nextSibling
      if (child.nodeType !== TEXT) {
        child.normalize()
        continue
      }
      const text = child as Text
      for (; next?.nodeType === TEXT; next = text.nextSibling) {
        text.appendData((next as Text).data)
        next.remove()
      }
      if (!text.data) text.remove()
    }
  }
  hasChildNodes(): boolean {
    return this.firstChild !== null
  }
  contains(other: Node | null): boolean {
    for (let node = other; node; node = node.parentNode) if (node === this) return true
    return false
  }
  /** 0 same, 1 disconnected, 2 before, 4 after, 8 contains, 16 contained by. */
  compareDocumentPosition(other: Node): number {
    if (other === this) return 0
    const chain = (node: Node): Node[] => {
      const out: Node[] = []
      for (let up: Node | null = node; up; up = up.parentNode) out.unshift(up)
      return out
    }
    const [mine, theirs] = [chain(this), chain(other)]
    if (mine[0] !== theirs[0]) return 1
    let at = 0
    while (mine[at] && mine[at] === theirs[at]) at++
    if (!mine[at]) return 16 | 4
    if (!theirs[at]) return 8 | 2
    for (let node: Node | null = mine[at]; node; node = node.nextSibling) if (node === theirs[at]) return 4
    return 2
  }

  // Leaf nodes refuse children; `ParentNode` replaces these.
  insertBefore<T extends Node>(_child: T, _before: Node | null): T {
    throw new DOMException('This node cannot have children', 'HierarchyRequestError')
  }
  appendChild<T extends Node>(child: T): T {
    return this.insertBefore(child, null)
  }
  removeChild<T extends Node>(_child: T): T {
    throw new DOMException('The node is not a child of this node', 'NotFoundError')
  }
  replaceChild<T extends Node>(child: Node, old: T): T {
    if (child === old) return old
    this.insertBefore(child, old)
    this.removeChild(old)
    return old
  }

  remove(): void {
    this.parentNode?.removeChild(this)
  }
  before(...nodes: Child[]): void {
    for (const node of nodes) this.parentNode?.insertBefore(toNode(this.ownerDocument, node), this)
  }
  after(...nodes: Child[]): void {
    const next = this.nextSibling
    for (const node of nodes) this.parentNode?.insertBefore(toNode(this.ownerDocument, node), next)
  }
  replaceWith(...nodes: Child[]): void {
    this.before(...nodes)
    this.remove()
  }

  abstract cloneNode(deep?: boolean): Node

  override _eventParent(_event: Event): EventTarget | null {
    return this.parentNode
  }
  override _listenerAdded(type: string): void {
    const { _bridge } = this.ownerDocument
    _bridge.want(type)
    if (type === 'click' && this._id && this.nodeType === ELEMENT) _bridge.tellClicks(this as Node as Element)
  }
  /** @internal The engine dropped the node. Only for classes that have to do something then. */
  _released?(): void
}
Node.prototype.firstChild = null
Node.prototype.lastChild = null

/** Gives a node without a parent, and everything below it, to another document. The engine of the old one drops it. */
export function adopt(node: Node, document: Document): void {
  const { _bridge: from } = node.ownerDocument
  if (node._id) {
    from.destroy(node)
    // A Godot control has to leave the old surface before the new one takes it.
    from.host?.flush()
  }
  const { _bridge: to } = document
  const visit = (entry: Node): void => {
    ;(entry as { ownerDocument: Document }).ownerDocument = document
    for (const { type } of entry._listeners ?? []) to.want(type)
    for (let child = entry.firstChild; child; child = child.nextSibling) visit(child)
    const content = entry instanceof Element ? entry._contentRoot() : entry
    if (content !== entry) visit(content)
  }
  visit(node)
}

function toNode(document: Document, child: Child): Node {
  return typeof child === 'string' ? new QuickText(document, child) : child
}

export abstract class CharacterData extends Node {
  /** @internal */ _data: string
  constructor(ownerDocument: Document, data: string) {
    super(ownerDocument)
    this._data = data
  }
  get data(): string {
    return this._data
  }
  set data(value: string) {
    const text = value === null || value === undefined ? '' : String(value)
    const old = this._data
    if (text === old) return
    this._data = text
    if (this._id && this.nodeType === TEXT) this.ownerDocument._bridge.batch.setText(this._id, text)
    else if (!this._id) this.parentNode?._childrenChanged?.()
    if (mutations.waiting.characterData) mutations.record({ type: 'characterData', target: this, oldValue: old })
  }
  get length(): number {
    return this._data.length
  }
  substringData(at: number, count: number): string {
    return this._data.slice(at, at + count)
  }
  appendData(data: string): void {
    this.data += data
  }
  insertData(at: number, data: string): void {
    this.replaceData(at, 0, data)
  }
  deleteData(at: number, count: number): void {
    this.replaceData(at, count, '')
  }
  replaceData(at: number, count: number, data: string): void {
    if (at < 0 || at > this.length) throw new DOMException(`The offset ${at} is larger than the length of the text (${this.length})`, 'IndexSizeError')
    this.data = this._data.slice(0, at) + data + this._data.slice(at + count)
  }
  override get nodeValue(): string {
    return this._data
  }
  override set nodeValue(value: string | null) {
    this.data = value ?? ''
  }
  override get textContent(): string {
    return this._data
  }
  override set textContent(value: string | null) {
    this.data = value ?? ''
  }
}

export class Text extends CharacterData {
  declare readonly nodeType: number
  get nodeName(): string {
    return '#text'
  }
  cloneNode(): Text {
    return new QuickText(this.ownerDocument, this._data)
  }
  /** The text behind `at` moves into a new node, which comes next. */
  splitText(at: number): Text {
    const rest = new QuickText(this.ownerDocument, this._data.slice(at))
    this.deleteData(at, this.length - at)
    this.parentNode?.insertBefore(rest, this.nextSibling)
    return rest
  }
}

export class Comment extends CharacterData {
  declare readonly nodeType: number
  get nodeName(): string {
    return '#comment'
  }
  cloneNode(): Comment {
    return new QuickComment(this.ownerDocument, this._data)
  }
}

const quickData = <Made extends CharacterData>(Class: { prototype: Made }) =>
  quick(Class, function (this: Writable<CharacterData>, ownerDocument: Document, data: string) {
    this.parentNode = null
    this.previousSibling = null
    this.nextSibling = null
    this._id = 0
    this.ownerDocument = ownerDocument
    this._data = data
  })
export const QuickText = quickData(Text)
export const QuickComment = quickData(Comment)

/** For a `MutationRecord`, before the node goes. */
const besides = ({ previousSibling, nextSibling }: Node): Pick<Node, 'previousSibling' | 'nextSibling'> => ({ previousSibling, nextSibling })

export abstract class ParentNode extends Node {
  /** @internal The children never go to the engine: `<select>`, `<textarea>`, `<template>`, `<iframe>`. */
  declare _leaf: boolean
  constructor(ownerDocument: Document) {
    super(ownerDocument)
    this.firstChild = null
    this.lastChild = null
  }

  override insertBefore<T extends Node>(child: T, before: Node | null): T {
    if (before && before.parentNode !== this) {
      throw new DOMException('The reference node is not a child of this node', 'NotFoundError')
    }
    if (child.nodeType === FRAGMENT) {
      for (let next = child.firstChild; next; next = child.firstChild) this.insertBefore(next, before)
      return child
    }
    // A parent without a parent is in no other tree, which is every insert of a mount.
    if ((child as Node) === this || (this.parentNode && child.firstChild && child.contains(this))) {
      throw new DOMException('The new child contains the parent', 'HierarchyRequestError')
    }
    // Inserting a node before itself leaves it where it is.
    const next = before === (child as Node) ? child.nextSibling : before
    const old = child.parentNode
    const beside = old && mutations.waiting.childList ? besides(child) : null
    if (old) unlink(old, child)
    if (child.ownerDocument !== this.ownerDocument) this._takeOver(child)

    const previous = next ? next.previousSibling : this.lastChild
    child.parentNode = this
    child.previousSibling = previous
    child.nextSibling = next
    if (previous) previous.nextSibling = child
    else this.firstChild = child
    if (next) next.previousSibling = child
    else this.lastChild = child

    if (this._id && !this._leaf) {
      let following = next
      // The engine does not know every node, for example `<template>`.
      while (following && !following._id) following = following.nextSibling
      this.ownerDocument._bridge.write(child, this._id, following ? following._id : 0)
    } else if (child._id) {
      // Moved out of the document but kept, as `<KeepAlive>` does.
      const above = old instanceof Element ? old : null
      if (this._leaf) this.ownerDocument._bridge.destroy(child, above)
      else this.ownerDocument._bridge.detachNode(child, above)
    }
    if (mutations.waiting.childList) {
      if (old) mutations.record({ type: 'childList', target: old, removedNodes: [child], ...beside })
      mutations.record({ type: 'childList', target: this, addedNodes: [child], previousSibling: previous, nextSibling: next })
    }
    if (old && old !== this) old._childrenChanged?.()
    this._childrenChanged?.()
    child._inserted?.()
    return child
  }

  override removeChild<T extends Node>(child: T): T {
    if (child.parentNode !== this) throw new DOMException('The node is not a child of this node', 'NotFoundError')
    const beside = mutations.waiting.childList ? besides(child) : null
    unlink(this, child)
    if (child._id) this.ownerDocument._bridge.destroy(child, this instanceof Element ? this : null)
    if (beside) mutations.record({ type: 'childList', target: this, removedNodes: [child], ...beside })
    this._childrenChanged?.()
    return child
  }

  /** @internal A new child belongs to another document. */
  _takeOver(child: Node): void {
    adopt(child, this.ownerDocument)
  }
  /** @internal For elements whose state depends on their children. */
  _childrenChanged?(): void

  get children(): Element[] {
    const out: Element[] = []
    for (let child = this.firstElementChild; child; child = child.nextElementSibling) out.push(child)
    return out
  }
  get childElementCount(): number {
    return this.children.length
  }
  get firstElementChild(): Element | null {
    let child = this.firstChild
    while (child && !(child instanceof Element)) child = child.nextSibling
    return child
  }
  get lastElementChild(): Element | null {
    let child = this.lastChild
    while (child && !(child instanceof Element)) child = child.previousSibling
    return child
  }
  append(...nodes: Child[]): void {
    for (const node of nodes) this.insertBefore(toNode(this.ownerDocument, node), null)
  }
  prepend(...nodes: Child[]): void {
    const first = this.firstChild
    for (const node of nodes) this.insertBefore(toNode(this.ownerDocument, node), first)
  }
  replaceChildren(...nodes: Child[]): void {
    while (this.lastChild) this.removeChild(this.lastChild)
    this.append(...nodes)
  }

  override get textContent(): string | null {
    let text = ''
    for (let node = this.firstChild; node; node = node.nextSibling) {
      if (node.nodeType !== COMMENT) text += node.textContent ?? ''
    }
    return text
  }
  override set textContent(value: string | null) {
    const text = value === null || value === undefined ? '' : String(value)
    const only = this.firstChild
    // The usual update of Vue: one text node that changes.
    if (text && only && only === this.lastChild && only instanceof Text) {
      only.data = text
      return
    }
    while (this.lastChild) this.removeChild(this.lastChild)
    if (!text) return
    const child = new QuickText(this.ownerDocument, text)
    if (mutations.waiting.childList || this._id) this.insertBefore(child, null)
    else {
      // The first text of a detached element, which every mount writes: no move, no reference node.
      child.parentNode = this
      this.firstChild = this.lastChild = child
      this._childrenChanged?.()
    }
  }

  /** @internal Depth first. The visitor returns true to stop. */
  _walk(visit: (element: Element) => boolean): Element | null {
    for (let child = this.firstElementChild; child; child = child.nextElementSibling) {
      if (visit(child)) return child
      const below = child._walk(visit)
      if (below) return below
    }
    return null
  }
  querySelector(selectors: string): Element | null {
    const list = parseSelectors(selectors)
    const scope = this instanceof Element ? this : null
    return this._walk((element) => matchesAny(list, element, scope))
  }
  querySelectorAll(selectors: string): NodeList<Element> {
    const list = parseSelectors(selectors)
    const scope = this instanceof Element ? this : null
    const out = new NodeList<Element>()
    this._walk((element) => {
      if (matchesAny(list, element, scope)) out.push(element)
      return false
    })
    return out
  }
  getElementsByTagName(name: string): Element[] {
    const out = new NodeList<Element>()
    const lower = name.toLowerCase()
    this._walk((element) => {
      if (name === '*' || element.localName === lower || element.localName === name) out.push(element)
      return false
    })
    return out
  }
  getElementsByClassName(names: string): Element[] {
    return this.querySelectorAll(words(names).map((name) => `.${escapeCss(name)}`).join(''))
  }

  /** `into` is new: in no tree and unknown to the engine and to observers. So this only sets the links. */
  protected cloneChildren(into: ParentNode): void {
    let last: Node | null = null
    for (let child = this.firstChild; child; child = child.nextSibling) {
      const clone = child.cloneNode(true)
      clone.parentNode = into
      clone.previousSibling = last
      if (last) last.nextSibling = clone
      else into.firstChild = clone
      last = clone
    }
    into.lastChild = last
    if (last) into._childrenChanged?.()
  }
}

ParentNode.prototype._leaf = false
setNodeType(Text, TEXT)
setNodeType(Comment, COMMENT)

function unlink(parent: ParentNode, child: Node): void {
  const { previousSibling, nextSibling } = child
  if (previousSibling) previousSibling.nextSibling = nextSibling
  else parent.firstChild = nextSibling
  if (nextSibling) nextSibling.previousSibling = previousSibling
  else parent.lastChild = previousSibling
  child.parentNode = child.previousSibling = child.nextSibling = null
}

export class DocumentFragment extends ParentNode {
  declare readonly nodeType: number
  get nodeName(): string {
    return '#document-fragment'
  }
  cloneNode(deep = false): DocumentFragment {
    const clone = new DocumentFragment(this.ownerDocument)
    if (deep) this.cloneChildren(clone)
    return clone
  }
}

/** For `instanceof` in libraries, such as `v-model` of Vue. There are no shadow trees, so nothing makes one. */
export class ShadowRoot extends DocumentFragment {}

setNodeType(DocumentFragment, FRAGMENT)

const NO_METRICS: BoxMetrics = {
  offsetParent: 0,
  offset: { x: 0, y: 0, width: 0, height: 0 },
  client: { x: 0, y: 0, width: 0, height: 0 },
  scrollLeft: 0,
  scrollTop: 0,
  scrollWidth: 0,
  scrollHeight: 0,
}

export interface ScrollOptions {
  left?: number
  top?: number
  behavior?: 'auto' | 'instant' | 'smooth'
}

/** Clones have the list of their source until one of them writes: a shared list is copied first. */
type AttributeList = string[] & { shared?: boolean }
/** The attributes of an element without any. */
const NONE: AttributeList = Object.assign([], { shared: true })

export class Element extends ParentNode {
  readonly localName: string
  /** @internal Name, value, name, value … in the order in which they were set. */
  _attributes: AttributeList
  // Rare members live on the prototype until something writes them.
  declare namespaceURI: string
  /** @internal */ declare _style: CSSStyleDeclaration | null
  /** @internal The `style` attribute has to be written from `_style`. */
  declare _styleDirty: boolean
  /** @internal The engine never gets the element: `<option>`, `<template>`, `<script>`. */
  declare readonly _hidden: boolean
  /** @internal The element reacts to a click. */
  declare readonly _activates: boolean
  /** @internal A `ResizeObserver` watches the element. */
  declare _observed: boolean
  /** @internal The subclass has state for the engine that is not an attribute. */
  declare readonly _hasState: boolean
  /** @internal Makes a clone. On the prototype of each class that `document` makes elements of, so an element of another namespace has none. */
  declare readonly _make?: ElementMaker<Element>

  constructor(ownerDocument: Document, localName: string) {
    super(ownerDocument)
    this.localName = localName
    this._attributes = NONE
    // Its content is for browsers that cannot show frames, so nobody sees it.
    if (localName === 'iframe') this._leaf = true
  }

  declare readonly nodeType: number
  get tagName(): string {
    return this.namespaceURI === HTML_NS ? this.localName.toUpperCase() : this.localName
  }
  get nodeName(): string {
    return this.tagName
  }
  get prefix(): string | null {
    return null
  }

  // ---------------------------------------------------------- attributes
  private attributeIndex(name: string): number {
    const list = this._attributes
    for (let index = 0; index < list.length; index += 2) if (list[index] === name) return index
    return -1
  }
  /** The list, for a write into it. */
  private ownAttributes(): string[] {
    return this._attributes.shared ? (this._attributes = this._attributes.slice()) : this._attributes
  }
  private attributeName(name: string): string {
    return this.namespaceURI === HTML_NS ? name.toLowerCase() : name
  }
  getAttribute(name: string): string | null {
    if (this._styleDirty) this._writeStyle()
    let at = this.attributeIndex(name)
    if (at < 0 && name !== (name = this.attributeName(name))) at = this.attributeIndex(name)
    return at < 0 ? null : this._attributes[at + 1]
  }
  setAttribute(name: string, value: unknown): void {
    const key = this.attributeName(name)
    const text = String(value)
    if (key === 'style') {
      this._style?._reset(text)
      this._styleDirty = false
    }
    this._setAttribute(key, text)
  }
  /** @internal */
  _setAttribute(name: string, value: string): void {
    let old: string | null = null
    if (this._attributes === NONE) this._attributes = [name, value]
    else {
      const at = this.attributeIndex(name)
      if (at < 0) this.ownAttributes().push(name, value)
      else {
        old = this._attributes[at + 1]
        if (old !== value) this.ownAttributes()[at + 1] = value
      }
    }
    if (this._id && old !== value) this.ownerDocument._bridge.batch.setAttribute(this._id, name, value)
    this._attributeChanged?.(name, old, value)
    if (mutations.waiting.attributes) mutations.record({ type: 'attributes', target: this, attributeName: name, oldValue: old })
  }
  removeAttribute(name: string): void {
    const key = this.attributeName(name)
    if (key === 'style') {
      this._styleDirty = false
      this._style?._reset('')
    }
    const at = this.attributeIndex(key)
    if (at < 0) return
    const [, old] = this.ownAttributes().splice(at, 2)
    if (this._id) this.ownerDocument._bridge.batch.setAttribute(this._id, key, null)
    this._attributeChanged?.(key, old, null)
    if (mutations.waiting.attributes) mutations.record({ type: 'attributes', target: this, attributeName: key, oldValue: old })
  }
  hasAttribute(name: string): boolean {
    return this.getAttribute(name) !== null
  }
  toggleAttribute(name: string, force?: boolean): boolean {
    const wanted = force ?? !this.hasAttribute(name)
    if (!wanted) this.removeAttribute(name)
    else if (!this.hasAttribute(name)) this.setAttribute(name, '')
    return wanted
  }
  getAttributeNames(): string[] {
    if (this._styleDirty) this._writeStyle()
    return this._attributes.filter((_, index) => index % 2 === 0)
  }
  get attributes(): { name: string; value: string }[] {
    return this.getAttributeNames().map((name) => ({ name, value: this.getAttribute(name) ?? '' }))
  }
  hasAttributes(): boolean {
    return this._attributes.length > 0
  }
  // Attributes with a namespace keep their qualified name.
  setAttributeNS(_namespace: string | null, name: string, value: unknown): void {
    this._setAttribute(name, String(value))
  }
  getAttributeNS(namespace: string | null, name: string): string | null {
    const at = this.attributeIndex(namespace === XLINK_NS ? `xlink:${name}` : name)
    return at < 0 ? null : this._attributes[at + 1]
  }
  removeAttributeNS(namespace: string | null, name: string): void {
    const at = this.attributeIndex(namespace === XLINK_NS ? `xlink:${name}` : name)
    if (at >= 0) this.removeAttribute(this._attributes[at])
  }
  /** @internal For elements that react to their attributes. */
  _attributeChanged?(name: string, old: string | null, value: string | null): void

  get id(): string {
    return this.getAttribute('id') ?? ''
  }
  set id(value: string) {
    this.setAttribute('id', value)
  }
  get className(): string {
    return this.getAttribute('class') ?? ''
  }
  set className(value: string) {
    this._setAttribute('class', String(value))
  }
  get classList(): DOMTokenList {
    return new DOMTokenList(this)
  }

  // --------------------------------------------------------------- style
  get style(): CSSStyleDeclaration {
    return (this._style ??= new CSSStyleDeclaration(this, this.getAttribute('style') ?? ''))
  }
  set style(text: string | CSSStyleDeclaration) {
    this.style.cssText = String(text)
  }
  /** @internal */
  _styleChanged(): void {
    this._styleDirty = true
    // Keeps the place of the attribute in `outerHTML`.
    if (!this._id && this.attributeIndex('style') < 0) this.ownAttributes().push('style', '')
    if (this._id) this.ownerDocument._bridge.defer(this)
  }
  /** @internal Several `style.x = …` in a row become one attribute. */
  _writeStyle(): void {
    if (!this._styleDirty) return
    this._styleDirty = false
    if (this._style) this._setAttribute('style', this._style._write())
  }

  // ---------------------------------------------------------- tree parts
  get innerHTML(): string {
    return serializeChildren(this)
  }
  set innerHTML(html: string) {
    this._contentRoot().replaceChildren(parseHtml(this.ownerDocument, String(html ?? ''), this))
  }
  get outerHTML(): string {
    return serializeNode(this)
  }
  insertAdjacentElement(where: 'beforebegin' | 'afterbegin' | 'beforeend' | 'afterend', element: Element): Element {
    if (where === 'beforebegin') this.before(element)
    else if (where === 'afterend') this.after(element)
    else this.insertBefore(element, where === 'afterbegin' ? this.firstChild : null)
    return element
  }
  insertAdjacentHTML(where: 'beforebegin' | 'afterbegin' | 'beforeend' | 'afterend', html: string): void {
    const content = parseHtml(this.ownerDocument, html, this)
    if (where === 'beforebegin') this.before(content)
    else if (where === 'afterend') this.after(content)
    else this.insertBefore(content, where === 'afterbegin' ? this.firstChild : null)
  }
  get nextElementSibling(): Element | null {
    let node = this.nextSibling
    while (node && !(node instanceof Element)) node = node.nextSibling
    return node
  }
  get previousElementSibling(): Element | null {
    let node = this.previousSibling
    while (node && !(node instanceof Element)) node = node.previousSibling
    return node
  }
  matches(selectors: string): boolean {
    return matchesAny(parseSelectors(selectors), this, this)
  }
  closest(selectors: string): Element | null {
    const list = parseSelectors(selectors)
    for (let element: Element | null = this; element; element = element.parentElement) {
      if (matchesAny(list, element, this)) return element
    }
    return null
  }
  /** @internal `:checked`, `:disabled` and other states for selectors in script. */
  _matchesState(name: string): boolean {
    const active = this.ownerDocument.activeElement
    if (name === 'focus') return active === this
    if (name === 'focus-within') return this.contains(active)
    if (name === 'open') return this.hasAttribute('open')
    if (name === 'hover') return this.ownerDocument._bridge.isOver(this)
    if (name === 'active') return this.ownerDocument._bridge.isPressed(this)
    return false
  }

  cloneNode(deep = false): Element {
    if (this._styleDirty) this._writeStyle()
    const { _make, ownerDocument, localName } = this
    const clone = _make ? new _make(ownerDocument, localName) : ownerDocument.createElementNS(this.namespaceURI, localName)
    this._attributes.shared = true
    clone._attributes = this._attributes
    this._cloneInto?.(clone)
    if (deep && this.firstChild) this.cloneChildren(clone)
    return clone
  }
  /** @internal Where HTML text puts the children; `<template>` has its own fragment. */
  _contentRoot(): ParentNode {
    return this
  }
  /** @internal For elements with a state that is not an attribute. */
  _cloneInto?(clone: Element): void

  // -------------------------------------------------------------- engine
  /** @internal The element is new in the engine. Only for classes with `_hasState`. */
  _writeState(_bridge: Bridge): void {}
  /** @internal Direct calls that need the id in the engine; runs after the batch. */
  _settle(_bridge: Bridge): void {}
  /** @internal Checkboxes change before their listeners run. Returns the way back. */
  _beforeActivate(): (() => void) | undefined {
    return undefined
  }
  /** @internal The user changed the text of a native control. */
  _typed(): void {}
  /** @internal Before a `change` event. False when the script already knows the value. */
  _commit(): boolean {
    return true
  }
  /** @internal The user changed the text and no `change` event told that yet. It counts as told now. */
  _commitText(): boolean {
    return false
  }
  /** @internal The control of a `<label>`. */
  get _labels(): Element | null {
    return null
  }
  /** @internal Default action of `contextmenu` with a mouse or a key, at a place of the window. False without a menu of its own. */
  _contextMenu(_x: number, _y: number): boolean {
    return false
  }
  /** @internal Before the right button goes down: gives the function that brings back a selection below it. */
  _keepSelection(): (() => void) | null {
    return null
  }
  /**
   * @internal Whether the user goes on with the keys while this element has the focus. A window that takes the keyboard only on demand
   * takes it then. Buttons, links, check boxes and sliders are done with the mouse, so they leave it to the other app. `pressed` is
   * whether the user holds the element down.
   */
  _takesKeys(_pressed: boolean): boolean {
    return editHost(this) !== null || /^(listbox|option|textbox|searchbox|spinbutton)$/.test(this.getAttribute('role') ?? '')
  }
  /** @internal Default action of a key that no listener prevented. True when the engine must not scroll or move the focus with it. */
  _keyDefault(key: string, event: KeyboardEvent): boolean {
    return editHost(this) === this && editKey(this, key, event)
  }
  /** @internal Default action of a click, after all listeners. */
  _activate(_event: Event): void {}
  /** @internal The user wants to close this entry of the top layer. */
  _dismiss(_reason: 'escape' | 'back' | 'outside'): void {}

  // ------------------------------------------------------------- measure
  private metrics(): BoxMetrics {
    const host = this._id ? this.ownerDocument._bridge.read() : null
    return host?.getMetrics(this._id) ?? NO_METRICS
  }
  getBoundingClientRect(): DOMRect {
    const rect = this._id ? this.ownerDocument._bridge.read()?.getRect(this._id) : null
    return rect ? new DOMRect(rect.x, rect.y, rect.width, rect.height) : new DOMRect()
  }
  getClientRects(): DOMRect[] {
    const host = this._id ? this.ownerDocument._bridge.read() : null
    return host?.getLineRects(this._id).map((r) => new DOMRect(r.x, r.y, r.width, r.height)) ?? []
  }
  get offsetWidth(): number {
    return Math.round(this.metrics().offset.width)
  }
  get offsetHeight(): number {
    return Math.round(this.metrics().offset.height)
  }
  get offsetLeft(): number {
    return Math.round(this.metrics().offset.x)
  }
  get offsetTop(): number {
    return Math.round(this.metrics().offset.y)
  }
  get offsetParent(): Element | null {
    const node = this.ownerDocument._bridge.node(this.metrics().offsetParent)
    return node instanceof Element ? node : null
  }
  get clientWidth(): number {
    return Math.round(this.metrics().client.width)
  }
  get clientHeight(): number {
    return Math.round(this.metrics().client.height)
  }
  get clientLeft(): number {
    return Math.round(this.metrics().client.x)
  }
  get clientTop(): number {
    return Math.round(this.metrics().client.y)
  }
  get scrollWidth(): number {
    return Math.round(this.metrics().scrollWidth)
  }
  get scrollHeight(): number {
    return Math.round(this.metrics().scrollHeight)
  }
  get scrollLeft(): number {
    return this.metrics().scrollLeft
  }
  set scrollLeft(left: number) {
    this.scrollTo({ left })
  }
  get scrollTop(): number {
    return this.metrics().scrollTop
  }
  set scrollTop(top: number) {
    this.scrollTo({ top })
  }
  scrollTo(target: ScrollOptions | number, top?: number): void {
    if (!this._id) return
    const options = typeof target === 'number' ? { left: target, top } : target
    const { left, behavior } = options
    this.ownerDocument._bridge.scrollTo(this, { left, top: options.top, behavior: behavior === 'smooth' ? 'smooth' : 'instant' })
  }
  scrollBy(target: ScrollOptions | number, top?: number): void {
    const options = typeof target === 'number' ? { left: target, top } : target
    const now = this.metrics()
    this.scrollTo({ ...options, left: now.scrollLeft + (options.left ?? 0), top: now.scrollTop + (options.top ?? 0) })
  }
  scrollIntoView(options?: boolean | { block?: 'start' | 'center' | 'end' | 'nearest'; inline?: 'start' | 'center' | 'end' | 'nearest'; behavior?: string }): void {
    if (!this._id) return
    const own = typeof options === 'object' ? options : { block: options === false ? ('end' as const) : ('start' as const) }
    this.ownerDocument._bridge.scroll(this._ancestors(), (host) => host.scrollIntoView(this._id, {
      block: own.block ?? 'start',
      inline: own.inline ?? 'nearest',
      behavior: own.behavior === 'smooth' ? 'smooth' : 'instant',
    }))
  }

  /** @internal The boxes that can scroll to show this one. */
  _ancestors(): Element[] {
    const list: Element[] = []
    for (let up = this.parentElement; up; up = up.parentElement) list.push(up)
    return list
  }

  // ------------------------------------------------------------- pointer
  setPointerCapture(pointerId: number): void {
    this.ownerDocument._bridge.capture(this, pointerId)
  }
  releasePointerCapture(pointerId: number): void {
    this.ownerDocument._bridge.release(this, pointerId)
  }
  hasPointerCapture(pointerId: number): boolean {
    return this.ownerDocument._bridge.captures.get(pointerId) === this
  }
}
setNodeType(Element, ELEMENT)
Object.assign(Element.prototype, {
  namespaceURI: HTML_NS,
  _style: null,
  _styleDirty: false,
  _hidden: false,
  _activates: false,
  _observed: false,
  _hasState: false,
  // A page that goes asks each node, and does not have to look further up for the answer.
  _released: undefined,
})
CharacterData.prototype._released = undefined

defineHandlers(
  Element.prototype,
  'abort beforeinput blur cancel change click close contextmenu copy dblclick error focus input invalid keydown keyup load pointercancel ' +
    'pointerdown pointerenter pointerleave pointermove pointerup reset scroll selectionchange selectstart submit toggle transitionend wheel',
)

export class SVGElement extends Element {
  get dataset(): Record<string, string | undefined> {
    return createDataset(this)
  }
  /** The nearest `<svg>` ancestor. */
  get ownerSVGElement(): Element | null {
    return this.parentElement?.closest('svg') ?? null
  }
}
SVGElement.prototype.namespaceURI = SVG_NS

export class HTMLElement extends Element {
  get dataset(): Record<string, string | undefined> {
    return createDataset(this)
  }
  get innerText(): string {
    return this.textContent ?? ''
  }
  set innerText(value: string) {
    this.textContent = value
  }
  focus(options: { preventScroll?: boolean; focusVisible?: boolean } = {}): void {
    if (this._id) this.ownerDocument._bridge.scroll(options.preventScroll ? [] : this._ancestors(), (host) => host.focus(this._id, options))
  }
  blur(): void {
    if (this.ownerDocument.activeElement === this) this.ownerDocument._bridge.read()?.blur()
  }
  click(): void {
    if (this.hasAttribute('disabled')) return
    this.ownerDocument._bridge.click(
      this,
      new PointerEvent('click', { bubbles: true, cancelable: true, composed: true, pointerId: -1 }),
    )
  }
  /** The user can change the text in it: it or an element around it has `contenteditable`. */
  get isContentEditable(): boolean {
    return editHost(this) !== null
  }
  get contentEditable(): string {
    const value = this.getAttribute('contenteditable')?.toLowerCase()
    return value === '' ? 'true' : (value ?? 'inherit')
  }
  set contentEditable(value: string) {
    if (value === 'inherit') this.removeAttribute('contenteditable')
    else this.setAttribute('contenteditable', value)
  }
  get tabIndex(): number {
    const text = this.getAttribute('tabindex')
    return text === null || Number.isNaN(Number(text)) ? (this._focusable() ? 0 : -1) : Number(text)
  }
  set tabIndex(value: number) {
    this.setAttribute('tabindex', value)
  }
  /** @internal */
  _focusable(): boolean {
    return editHost(this) === this
  }
}

export type ElementMaker<Made extends Element> = new (ownerDocument: Document, localName: string) => Made
export const quickElement = <Made extends Element>(Class: { prototype: Made }): ElementMaker<Made> =>
  quick(Class, function (this: Writable<Element>, ownerDocument: Document, localName: string) {
    this.parentNode = null
    this.previousSibling = null
    this.nextSibling = null
    this._id = 0
    this.ownerDocument = ownerDocument
    this.firstChild = null
    this.lastChild = null
    this.localName = localName
    this._attributes = NONE
    if (localName === 'iframe') this._leaf = true
  })
export const QuickSvg = quickElement(SVGElement)
