import type { ElementHost, PageSelection, TextPlace } from '@vue-godot/css'
import type { Document } from './document.js'
import { DOMRect } from './rect.js'
import { CharacterData, DOMException, Element, Node, Text } from './tree.js'

/** A place in the document: UTF-16 units in a text, or child nodes in an element. */
type Place = readonly [node: Node, offset: number]

const lengthOf = (node: Node): number => (node instanceof CharacterData ? node.length : node.childNodes.length)
const childAt = (node: Node, index: number): Node | null => node.childNodes[index] ?? null
const inFrontOf = (node: Node): Place => {
  const parent = node.parentNode
  if (!parent) throw new DOMException('The node has no parent', 'InvalidNodeTypeError')
  return [parent, parent.childNodes.indexOf(node)]
}
/** The next node in the order of the document that is not inside `node`. */
const behind = (node: Node): Node | null => {
  for (let up: Node | null = node; up; up = up.parentNode) if (up.nextSibling) return up.nextSibling
  return null
}
function check(node: Node, offset: number): Place {
  if (offset < 0 || offset > lengthOf(node)) throw new DOMException(`The offset ${offset} is larger than the length of the node (${lengthOf(node)})`, 'IndexSizeError')
  return [node, offset]
}
function isBefore([a, at]: Place, [b, to]: Place): boolean {
  if (a === b) return at < to
  // The child that holds the other place: a place in front of it is before everything in it.
  for (let up = b; up.parentNode; up = up.parentNode) if (up.parentNode === a) return at <= a.childNodes.indexOf(up)
  for (let up = a; up.parentNode; up = up.parentNode) if (up.parentNode === b) return b.childNodes.indexOf(up) < to
  return (a.compareDocumentPosition(b) & 4) !== 0
}

/** The part of the DOM class that reads. It does not follow later changes of the document, and `getRangeAt()` gives a new one each time. */
export class Range {
  private start: Place
  private end: Place

  constructor(private readonly document: Document) {
    this.start = this.end = [document, 0]
  }
  get startContainer(): Node {
    return this.start[0]
  }
  get startOffset(): number {
    return this.start[1]
  }
  get endContainer(): Node {
    return this.end[0]
  }
  get endOffset(): number {
    return this.end[1]
  }
  get collapsed(): boolean {
    return this.startContainer === this.endContainer && this.startOffset === this.endOffset
  }
  get commonAncestorContainer(): Node {
    let node = this.startContainer
    while (!node.contains(this.endContainer) && node.parentNode) node = node.parentNode
    return node
  }

  setStart(node: Node, offset: number): void {
    this.start = check(node, offset)
    if (node.getRootNode() !== this.endContainer.getRootNode() || isBefore(this.end, this.start)) this.end = this.start
  }
  setEnd(node: Node, offset: number): void {
    this.end = check(node, offset)
    if (node.getRootNode() !== this.startContainer.getRootNode() || isBefore(this.end, this.start)) this.start = this.end
  }
  selectNode(node: Node): void {
    const [parent, at] = inFrontOf(node)
    this.start = [parent, at]
    this.end = [parent, at + 1]
  }
  selectNodeContents(node: Node): void {
    this.start = [node, 0]
    this.end = [node, lengthOf(node)]
  }
  collapse(toStart = false): void {
    if (toStart) this.end = this.start
    else this.start = this.end
  }
  cloneRange(): Range {
    const range = new Range(this.document)
    range.start = this.start
    range.end = this.end
    return range
  }
  /** Some of `node` is in the range. */
  intersectsNode(node: Node): boolean {
    if (node.getRootNode() !== this.startContainer.getRootNode()) return false
    if (!node.parentNode) return true
    const [parent, at] = inFrontOf(node)
    return isBefore([parent, at], this.end) && isBefore(this.start, [parent, at + 1])
  }

