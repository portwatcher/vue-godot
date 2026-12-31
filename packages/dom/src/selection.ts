import type { ElementHost, PageSelection, TextPlace, TextStep } from '@vue-godot/css'
import type { Document } from './document.js'
import { parseHtml } from './html.js'
import { DOMRect } from './rect.js'
import { CharacterData, DocumentFragment, DOMException, Element, Node, Text } from './tree.js'

/** A place in the document: UTF-16 units in a text, or child nodes in an element. */
export type Place = readonly [node: Node, offset: number]

const lengthOf = (node: Node): number => (node instanceof CharacterData ? node.length : node.childNodes.length)
const childAt = (node: Node, index: number): Node | null => node.childNodes[index] ?? null
const inFrontOf = (node: Node): Place => {
  const parent = node.parentNode
  if (!parent) throw new DOMException('The node has no parent', 'InvalidNodeTypeError')
  return [parent, parent.childNodes.indexOf(node)]
}
/** The next node in the order of the document that is not inside `node`. */
export const nodeBehind = (node: Node): Node | null => {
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

/** It does not follow later changes of the document, except its own, and `getRangeAt()` gives a new one each time. */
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
  setStartBefore(node: Node): void {
    this.setStart(...inFrontOf(node))
  }
  setStartAfter(node: Node): void {
    const [parent, at] = inFrontOf(node)
    this.setStart(parent, at + 1)
  }
  setEndBefore(node: Node): void {
    this.setEnd(...inFrontOf(node))
  }
  setEndAfter(node: Node): void {
    const [parent, at] = inFrontOf(node)
    this.setEnd(parent, at + 1)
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
  static readonly START_TO_START = 0
  static readonly START_TO_END = 1
  static readonly END_TO_END = 2
  static readonly END_TO_START = 3
  /** -1 when the point of this range is before that of `other`, 0 at the same place, and 1 behind it. */
  compareBoundaryPoints(how: number, other: Range): number {
    const own = how === Range.START_TO_START || how === Range.END_TO_START ? this.start : this.end
    const their = how === Range.START_TO_START || how === Range.START_TO_END ? other.start : other.end
    return isBefore(own, their) ? -1 : isBefore(their, own) ? 1 : 0
  }
  comparePoint(node: Node, offset: number): number {
    const place = check(node, offset)
    return isBefore(place, this.start) ? -1 : isBefore(this.end, place) ? 1 : 0
  }
  isPointInRange(node: Node, offset: number): boolean {
    return node.getRootNode() === this.startContainer.getRootNode() && this.comparePoint(node, offset) === 0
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
    const last = to instanceof CharacterData ? nodeBehind(to) : (childAt(to, this.endOffset) ?? nodeBehind(to))
    let node = from instanceof CharacterData ? from : (childAt(from, this.startOffset) ?? nodeBehind(from))
    for (; node && node !== last; node = node.firstChild ?? nodeBehind(node)) yield node
  }
  private lettersOf(text: CharacterData): [from: number, to: number] {
    return [text === this.startContainer ? this.startOffset : 0, text === this.endContainer ? this.endOffset : text.length]
  }
  /** The text in the document, also what the user does not see. `String(getSelection())` is what the user copies. */
  toString(): string {
    let text = ''
    for (const node of this.nodes()) if (node instanceof Text) text += node.data.slice(...this.lettersOf(node))
    return text
  }

  /** Copies what is inside, takes it out, or both. An element that is only partly inside stays, and its copy has the part. */
  private take(copies: boolean, removes: boolean): DocumentFragment {
    const { startContainer, endContainer } = this
    const cut = (node: Node): Node | null => {
      if (!this.intersectsNode(node) && node !== startContainer && node !== endContainer) return null
      if (node instanceof CharacterData && (node === startContainer || node === endContainer)) {
        const [from, to] = this.lettersOf(node)
        const part = copies ? (node.cloneNode() as CharacterData) : null
        if (part) part.data = node.data.slice(from, to)
        if (removes) node.deleteData(from, to - from)
        return part
      }
      if (!node.contains(startContainer) && !node.contains(endContainer)) {
        if (!removes) return node.cloneNode(true)
        found.push(node)
        return copies ? node : null
      }
      const shell = copies ? node.cloneNode(false) : null
      children(node, shell)
      return shell
    }
    // What goes leaves its parent only at the end: the places of the range count the children.
    const found: Node[] = []
    const moves: (() => void)[] = []
    const children = (parent: Node, into: Node | null): void => {
      for (const child of parent.childNodes) {
        const part = cut(child)
        if (part && into) moves.push(() => (part.remove(), into.appendChild(part)))
      }
    }
    const fragment = new DocumentFragment(this.document)
    const common = this.commonAncestorContainer
    if (common instanceof CharacterData) {
      const part = cut(common)
      if (part) fragment.append(part)
    } else children(common, fragment)
    if (!removes) {
      for (const move of moves) move()
      return fragment
    }
    // The place that stays: where the range starts, or behind the element that it starts in and that does not hold its end.
    let place = this.start
    if (!startContainer.contains(endContainer)) {
      let up = startContainer
      while (up.parentNode && !up.parentNode.contains(endContainer)) up = up.parentNode
      if (up instanceof Element) place = [up.parentNode!, up.parentNode!.childNodes.indexOf(up) + 1]
    }
    for (const node of found) node.remove()
    for (const move of moves) move()
    this.start = this.end = place
    return fragment
  }
  cloneContents(): DocumentFragment {
    return this.take(true, false)
  }
  extractContents(): DocumentFragment {
    return this.take(true, true)
  }
  deleteContents(): void {
    if (!this.collapsed) this.take(false, true)
  }
  insertNode(node: Node): void {
    const { startContainer: into, startOffset: at, collapsed } = this
    const text = into instanceof Text ? into : null
    const parent = text ? text.parentNode : into
    if (!parent || into.nodeType === Node.COMMENT_NODE) throw new DOMException('Nothing can be inserted here', 'HierarchyRequestError')
    const count = node instanceof DocumentFragment ? node.childNodes.length : 1
    const next = text ? text.splitText(at) : childAt(into, at)
    if (this.endContainer === text && !collapsed) this.end = [next!, this.endOffset - at]
    else if (this.endContainer === parent && !collapsed) this.end = [parent, this.endOffset + count]
    parent.insertBefore(node, next)
    if (collapsed) this.end = next ? inFrontOf(next) : [parent, parent.childNodes.length]
  }
  surroundContents(parent: Element): void {
    const content = this.extractContents()
    parent.replaceChildren()
    this.insertNode(parent)
    parent.append(content)
    this.selectNode(parent)
  }
  createContextualFragment(html: string): DocumentFragment {
    const { startContainer: node } = this
    return parseHtml(this.document, String(html), node instanceof Element ? node : (node.parentElement ?? this.document.body))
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
  deleteFromDocument(): void {
    const { range } = this
    if (!range) return
    const { startContainer, startOffset } = range
    range.deleteContents()
    this.collapse(startContainer, startOffset)
  }
  /** The names of `granularity` that are not here do nothing. */
  modify(alter: string, direction: string, granularity: string): void {
    const step = GRANULARITY[granularity]
    if (step && (alter === 'move' || alter === 'extend')) this._move(alter, step, direction === 'forward' || direction === 'right')
  }
  /** The column that a move by lines keeps, and where the last one ended. */
  private goal: { x: number; place: Place } | null = null
  /** @internal Moves the caret, or the end of the selection, as a key does. */
  _move(alter: 'move' | 'extend', step: TextStep, forward: boolean): void {
    const { ends, goal } = this
    const host = this.document._bridge.read()
    if (!ends || !host) return
    const [anchor, focus] = ends
    const from = this.toHost(focus)
    const kept = step === 'line' && goal && goal.place[0] === focus[0] && goal.place[1] === focus[1]
    const x = step === 'line' ? (kept ? goal.x : host.getCaretAt(from)?.x) : undefined
    const found = host.stepText(from, step, forward, x)
    const next = found && this.fromHost(found)
    if (!next) return
    this.goal = x === undefined ? null : { x, place: next }
    this.ends = [alter === 'extend' ? anchor : next, next]
  }
  /** @internal The place in the text at a point of the window. */
  _placeAt(x: number, y: number): Place | null {
    const found = this.document._bridge.read()?.getPlaceAt(x, y)
    return found ? this.fromHost(found) : null
  }
}

const GRANULARITY: Partial<Record<string, TextStep>> = {
  character: 'letter',
  word: 'word',
  line: 'line',
  lineboundary: 'lineEdge',
  paragraphboundary: 'lineEdge',
  documentboundary: 'end',
}