  /** In the order of the document, with the texts and elements that are only partly inside. */
  private *nodes(): Generator<Node> {
    const { startContainer: from, endContainer: to } = this
    const last = to instanceof CharacterData ? behind(to) : (childAt(to, this.endOffset) ?? behind(to))
    let node = from instanceof CharacterData ? from : (childAt(from, this.startOffset) ?? behind(from))
    for (; node && node !== last; node = node.firstChild ?? behind(node)) yield node
  }
  private lettersOf(text: Text): [from: number, to: number] {
    return [text === this.startContainer ? this.startOffset : 0, text === this.endContainer ? this.endOffset : text.length]
  }
  /** The text in the document, also what the user does not see. `String(getSelection())` is what the user copies. */
  toString(): string {
    let text = ''
    for (const node of this.nodes()) if (node instanceof Text) text += node.data.slice(...this.lettersOf(node))
    return text
  }

  /** As in Chrome: the boxes of the elements that are inside with all of their content, without those in them, and of all text, line by line. */
  getClientRects(): DOMRect[] {
    const host = this.document._bridge.read()
    if (!host) return []
    const { startContainer, endContainer } = this
    const isWhole = (node: Node | null): boolean => node !== null && !node.contains(startContainer) && !node.contains(endContainer)
    const rects: DOMRect[] = []
    for (const node of this.nodes()) {
      if (node instanceof Element) {
        if (isWhole(node) && !isWhole(node.parentNode)) rects.push(...node.getClientRects())
      } else if (node instanceof Text) {
        rects.push(...(this.collapsed ? caret(host, node, this.startOffset) : textRects(host, node, ...this.lettersOf(node))))
      }
    }
    return rects
  }
  getBoundingClientRect(): DOMRect {
    const rects = this.getClientRects()
    if (!rects.length) return new DOMRect()
    const [left, top] = [Math.min(...rects.map((rect) => rect.left)), Math.min(...rects.map((rect) => rect.top))]
    return new DOMRect(left, top, Math.max(...rects.map((rect) => rect.right)) - left, Math.max(...rects.map((rect) => rect.bottom)) - top)
  }
}

function textRects(host: ElementHost, { _id: node }: Text, from: number, to: number): DOMRect[] {
  return node && from < to ? host.getTextRects({ node, offset: from }, { node, offset: to }).map((r) => new DOMRect(r.x, r.y, r.width, r.height)) : []
}
/** A line in front of the next letter, or behind the last one. */
function caret(host: ElementHost, text: Text, at: number): DOMRect[] {
  const [next] = textRects(host, text, at, Math.min(at + 1, text.length))
  if (next) return [new DOMRect(next.left, next.top, 0, next.height)]
  const old = textRects(host, text, Math.max(at - 1, 0), at).at(-1)
  return old ? [new DOMRect(old.right, old.top, 0, old.height)] : []
}

/** The text of the page that the user selected with the mouse, or a script. The engine has it, and this only asks. */
export class Selection {
  constructor(private readonly document: Document) {}

  /** Where it began and where it ends. */
  private get ends(): [anchor: Place, focus: Place] | null {
    const found = this.document._bridge.read()?.getSelection()
    const [anchor, focus] = found ? [this.fromHost(found.anchor), this.fromHost(found.focus)] : [null, null]
    return anchor && focus ? [anchor, focus] : null
  }
  private set ends(ends: [anchor: Place, focus: Place] | null) {
    // As in browsers, a node of another tree changes nothing.
    if (ends?.some(([node]) => !this.document.contains(node))) return
    this.document._bridge.read()?.setSelection(ends && { anchor: this.toHost(ends[0]), focus: this.toHost(ends[1]) } satisfies PageSelection)
  }
  /** The engine does not count the children that it does not know, for example `<template>`. */
  private fromHost({ node: id, offset }: TextPlace): Place | null {
    const node = this.document._bridge.node(id)
    // The list of a `<select>` is no part of the document.
    if (!node || !this.document.contains(node)) return null
    // The line of a `<select>` belongs to the engine.
    if (node._id !== id) return inFrontOf(node)
    if (node instanceof CharacterData) return [node, offset]
    const { childNodes } = node
    let known = 0
    const at = childNodes.findIndex((child) => child._id !== 0 && known++ === offset)
    return [node, at < 0 ? childNodes.length : at]
  }
  private toHost([node, offset]: Place): TextPlace {
    if (node === this.document) return this.toHost([this.document.documentElement, offset ? this.document.documentElement.childNodes.length : 0])
    if (!node._id) return this.toHost(inFrontOf(node))
    return { node: node._id, offset: node instanceof CharacterData ? offset : node.childNodes.slice(0, offset).filter((child) => child._id).length }
  }
  /** Both ends in the order of the document. */
  private get range(): Range | null {
    const { ends } = this
    if (!ends) return null
    const [first, last] = isBefore(ends[1], ends[0]) ? [ends[1], ends[0]] : ends
    const range = new Range(this.document)
    range.setStart(...first)
    range.setEnd(...last)
    return range
  }
  private need(): Range {
    const { range } = this
    if (!range) throw new DOMException('There is no selection', 'InvalidStateError')
    return range
  }

  get anchorNode(): Node | null {
    return this.ends?.[0][0] ?? null
  }
  get anchorOffset(): number {
    return this.ends?.[0][1] ?? 0
  }
  get focusNode(): Node | null {
    return this.ends?.[1][0] ?? null
  }
  get focusOffset(): number {
    return this.ends?.[1][1] ?? 0
  }
  get isCollapsed(): boolean {
    return this.range?.collapsed ?? true
  }
  get rangeCount(): number {
    return this.ends ? 1 : 0
  }
  get type(): 'None' | 'Caret' | 'Range' {
    const { range } = this
    return range ? (range.collapsed ? 'Caret' : 'Range') : 'None'
  }
  /** What the user copies: with line breaks between blocks, and without what cannot be selected. */
  toString(): string {
    return (this.ends && this.document._bridge.host?.getSelectedText()) ?? ''
  }

  getRangeAt(index: number): Range {
    const { range } = this
    if (!range || index !== 0) throw new DOMException(`${index} is not a valid index`, 'IndexSizeError')
    return range
  }
  /** As in Chrome, only when nothing is selected. */
  addRange(range: Range): void {
    if (!this.ends) this.ends = [[range.startContainer, range.startOffset], [range.endContainer, range.endOffset]]
  }
  removeAllRanges(): void {
    this.ends = null
  }
  empty(): void {
    this.removeAllRanges()
  }
  setBaseAndExtent(anchor: Node | null, anchorOffset: number, focus: Node | null, focusOffset: number): void {
    this.ends = anchor && focus && [check(anchor, anchorOffset), check(focus, focusOffset)]
  }
  selectAllChildren(node: Node): void {
    this.setBaseAndExtent(node, 0, node, node.childNodes.length)
  }
  collapse(node: Node | null, offset = 0): void {
    this.setBaseAndExtent(node, offset, node, offset)
  }
  collapseToStart(): void {
    const { startContainer, startOffset } = this.need()
    this.collapse(startContainer, startOffset)
  }
  collapseToEnd(): void {
    const { endContainer, endOffset } = this.need()
    this.collapse(endContainer, endOffset)
  }
  /** Moves the end and keeps where the selection began. */
  extend(node: Node, offset = 0): void {
    this.need()
    this.setBaseAndExtent(this.anchorNode, this.anchorOffset, node, offset)
  }
  containsNode(node: Node, partly = false): boolean {
    const { range } = this
    if (!range?.intersectsNode(node)) return false
    if (partly) return true
    const whole = new Range(this.document)
    whole.selectNode(node)
    return !isBefore([whole.startContainer, whole.startOffset], [range.startContainer, range.startOffset]) && !isBefore([range.endContainer, range.endOffset], [whole.endContainer, whole.endOffset])
  }
}

/** What changes the document. A page that calls it learns that at once, and not from a document that stays as it was. */
const MISSING: [{ name: string; prototype: object }, string[]][] = [
  [Range, ['cloneContents', 'createContextualFragment', 'deleteContents', 'extractContents', 'insertNode', 'surroundContents']],
  [Selection, ['deleteFromDocument', 'modify']],
]
for (const [{ name, prototype }, methods] of MISSING) {
  for (const method of methods) {
    Object.defineProperty(prototype, method, { configurable: true, value: () => {
      throw new DOMException(`${name}.${method}() is not supported`, 'NotSupportedError')
    } })
  }
}
